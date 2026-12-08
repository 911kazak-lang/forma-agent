import { existsSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { AppError, endpoint } from './core.js';
import { normalizeUsage } from './context.js';
import { childEnvironment, runProcess } from './workspace.js';

const windows = process.env.SystemRoot || 'C:\\Windows';
const code = name => process.platform === 'win32' ? name + '.exe' : name;

export async function findCodex(selected = '') {
  if (selected) return existsSync(selected) ? selected : '';
  const directories = [
    process.resourcesPath && path.join(process.resourcesPath, 'codex'),
    process.env.LOCALAPPDATA && path.join(process.env.LOCALAPPDATA, 'Programs', 'Codex'),
    ...(process.env.Path || process.env.PATH || '').split(path.delimiter)
  ];
  const found = directories.filter(dir => dir && path.isAbsolute(dir)).map(dir => path.join(dir, code('codex'))).find(existsSync);
  if (found || process.platform !== 'win32') return found || '';
  const command = "$pkg = Get-AppxPackage 'OpenAI.Codex' | Sort-Object Version -Descending | Select-Object -First 1\nif ($pkg) { [Console]::WriteLine((Join-Path $pkg.InstallLocation 'app\\resources\\codex.exe')) }";
  const powershell = path.join(windows, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const packageResult = await runProcess(powershell, ['-NoProfile', '-NonInteractive', '-EncodedCommand',
    Buffer.from("[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)\n" + command, 'utf16le').toString('base64')
  ], { timeout: 5000 }).catch(() => null);
  const filename = packageResult?.stdout.trim();
  return filename && path.isAbsolute(filename) && existsSync(filename) ? filename : '';
}

function publicCodexError(value) {
  if (/unauthorized client/i.test(value)) return new AppError('providerClientPolicy', { status: 401 });
  const remote = value.match(/(?:unexpected status|http(?: error)?|status code)\s*[:=]?\s*(\d{3})\b/i);
  const status = Number(remote?.[1]);
  if ([401, 403].includes(status)) return new AppError('providerAuth', { status });
  if (status === 404) return new AppError('providerNotFound', { status });
  if (status === 429) return new AppError('providerLimited', { status });
  if (status >= 500) return new AppError('providerServer', { status });
  if (status >= 400) return new AppError('providerRejected', { status });
  if (/timed out|connection refused|failed to connect|broken stream|stream disconnected/i.test(value)) return new AppError('providerNetwork');
  return new AppError('codexRequest');
}

function proposalSchema(tools) {
  return {
    type: 'object', required: ['text', 'calls'], additionalProperties: false,
    properties: {
      text: { type: 'string' },
      calls: {
        type: 'array', items: {
          type: 'object', required: ['name', 'arguments_json'], additionalProperties: false,
          properties: {
            name: { type: 'string', enum: tools.map(tool => tool.function.name) },
            arguments_json: { type: 'string' }
          }
        }
      }
    }
  };
}

function readProposals(message, tools) {
  let value;
  try { value = JSON.parse(message); } catch { throw new AppError('providerProtocol'); }
  if (!value || typeof value.text !== 'string' || !Array.isArray(value.calls)) throw new AppError('providerProtocol');
  if (value.calls.length > 12) throw new AppError('toolRounds');
  const calls = value.calls.map(call => {
    if (typeof call?.arguments_json !== 'string' || !tools.some(tool => tool.function.name === call.name)) {
      throw new AppError('providerProtocol');
    }
    return { id: randomUUID(), type: 'function', function: { name: call.name, arguments: call.arguments_json } };
  });
  return { text: value.text, calls };
}

export class CodexClient {
  constructor({ settings, credential }) {
    if (!credential) throw new AppError(settings.envKey ? 'envKeyMissing' : 'keyMissing');
    this.url = endpoint(settings.url);
    this.model = settings.model;
    this.executable = settings.cliPath;
    this.credential = credential;
    this.environmentKey = settings.envKey;
  }

  async complete({ messages, tools = [], signal, onDelta = () => {} }) {
    if (!this.model) throw new AppError('modelMissing');
    const cli = await findCodex(this.executable);
    if (!cli) throw new AppError('codexMissing');
    const cwd = await mkdtemp(path.join(tmpdir(), 'forma-codex-'));
    const env = childEnvironment();
    for (const name of Object.keys(env)) {
      if (this.environmentKey && name.toUpperCase() === this.environmentKey.toUpperCase()) delete env[name];
    }
    env.FORMA_CODEX_PROVIDER_KEY = this.credential;
    const setup = {
      model_provider: 'forma_agentrouter',
      'model_providers.forma_agentrouter.name': 'AgentRouter',
      'model_providers.forma_agentrouter.base_url': this.url,
      'model_providers.forma_agentrouter.env_key': 'FORMA_CODEX_PROVIDER_KEY',
      'model_providers.forma_agentrouter.wire_api': 'responses',
      'model_providers.forma_agentrouter.request_max_retries': 0,
      'model_providers.forma_agentrouter.stream_max_retries': 0,
      'features.shell_tool': false,
      'features.apps': false,
      'features.multi_agent': false,
      'features.multi_agent_v2': false,
      'features.skip_host_skill_discovery': true,
      web_search: 'disabled',
      approval_policy: 'never',
      'history.persistence': 'none'
    };
    try {
      const context = messages.filter(message => message.role !== 'system');
      const instructions = messages.filter(message => message.role === 'system').map(message => message.content);
      if (context.length > 1) instructions.push('The input contains a JSON conversation. Follow its last user request. Assistant tool calls and tool results after that request are part of its current execution. Earlier messages provide context.');
      const schemaArgs = [];
      if (tools.length) {
        instructions.push(
          'Your final response is an object with text and calls. To propose a local tool, put its name and a JSON object encoded as the arguments_json string in calls. Forma validates and runs approved actions. Never claim an action ran before receiving its result. Return an empty calls list once you can answer.',
          JSON.stringify(tools.map(tool => tool.function))
        );
        const schema = path.join(cwd, 'response.json');
        await writeFile(schema, JSON.stringify(proposalSchema(tools)));
        schemaArgs.push('--output-schema', schema);
      }
      const instructionFile = path.join(cwd, 'instructions.md');
      await writeFile(instructionFile, ['You provide API replies for Forma Agent. Use tool proposals supplied by Forma for local actions.', ...instructions].join('\n\n'));
      setup.model_instructions_file = instructionFile;
      const args = ['exec', '--ignore-user-config', '--ignore-rules', '--ephemeral', '--skip-git-repo-check', '--sandbox', 'read-only', '--json',
        '-C', cwd, '-m', this.model, ...schemaArgs,
        ...Object.entries(setup).flatMap(([key, value]) => ['-c', key + '=' + JSON.stringify(value)]), '-'];
      const result = await runProcess(cli, args, {
        cwd, env, input: context.length === 1 ? context[0].content : JSON.stringify(context),
        signal, timeout: 130000
      }).catch(error => {
        if (error.code === 'cancelled') throw error;
        throw new AppError('codexRequest');
      });
      if (result.reason) throw new AppError(result.reason);
      const parts = [];
      let usage;
      let completed = false;
      let failure = '';
      for (const line of result.stdout.split(/\r?\n/)) {
        let event;
        try { event = JSON.parse(line); } catch { continue; }
        if (event.type === 'item.completed' && event.item?.type === 'agent_message' && typeof event.item.text === 'string') {
          parts.push(event.item.text);
        }
        if (event.type === 'turn.completed') {
          completed = true;
          usage = event.usage;
        }
        if (event.type === 'error' || event.type === 'turn.failed') {
          failure += ' ' + (event.error?.message || event.message || '');
        }
      }
      if (result.code !== 0 || !completed) throw publicCodexError(failure + ' ' + result.stderr);
      const reply = tools.length ? readProposals(parts.at(-1), tools) : { text: parts.join('\n\n'), calls: [] };
      if (!reply.text.trim() && !reply.calls.length) throw new AppError('emptyResponse');
      if (reply.text) onDelta(reply.text);
      return { ...reply, usage: normalizeUsage(usage && {
        input_tokens: usage.input_tokens,
        output_tokens: usage.output_tokens,
        input_tokens_details: { cached_tokens: usage.cached_input_tokens }
      }) };
    } finally {
      await rm(cwd, { recursive: true, force: true }).catch(() => {});
    }
  }
}
