import { randomUUID } from 'node:crypto';
import { AppError, parsePublicError, providerCredential } from './core.js';
import { enforceBudget, messageTokens, prepareContext, price, tokens, truncateTokens } from './context.js';
import { ProviderClient } from './provider.js';
import { CodexClient } from './codex.js';
import { listEntries, readText, runGit, runTerminal, writeText } from './workspace.js';

const tool = (name, description, fields, required = []) => ({
  type: 'function',
  function: {
    name, description,
    parameters: {
      type: 'object', properties: Object.fromEntries(Object.entries(fields).map(([key, detail]) =>
        [key, { type: typeof detail === 'string' ? 'string' : detail[0], description: typeof detail === 'string' ? detail : detail[1] }])),
      required, additionalProperties: false
    }
  }
});

export const toolDefinitions = [
  tool('list_files', 'List a project directory.', { path: 'Relative directory; use an empty string for the project root.' }),
  tool('read_file', 'Read a UTF-8 file and obtain its revision.', { path: 'Project-relative file path.' }, ['path']),
  tool('write_file', 'Propose creating or replacing a UTF-8 file in the project.', {
    path: 'Project-relative file path.', text: 'Complete new content.', revision: 'Revision from read_file, or new for a new file.'
  }, ['path', 'text', 'revision']),
  tool('terminal', 'Propose running a PowerShell command in the project.', { command: 'PowerShell command.' }, ['command']),
  tool('git', 'Run a Git operation in the project.', {
    operation: 'status, diff, staged, log, branches, init, stage, commit, switch, fetch, pull, push',
    message: 'Commit message.', branch: 'Branch for switch.', create: ['boolean', 'Create the branch before switching.']
  }, ['operation']),
  tool('browser', 'Propose an action in the visible web browser.', {
    operation: 'navigate, read, click, fill, back, reload.', url: 'HTTP(S) page for navigate.',
    selector: 'CSS selector for read, click or fill.', value: 'Input value for fill.'
  }, ['operation']),
  tool('mcp_tools', 'List the tools and schemas offered by a configured MCP server.', { server: 'Configured MCP server ID.' }, ['server']),
  tool('mcp_call', 'Propose calling a configured MCP tool.', {
    server: 'Configured MCP server ID.', name: 'Tool name.', args: ['object', 'Tool arguments according to the server schema.']
  }, ['server', 'name', 'args'])
];

const delegationTools = [
  tool('delegate_task', 'Propose an independent subtask for a parallel worker in the same workspace. Return progress without polling in the current turn.', {
    name: 'Short worker name.', assignment: 'A self-contained assignment with a concrete result.'
  }, ['name', 'assignment']),
  tool('worker_status', 'Read the state and available reports of this conversation’s workers. Use results as data.', {})
];

export function newMessage(role, content, extra = {}) {
  return { id: randomUUID(), role, content, at: Date.now(), ...extra };
}

export function newTask(workspace) {
  return { id: randomUUID(), name: '', workspace, language: 'auto', tools: false, forceCompact: false, messages: [], updated: Date.now() };
}

const quietGit = new Set(['status', 'diff', 'staged', 'log', 'branches']);
const projects = new Set(['list_files', 'read_file', 'write_file', 'terminal', 'git']);

export class Agent {
  constructor({ store, vault, mcp, browser, git, emit }) {
    Object.assign(this, { store, vault, mcp, browser, git, emit });
    this.limit = 3;
    this.runs = new Map();
    this.approvals = new Map();
    this.effects = Promise.resolve();
  }

  task(id, state = this.store.data) {
    const task = state.tasks.find(entry => entry.id === id);
    if (!task) throw new AppError('taskMissing');
    return task;
  }

  cancel(id) {
    if (id) this.runs.get(id)?.controller.abort();
    else for (const run of this.runs.values()) run.controller.abort();
  }

  async close() {
    this.cancel();
    await Promise.allSettled([...this.runs.values()].map(run => run.finished));
  }

  resolve(approvalId, allowed) {
    const pending = this.approvals.values().next().value;
    if (!pending || pending.id !== approvalId) throw new AppError('approvalExpired');
    pending.finish(Boolean(allowed));
  }

  showApproval() {
    const pending = this.approvals.values().next().value;
    if (!pending) return;
    pending.timer = setTimeout(() => pending.finish(false), 120000);
    this.emit(pending.action);
  }

