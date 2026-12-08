import http from 'node:http';
import { once } from 'node:events';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { z } from 'zod';

export const fixtureToken = 'local-fixture-token';
export const sampleUsage = { prompt_tokens: 70, completion_tokens: 12, prompt_tokens_details: { cached_tokens: 10 } };
export const writtenText = 'approved by the operator\n';

export function fixtureMcp() {
  const server = new McpServer({ name: 'forma-tests', version: '1.0.0' });
  server.registerTool('add', { description: 'Add two numbers', inputSchema: { left: z.number(), right: z.number() } },
    ({ left, right }) => ({ content: [{ type: 'text', text: String(left + right) }] }));
  return server;
}

function json(response, status, value) {
  response.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  response.end(JSON.stringify(value));
}

export async function fixture({ respond } = {}) {
  const requests = [];
  const server = http.createServer(async (request, response) => {
    try {
      if (request.url === '/page') {
        response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        response.end('<title>Browser fixture</title><main><p id="text">Working page</p><input id="field"><button id="apply" onclick="document.querySelector(\'#text\').textContent=document.querySelector(\'#field\').value">Apply</button></main>');
        return;
      }
      if (request.url === '/redirect') {
        response.writeHead(302, { Location: '/v1/models' });
        response.end();
        return;
      }
      if (request.url.startsWith('/mcp')) {
        const instance = fixtureMcp();
        const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
        await instance.connect(transport);
        response.on('close', () => { instance.close().catch(() => {}); });
        await transport.handleRequest(request, response);
        return;
      }
      if (request.url.startsWith('/client-blocked')) return json(response, 401, { error: { message: 'unauthorized client detected' } });
      const authorized = request.headers.authorization === 'Bearer ' + fixtureToken;
      if (!authorized) return json(response, 401, { error: { message: 'Unauthorized' } });
      if (request.url === '/v1/models') return json(response, 200, { data: [{ id: 'forma-test' }, { id: 'forma-test-alt' }] });
      if (request.method !== 'POST') return json(response, 404, {});
      const raw = [];
      for await (const chunk of request) raw.push(chunk);
      const body = JSON.parse(Buffer.concat(raw).toString('utf8'));
      requests.push({ url: request.url, body, authorized });
      const items = body.messages || body.input;
      const english = items.some(item => item.role === 'system' && (item.content || '').includes('Reply in English'));
      const custom = await respond?.({ items, body, route: request.url });
      const reply = (typeof custom === 'string' ? custom : custom?.text) ??
        (english ? 'Reply verified in English.' : 'Ответ проверен на русском.');
      const events = request.url === '/v1/responses' ? [
        { type: 'response.output_text.delta', delta: reply.slice(0, 7) },
        { type: 'response.output_text.delta', delta: reply.slice(7) },
        { type: 'response.completed', response: { status: 'completed', output: [{ type: 'message', content: [{ type: 'output_text', text: reply }] }],
          usage: { input_tokens: 70, output_tokens: 12, input_tokens_details: { cached_tokens: 10 } } } }
      ] : [
        { choices: [{ delta: { content: reply.slice(0, 5) }, finish_reason: null }] },
        { choices: [{ delta: { content: reply.slice(5) }, finish_reason: 'stop' }] },
        { choices: [], usage: sampleUsage }
      ];
      const toolRequested = body.tools?.length && items.some(item => item.role === 'user' && item.content?.includes('forma-test-write'));
      if (request.url === '/v1/chat/completions' && toolRequested && !items.some(item => item.role === 'tool')) {
        events.splice(0, events.length, {
          choices: [{ delta: { tool_calls: [{ index: 0, id: 'write-1', function: { name: 'write_file', arguments: '{"path":"approved.txt",' } }] }, finish_reason: null }]
        }, {
          choices: [{ delta: { tool_calls: [{ index: 0, function: { arguments: JSON.stringify({ text: writtenText, revision: 'new' }).slice(1) } }] }, finish_reason: 'tool_calls' }]
        }, { choices: [], usage: sampleUsage });
      }
      if (request.url === '/v1/chat/completions' && custom?.call) {
        events.splice(0, events.length, {
          choices: [{ delta: { tool_calls: [{ index: 0, id: 'workflow-fixture', function: {
            name: custom.call.name, arguments: JSON.stringify(custom.call.args)
          } }] }, finish_reason: 'tool_calls' }]
        }, { choices: [], usage: sampleUsage });
      }
      response.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8' });
      for (const item of events) {
        const frame = Buffer.from('event: packet\r\ndata: ' + JSON.stringify(item) + '\r\n\r\n');
        response.write(frame.subarray(0, 37));
        response.write(frame.subarray(37));
      }
      response.end('data: [DONE]\n\n');
    } catch {
      if (!response.headersSent) json(response, 500, { error: { message: 'Fixture error' } });
      else response.end();
    }
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return {
    base: 'http://127.0.0.1:' + server.address().port, requests,
    close: () => new Promise(resolve => { server.close(resolve); server.closeAllConnections(); })
  };
}
