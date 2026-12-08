import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { SSEClientTransport } from '@modelcontextprotocol/sdk/client/sse.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { randomUUID } from 'node:crypto';
import { AppError, endpoint } from './core.js';
import { childEnvironment, workspaceRoot } from './workspace.js';

export function mcpConfiguration(input, known) {
  const name = String(input.name || '').trim();
  if (!name || name.length > 80 || !['http', 'sse', 'stdio'].includes(input.transport)) throw new AppError('mcpConfig');
  const id = known || 'mcp-' + randomUUID();
  if (input.transport !== 'stdio') return { id, name, transport: input.transport, url: endpoint(input.url) };
  const command = String(input.command || '').trim();
  if (!command || command.length > 1000 || /[\r\n\x00]/.test(command)) throw new AppError('mcpConfig');
  const args = input.args;
  if (!Array.isArray(args) || args.length > 50 || args.some(arg => typeof arg !== 'string' || arg.length > 2000)) throw new AppError('mcpConfig');
  return { id, name, transport: 'stdio', command, args };
}

export class McpService {
  constructor(appVersion, git) {
    this.version = appVersion;
    this.git = git;
    this.sessions = new Map();
  }

  async close(id) {
    const pending = this.sessions.get(id);
    this.sessions.delete(id);
    if (pending) await (await pending.catch(() => null))?.close().catch(() => {});
  }

  async closeAll() {
    await Promise.all([...this.sessions.keys()].map(id => this.close(id)));
  }

  async connect(config, key, workspace) {
    const client = new Client({ name: 'forma-agent', version: this.version });
    let transport;
    if (config.transport === 'stdio') {
      const cwd = workspace ? await workspaceRoot(workspace) : undefined;
      const bundledNode = config.command === 'node' && Boolean(process.versions.electron);
      const env = childEnvironment(this.git);
      if (bundledNode) env.ELECTRON_RUN_AS_NODE = '1';
      transport = new StdioClientTransport({ command: bundledNode ? process.execPath : config.command, args: config.args, cwd, env, stderr: 'ignore' });
    } else {
      const url = new URL(config.url);
      const guardedFetch = async (target, init = {}) => {
        if (new URL(target).origin !== url.origin) throw new AppError('mcpConnection');
        const headers = new Headers(init.headers);
        if (key) headers.set('Authorization', 'Bearer ' + key);
        return fetch(target, { ...init, headers, redirect: 'error' });
      };
      const options = { fetch: guardedFetch };
      if (config.transport === 'sse') {
        options.eventSourceInit = { fetch: guardedFetch };
        transport = new SSEClientTransport(url, options);
      } else transport = new StreamableHTTPClientTransport(url, options);
    }
    let timer;
    try {
      await Promise.race([client.connect(transport, { timeout: 12000 }), new Promise((_, reject) => {
        timer = setTimeout(() => reject(new AppError('timedOut')), 14000);
      })]);
      return client;
    } catch (error) {
      await client.close().catch(() => {});
      throw error instanceof AppError ? error : new AppError('mcpConnection');
    } finally {
      clearTimeout(timer);
    }
  }

  client(config, key, workspace) {
    if (!config) throw new AppError('mcpMissing');
    if (!this.sessions.has(config.id)) {
      const pending = this.connect(config, key, workspace).catch(error => {
        if (this.sessions.get(config.id) === pending) this.sessions.delete(config.id);
        throw error;
      });
      this.sessions.set(config.id, pending);
    }
    return this.sessions.get(config.id);
  }

  async list(config, key, workspace, signal) {
    const client = await this.client(config, key, workspace);
    const tools = [];
    let cursor;
    try {
      for (let page = 0; page < 12; page++) {
        const data = await client.listTools(cursor ? { cursor } : {}, { timeout: 15000, signal });
        tools.push(...data.tools);
        cursor = data.nextCursor;
        if (!cursor) break;
      }
      return tools.map(tool => ({ name: tool.name, description: (tool.description || '').slice(0, 3000), schema: tool.inputSchema }));
    } catch {
      await this.close(config.id);
      throw new AppError(signal?.aborted ? 'cancelled' : 'mcpConnection');
    }
  }

  async call(config, key, workspace, name, args, signal) {
    if (typeof name !== 'string' || !name || !args || Array.isArray(args) || typeof args !== 'object') throw new AppError('mcpArguments');
    const client = await this.client(config, key, workspace);
    try {
      return await client.callTool({ name, arguments: args }, undefined, { timeout: 60000, signal });
    } catch {
      throw new AppError(signal?.aborted ? 'cancelled' : 'mcpTool');
    }
  }
}