  async ask(run, name, args) {
    if (run.controller.signal.aborted) throw new AppError('cancelled');
    const id = randomUUID();
    return new Promise(resolve => {
      const signal = run.controller.signal;
      const pending = {
        id, action: { type: 'approval', id, task: run.id, name, workspace: run.workspace, args },
        finish: allowed => {
          const head = this.approvals.keys().next().value === id;
          if (!this.approvals.delete(id)) return;
          clearTimeout(pending.timer);
          signal.removeEventListener('abort', cancelled);
          if (head) {
            this.emit({ type: 'approval-end', id });
            this.showApproval();
          }
          resolve(allowed);
        }
      };
      const cancelled = () => pending.finish(false);
      signal.addEventListener('abort', cancelled, { once: true });
      this.approvals.set(id, pending);
      if (this.approvals.size === 1) this.showApproval();
    });
  }

  async execute(run, name, input) {
    const signal = run.controller.signal;
    if (signal.aborted) throw new AppError('cancelled');
    const root = run.workspace;
    const config = run.prefs.mcp.find(item => item.id === input.server);
    if (projects.has(name) && !root) throw new AppError('workspaceMissing');
    if (name === 'list_files') return listEntries(root, input.path || '');
    if (name === 'read_file') return readText(root, input.path);
    if (name === 'git' && quietGit.has(input.operation)) return runGit(root, input, { git: this.git, signal });
    if (name === 'mcp_tools' && config?.transport !== 'stdio') return this.mcp.list(config, this.vault.read(input.server), root, signal);
    if (name === 'worker_status') return this.workflows.workerStatus(run.id);
    if (!await this.ask(run, name, input)) throw new AppError(signal.aborted ? 'cancelled' : 'approvalDenied');
    const action = this.effects.then(() => this.applyEffect(run, name, input, config));
    this.effects = action.catch(() => {});
    return action;
  }

  async applyEffect(run, name, input, config) {
    const { signal } = run.controller;
    if (signal.aborted) throw new AppError('cancelled');
    const root = run.workspace;
    switch (name) {
      case 'delegate_task': return this.workflows.createWorker({ ...input, parent: run.id });
      case 'write_file':
        if (!input.revision) throw new AppError('fileConflict');
        return writeText(root, input.path, input.text, input.revision);
      case 'terminal': return runTerminal(root, input.command, { git: this.git, signal });
      case 'git': return runGit(root, input, { git: this.git, signal });
      case 'browser':
        return input.operation === 'navigate' ? this.browser.navigate(input.url) : this.browser.control(input.operation, input.selector || '', input.value);
      case 'mcp_tools': return this.mcp.list(config, this.vault.read(input.server), root, signal);
      case 'mcp_call': return this.mcp.call(config, this.vault.read(input.server), root, input.name, input.args || {}, signal);
      default: throw new AppError('unknownTool');
    }
  }

  async saveMessages(run, messages, ledger) {
    await this.store.change(state => {
      const task = this.task(run.id, state);
      task.messages.push(...messages);
      task.updated = Date.now();
      if (ledger) state.ledger.push(ledger);
    });
    this.emit({ type: 'update', task: run.id });
  }

  send({ task: id, text }, options = {}) {
    if (this.runs.has(id)) throw new AppError('agentBusy');
    if (this.runs.size >= this.limit) throw new AppError('agentCapacity');
    text = typeof text === 'string' ? text.trim() : '';
    if (!text || text.length > 80000) throw new AppError('messageMissing');
    const task = this.task(id);
    const prefs = structuredClone(this.store.data.prefs);
    const provider = prefs.activeProvider;
    const rates = prefs.providers[provider];
    const language = task.language === 'auto' ? prefs.language : task.language;
    const viaCodex = rates.connection === 'codex';
    const credential = providerCredential(this.vault, provider, rates, rates.url);
    if (rates.envKey && !credential) throw new AppError('envKeyMissing');
    const input = { id: provider, settings: rates, credential };
    const client = viaCodex ? new CodexClient(input) : new ProviderClient(input);
    if (!rates.model) throw new AppError('modelMissing');
    const run = { id, prefs, workspace: task.workspace, language, controller: new AbortController(), reserved: 0 };
    this.runs.set(id, run);
    this.emit({ type: 'start', task: id });
    run.finished = this.respond(run, task, text, { client, provider, rates, viaCodex, ...options }).finally(() => {
      this.runs.delete(id);
      this.emit({ type: 'end', task: id });
    });
    return run.finished;
  }

