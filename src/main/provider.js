import { AppError, endpoint } from './core.js';
import { normalizeUsage } from './context.js';

const sizeLimit = 3 * 1024 * 1024;

async function bodyText(response) {
  const reader = response.body?.getReader();
  if (!reader) return '';
  const decoder = new TextDecoder();
  let result = '';
  let length = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) return result + decoder.decode();
      length += value.byteLength;
      if (length > sizeLimit) throw new AppError('providerProtocol');
      result += decoder.decode(value, { stream: true });
    }
  } finally {
    await reader.cancel().catch(() => {});
  }
}

async function* events(response) {
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let pending = '';
  let lines = [];
  let length = 0;
  function parseEvent() {
    const data = lines.join('\n');
    lines = [];
    if (data === '[DONE]') return { done: true };
    if (!data) return null;
    try { return { value: JSON.parse(data) }; } catch { throw new AppError('providerProtocol'); }
  }
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (value) length += value.byteLength;
      if (length > sizeLimit) throw new AppError('providerProtocol');
      pending += done ? decoder.decode() + '\n\n' : decoder.decode(value, { stream: true });
      let next;
      while ((next = pending.indexOf('\n')) !== -1) {
        const line = pending.slice(0, next).replace(/\r$/, '');
        pending = pending.slice(next + 1);
        if (line.startsWith('data:')) lines.push(line.slice(5).replace(/^ /, ''));
        if (line || !lines.length) continue;
        const event = parseEvent();
        if (event?.done) return;
        if (event) yield event.value;
      }
      if (done) return;
    }
  } finally {
    await reader.cancel().catch(() => {});
  }
}

function parseJson(text) {
  try { return JSON.parse(text); } catch { throw new AppError('providerProtocol'); }
}

function remoteError(status, hint = '') {
  if (/unauthorized client/i.test(hint)) return new AppError('providerClientPolicy', { status });
  if ([401, 403].includes(status)) return new AppError('providerAuth', { status });
  if (status === 404) return new AppError('providerNotFound', { status });
  if (status === 429) return new AppError('providerLimited', { status });
  if (status >= 500) return new AppError('providerServer', { status });
  return new AppError('providerRejected', { status });
}

function responsesInput(messages) {
  return messages.flatMap(message => {
    if (Array.isArray(message.wireOutput)) return message.wireOutput;
    if (message.role === 'tool') return [{ type: 'function_call_output', call_id: message.tool_call_id, output: message.content }];
    const items = message.content ? [{ role: message.role, content: message.content }] : [];
    for (const call of message.tool_calls || []) {
      items.push({ type: 'function_call', call_id: call.id, name: call.function.name, arguments: call.function.arguments });
    }
    return items;
  });
}

function callFromResponse(item) {
  if (!item.call_id || !item.name) throw new AppError('providerProtocol');
  return { id: item.call_id, type: 'function', function: { name: item.name, arguments: item.arguments || '{}' } };
}

function messageText(content) {
  return typeof content === 'string' ? content : (Array.isArray(content) ? content : [])
    .map(part => part.text || part.refusal || '').join('');
}

export class ProviderClient {
  constructor({ id, settings, credential, fetcher = fetch }) {
    if (!settings.url) throw new AppError('invalidUrl');
    if (id !== 'custom' && !credential) throw new AppError('keyMissing');
    this.url = endpoint(settings.url);
    this.id = id;
    this.wire = settings.wire;
    this.model = settings.model;
    this.key = credential;
    this.fetcher = fetcher;
  }

  async exchange(route, payload, signal, retryKey) {
    const timeout = AbortSignal.timeout(payload ? 130000 : 14000);
    const combined = signal ? AbortSignal.any([timeout, signal]) : timeout;
    const headers = { Accept: payload ? 'text/event-stream, application/json' : 'application/json' };
    if (this.key) headers.Authorization = 'Bearer ' + this.key;
    if (payload) headers['Content-Type'] = 'application/json';
    try {
      const result = await this.fetcher(this.url + route, {
        method: payload ? 'POST' : 'GET', headers, body: payload ? JSON.stringify(payload) : undefined,
        redirect: 'manual', signal: combined
      });
      if (result.ok) return result;
      const body = await bodyText(result);
      if (retryKey && result.status === 400 && body.toLowerCase().includes(retryKey)) {
        const retry = { ...payload };
        delete retry[retryKey];
        return this.exchange(route, retry, signal);
      }
      throw remoteError(result.status, body);
    } catch (error) {
      if (error instanceof AppError) throw error;
      if (signal?.aborted) throw new AppError('cancelled');
      if (timeout.aborted) throw new AppError('timedOut');
      throw new AppError('providerNetwork');
    }
  }