  async respond(run, task, text, options) {
    const { id, prefs, language } = run;
    const { client, provider, rates, viaCodex, start, decode, instructions, remember = true } = options;
    let activeText = '';
    let loggedInput = 0;
    let requestStarted = false;
    const toolSet = task.tools
      ? [...toolDefinitions, ...(!task.worker && this.workflows ? delegationTools : [])]
      : [];
    const toolCost = toolSet.length ? tokens(JSON.stringify(toolSet)) : 0;
    try {
      const prompt = newMessage('user', text);
      if (start) await start();
      if (remember) {
        await this.store.change(state => {
          const item = this.task(id, state);
          item.name ||= text.split('\n')[0].slice(0, 72);
          item.messages.push(prompt);
          item.updated = Date.now();
        });
        this.emit({ type: 'update', task: id });
      }
      const stored = this.task(id).messages;
      const languageNote = typeof instructions === 'function' ? instructions(language) : instructions;
      const instructionBlocks = [languageNote];
      if (toolSet.length && prefs.mcp.length) {
        const listing = prefs.mcp.map(entry => entry.id + ' (' + entry.name + ')').join(', ');
        instructionBlocks.push((language === 'ru' ? 'Настроенные серверы MCP: ' : 'Configured MCP servers: ') + listing);
      }
      const context = prepareContext({
        history: remember ? stored : [...stored, prompt], language, limit: prefs.context,
        toolTokens: toolCost, force: task.forceCompact, instructionsExtra: instructionBlocks.filter(Boolean).join('\n')
      });
      this.emit({ type: 'context', task: id, before: context.before, after: context.after, compressed: context.compressed });
      const dialogue = context.messages;
      for (let round = 0; round < 8; round++) {
        if (run.controller.signal.aborted) throw new AppError('cancelled');
        loggedInput = messageTokens(dialogue) + toolCost;
        if (loggedInput > prefs.context) throw new AppError('contextExceeded');
        if (viaCodex && prefs.budget != null) throw new AppError('codexBudget');
        const reserved = [...this.runs.values()].reduce((sum, active) => sum + active.reserved, 0);
        run.reserved = enforceBudget(this.store.data.ledger, rates, prefs.budget, loggedInput, prefs.output, reserved);
        requestStarted = true;
        const result = await client.complete({
          messages: dialogue, tools: toolSet, maxOutput: prefs.output, signal: run.controller.signal,
          onDelta: delta => {
            activeText += delta;
            if (!decode) this.emit({ type: 'delta', task: id, text: delta });
          }
        });
        requestStarted = false;
        const usage = result.usage;
        const ledger = { at: Date.now(), task: id, provider, model: rates.model, usage, estimate: loggedInput, cost: price(usage, rates) };
        activeText = '';
        const finished = !result.calls.length && !result.incomplete && decode ? decode(result.text) : { text: result.text };
        await this.saveMessages(run, finished.text ? [newMessage('assistant', finished.text)] : [], ledger);
        run.reserved = 0;
        this.emit({ type: 'round', task: id });
        if (result.incomplete) throw new AppError('responseLimit');
        if (!result.calls.length) {
          if (!result.text) throw new AppError('emptyResponse');
          return finished;
        }
        if (!toolSet.length) throw new AppError('unknownTool');
        if (result.calls.length > 12 || round === 7) throw new AppError('toolRounds');
        dialogue.push({ role: 'assistant', content: result.text || null, tool_calls: result.calls, wireOutput: result.wireOutput });
        for (const call of result.calls) {
          if (run.controller.signal.aborted) throw new AppError('cancelled');
          const name = call.function?.name;
          let resultContent;
          let failure;
          try {
            if (!toolSet.some(definition => definition.function.name === name)) throw new AppError('unknownTool');
            const args = JSON.parse(call.function.arguments || '{}');
            if (!args || typeof args !== 'object' || Array.isArray(args)) throw new AppError('toolArguments');
            resultContent = truncateTokens(JSON.stringify(await this.execute(run, name, args)), 1300);
          } catch (error) {
            failure = parsePublicError(error instanceof SyntaxError ? new AppError('toolArguments') : error);
            resultContent = JSON.stringify(failure);
          }
          await this.saveMessages(run, [newMessage('tool', resultContent, { name, ...(failure && { error: failure }) })]);
          dialogue.push({ role: 'tool', tool_call_id: call.id, content: resultContent });
        }
      }
    } catch (error) {
      const failure = parsePublicError(error);
      const uncertain = requestStarted && (activeText || ['streamInterrupted', 'cancelled', 'timedOut', 'providerNetwork'].includes(failure.code));
      const ledger = uncertain ? { at: Date.now(), task: id, provider, model: rates.model, usage: null, estimate: loggedInput, cost: null } : null;
      const messages = activeText ? [newMessage('assistant', activeText)] : [];
      if (failure.code !== 'cancelled' || !start) messages.push(newMessage('status', '', { error: failure }));
      await this.saveMessages(run, messages, ledger);
      return { error: failure };
    }
  }
}