  async models(signal) {
    const response = await this.exchange('/models', null, signal);
    const models = parseJson(await bodyText(response)).data;
    if (!Array.isArray(models)) throw new AppError('providerProtocol');
    return [...new Set(models.map(model => model.id).filter(id => typeof id === 'string' && id.length <= 160))].sort().slice(0, 2000);
  }

  async complete({ messages, tools = [], maxOutput, signal, onDelta = () => {} }) {
    if (!this.model) throw new AppError('modelMissing');
    const responses = this.wire === 'responses';
    const body = responses ? {
      model: this.model, input: responsesInput(messages), stream: true, store: false, max_output_tokens: maxOutput,
      ...((this.id === 'openai' || this.id === 'agentrouter') && /^(?:gpt-5|o[1-4])/i.test(this.model) && {
        include: ['reasoning.encrypted_content']
      }),
      ...(tools.length && { tools: tools.map(tool => ({ type: 'function', ...tool.function, strict: false })) })
    } : {
      model: this.model, messages, stream: true, stream_options: { include_usage: true },
      ...(this.id === 'openai' ? { max_completion_tokens: maxOutput } : { max_tokens: maxOutput }),
      ...(tools.length && { tools })
    };
    const response = await this.exchange(responses ? '/responses' : '/chat/completions', body, signal, responses ? undefined : 'stream_options');
    try {
      if (!response.headers.get('content-type')?.includes('text/event-stream')) {
        const result = parseJson(await bodyText(response));
        if (result.error) throw remoteError(400, result.error.message);
        return this.result(result, responses, onDelta);
      }
      return responses ? await this.streamResponses(response, onDelta) : await this.streamChat(response, onDelta);
    } catch (error) {
      if (error instanceof AppError) throw error;
      if (signal?.aborted) throw new AppError('cancelled');
      if (error.name === 'TimeoutError') throw new AppError('timedOut');
      throw new AppError('streamInterrupted');
    }
  }

  result(result, responses, onDelta) {
    let text;
    let calls;
    if (responses) {
      if (!Array.isArray(result.output)) throw new AppError('providerProtocol');
      text = result.output.filter(item => item.type === 'message').map(item => messageText(item.content)).join('') || result.output_text || '';
      calls = result.output.filter(item => item.type === 'function_call').map(callFromResponse);
    } else {
      const message = result.choices?.[0]?.message;
      if (!message) throw new AppError('providerProtocol');
      text = messageText(message.content) || message.refusal || '';
      calls = message.tool_calls || [];
    }
    if (text) onDelta(text);
    const incomplete = responses ? result.status === 'incomplete' : result.choices[0].finish_reason === 'length';
    return {
      text, calls: incomplete ? [] : calls, usage: normalizeUsage(result.usage),
      wireOutput: responses ? result.output : undefined, incomplete
    };
  }

  async streamResponses(response, onDelta) {
    let received = '';
    let final;
    for await (const event of events(response)) {
      if (['response.output_text.delta', 'response.refusal.delta'].includes(event.type) && typeof event.delta === 'string') {
        received += event.delta;
        onDelta(event.delta);
      }
      if (['response.completed', 'response.incomplete', 'response.done'].includes(event.type)) final = event.response;
      if (['response.failed', 'error'].includes(event.type)) {
        throw remoteError(400, event.response?.error?.message || event.message || '');
      }
    }
    if (!final) throw new AppError('streamInterrupted');
    const result = this.result(final, true, delta => { if (!received) onDelta(delta); });
    if (!result.text) result.text = received;
    return result;
  }

  async streamChat(response, onDelta) {
    let text = '';
    let usage = null;
    let reason;
    const calls = new Map();
    for await (const event of events(response)) {
      if (event.error) throw remoteError(400, event.error.message);
      if (event.usage) usage = normalizeUsage(event.usage);
      const choice = event.choices?.[0];
      if (!choice) continue;
      if (choice.finish_reason) reason = choice.finish_reason;
      const delta = messageText(choice.delta?.content) || choice.delta?.refusal || '';
      if (delta) {
        text += delta;
        onDelta(delta);
      }
      for (const piece of choice.delta?.tool_calls || []) {
        const call = calls.get(piece.index) || { id: '', type: 'function', function: { name: '', arguments: '' } };
        if (piece.id) call.id = piece.id;
        call.function.name += piece.function?.name || '';
        call.function.arguments += piece.function?.arguments || '';
        calls.set(piece.index, call);
      }
    }
    if (!reason) throw new AppError('streamInterrupted');
    if (reason === 'length') return { text, calls: [], usage, incomplete: true };
    if ([...calls.values()].some(call => !call.id || !call.function.name)) throw new AppError('providerProtocol');
    return { text, calls: [...calls.values()], usage };
  }
}
