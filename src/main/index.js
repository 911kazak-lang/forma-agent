import { app, BrowserWindow, dialog, ipcMain, Menu, protocol, safeStorage, shell } from 'electron';
import { existsSync, mkdirSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Agent, newTask } from './agent.js';
import { Workflows } from './workflows.js';
import { BrowserService } from './browser.js';
import { summarize, messageTokens, tokens } from './context.js';
import { AppError, apiSettings, atomicWrite, defaultPreferences, endpoint, parsePublicError, providerCredential, publicState, Store, supportedLanguage, usageSettings, Vault } from './core.js';
import { mcpConfiguration, McpService } from './mcp.js';
import { ProviderClient } from './provider.js';
import { CodexClient, findCodex } from './codex.js';
import { importCodexConfig } from './provider-config.js';
import { Updates } from './updater.js';
import { listEntries, makeDirectory, moveEntry, readText, runGit, runTerminal, trashEntry, workspaceRoot, writeText } from './workspace.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '../..');
const host = 'forma://app/';
const portable = Boolean(process.env.PORTABLE_EXECUTABLE_DIR);
const profileArgument = app.commandLine.getSwitchValue('forma-profile');
app.setName('Forma Agent');
if (portable || profileArgument) {
  const directory = profileArgument && path.isAbsolute(profileArgument)
    ? profileArgument : path.join(process.env.PORTABLE_EXECUTABLE_DIR || app.getPath('userData'), 'Forma Agent Data');
  mkdirSync(directory, { recursive: true });
  app.setPath('userData', directory);
}
protocol.registerSchemesAsPrivileged([{ scheme: 'forma', privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true } }]);
for (const stream of [process.stdout, process.stderr]) {
  stream.on('error', error => {
    if (!['EPIPE', 'ERR_STREAM_DESTROYED'].includes(error.code)) throw error;
  });
}

let window;
let store;
let vault;
let agent;
let workflows;
let mcp;
let browser;
let updater;
let terminal;
let dictionary;
let quitting = false;
let diagnosed = [];
const git = [path.join(process.resourcesPath, 'git/cmd/git.exe'), path.join(root, '.build/git/cmd/git.exe')].find(existsSync);
const systemLocale = Intl.DateTimeFormat().resolvedOptions().locale;
const send = event => { if (window && !window.isDestroyed()) window.webContents.send('forma:event', event); };
const t = key => dictionary?.[store?.data.prefs.language || 'ru']?.[key] || 'Forma Agent';
const getWorkspace = () => store.data.prefs.workspace;

function trustedWindow() {
  window = new BrowserWindow({
    title: 'Forma Agent', width: 1450, height: 930, minWidth: 850, minHeight: 600,
    backgroundColor: '#111413', show: false, autoHideMenuBar: true,
    webPreferences: { preload: path.join(here, 'preload.cjs'), sandbox: true, contextIsolation: true, nodeIntegration: false, spellcheck: false }
  });
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  window.webContents.on('will-navigate', event => event.preventDefault());
  window.once('ready-to-show', () => window.show());
  window.on('closed', () => { window = null; browser.close(); });
  window.loadURL(host + 'index.html').catch(() => dialog.showErrorBox('Forma Agent', t('error.internal')));
}

function runtime() {
  return {
    version: app.getVersion(), systemLocale, portable, profile: app.getPath('userData'),
    gitBundled: Boolean(git), installed: updater.installed, update: updater.state,
    defaultUpdateUrl: updater.defaultUrl, activeRuns: [...agent.runs.keys()], runLimit: agent.limit,
    terminalRunning: Boolean(terminal)
  };
}

async function diagnostics() {
  let repository = null;
  if (getWorkspace()) repository = await runGit(getWorkspace(), { operation: 'status' }, { git, timeout: 4000 }).catch(() => null);
  return {
    appVersion: app.getVersion(), platform: process.platform, arch: process.arch, windowsBuild: os.release(),
    electron: process.versions.electron, node: process.versions.node, packaged: app.isPackaged, portable,
    profileRecovery: store.recovery || null, workspaceAvailable: getWorkspace() ? Boolean(await workspaceRoot(getWorkspace()).catch(() => null)) : null,
    gitBundled: Boolean(git), gitRepository: repository ? repository.code === 0 : null,
    encryptedStorage: vault.available, provider: store.data.prefs.activeProvider,
    mcpServers: store.data.prefs.mcp.length, update: updater.state,
    events: diagnosed
  };
}

function taskFor(id) { return agent.task(id); }
function mcpItem(id) { return store.data.prefs.mcp.find(item => item.id === id); }

const methods = {
  init: () => ({ ...publicState(store, vault, runtime()), dictionary }),
  state: () => publicState(store, vault, runtime()),
  language: async ({ value }) => {
    const language = supportedLanguage(value);
    await store.change(state => { state.prefs.language = language; });
    return language;
  },
  onboard: () => store.change(state => { state.prefs.onboarded = true; }),
  providerSave: async ({ settings, credential, clear }) => {
    if (credential && (typeof credential !== 'string' || credential.length > 6000 || /[\r\n]/.test(credential))) throw new AppError('invalidKey');
    const key = credential?.trim() || '';
    const { id, settings: value, previousUrl } = apiSettings(store.data.prefs, settings, key);
    if (key || clear && previousUrl === value.url) await vault.set(id, key, value.url);
    else if (previousUrl !== value.url) await vault.bind(id, previousUrl);
    await store.change(state => {
      state.prefs.providers[id] = value;
      state.prefs.activeProvider = id;
    });
    return id === 'custom' || (value.envKey ? Boolean(process.env[value.envKey]?.trim()) : vault.has(id, value.url, value.url));
  },
  providerModels: async ({ settings: draft, credential, clear }) => {
    if (credential && (typeof credential !== 'string' || credential.length > 6000 || /[\r\n]/.test(credential))) throw new AppError('invalidKey');
    const key = credential?.trim() || '';
    const { id, settings, previousUrl } = apiSettings(store.data.prefs, draft, key);
    const secret = providerCredential(vault, id, settings, previousUrl, key, clear && !key && previousUrl === settings.url);
    if (settings.envKey && !secret) throw new AppError('envKeyMissing');
    if (settings.connection === 'codex') {
      if (store.data.prefs.budget != null) throw new AppError('codexBudget');
      const result = await new CodexClient({ settings, credential: secret }).complete({
        messages: [{ role: 'user', content: 'Reply exactly OK.' }]
      });
      return { kind: 'generation', models: [], model: settings.model, usage: result.usage };
    }
    return { kind: 'catalog', models: await new ProviderClient({ id, settings, credential: secret }).models() };
  },
  providerImport: async () => {
    const selected = (await dialog.showOpenDialog(window, {
      title: t('settings.importConfig'), defaultPath: path.join(app.getPath('home'), '.codex', 'config.toml'),
      filters: [{ name: 'TOML', extensions: ['toml'] }], properties: ['openFile']
    })).filePaths[0];
    if (!selected) return null;
    const bytes = await readFile(selected).catch(() => { throw new AppError('providerConfigFile'); });
    if (bytes.length > 1024 * 1024) throw new AppError('providerConfigFile');
    return importCodexConfig(bytes.toString('utf8'));
  },
  codexChoose: async () => {
    const defaultPath = await findCodex();
    const file = await dialog.showOpenDialog(window, {
      title: t('settings.codexPath'), defaultPath: defaultPath || undefined,
      properties: ['openFile'], filters: [{ name: 'EXE', extensions: ['exe'] }]
    });
    return file.filePaths[0] || '';
  },
  usageSave: async input => {
    const settings = usageSettings(input);
    await store.change(state => Object.assign(state.prefs, settings));
  },
  workspaceChoose: async () => {
    const result = await dialog.showOpenDialog(window, {
      title: t('files.choose'), buttonLabel: t('files.choose'), properties: ['openDirectory', 'createDirectory'],
      ...(getWorkspace() && { defaultPath: getWorkspace() })
    });
    if (result.canceled) return '';
    const selected = await workspaceRoot(result.filePaths[0]);
    const last = getWorkspace();
    await store.change(state => {
      state.prefs.workspace = selected;
      const active = state.tasks.find(task => task.id === state.activeTask);
      if (active && !active.messages.length) active.workspace = selected;
    });
    if (last !== selected) await mcp.closeAll();
    return selected;
  },
  fileList: ({ path }) => listEntries(getWorkspace(), path || ''),
  fileRead: ({ path }) => readText(getWorkspace(), path),
  fileWrite: ({ path, text, revision }) => writeText(getWorkspace(), path, text, revision),
  fileMkdir: ({ path }) => makeDirectory(getWorkspace(), path),
  fileMove: ({ from, to }) => moveEntry(getWorkspace(), from, to),
  fileTrash: ({ path }) => trashEntry(getWorkspace(), path, absolute => shell.trashItem(absolute)),
  terminalRun: async ({ command }) => {
    if (terminal) throw new AppError('terminalBusy');
    terminal = new AbortController();
    try {
      return await runTerminal(getWorkspace(), command, { git, signal: terminal.signal, output: message => send({ type: 'terminal', ...message }) });
    } finally { terminal = undefined; }
  },
  terminalStop: () => { terminal?.abort(); },
  git: input => runGit(getWorkspace(), input, { git }),
  mcpSave: async input => {
    const current = input.id && mcpItem(input.id);
    if (input.id && !current) throw new AppError('mcpMissing');
    const item = mcpConfiguration(input, current?.id);
    if (input.credential && (typeof input.credential !== 'string' || input.credential.length > 6000 || /[\r\n]/.test(input.credential))) throw new AppError('invalidKey');
    if (input.clear || input.credential || (item.transport === 'stdio' && vault.has(item.id))) {
      await vault.set(item.id, input.clear || item.transport === 'stdio' ? '' : input.credential.trim());
    }
    await mcp.close(item.id);
    await store.change(state => {
      const index = state.prefs.mcp.findIndex(saved => saved.id === item.id);
      if (index !== -1) state.prefs.mcp.splice(index, 1, item);
      else state.prefs.mcp.push(item);
    });
    return item.id;
  },
  mcpDelete: async ({ id }) => {
    if (!mcpItem(id)) throw new AppError('mcpMissing');
    await mcp.close(id);
    if (vault.has(id)) await vault.set(id, '');
    await store.change(state => { state.prefs.mcp = state.prefs.mcp.filter(item => item.id !== id); });
  },
  mcpList: ({ id }) => mcp.list(mcpItem(id), vault.read(id), getWorkspace()),
  mcpCall: ({ id, name, args }) => mcp.call(mcpItem(id), vault.read(id), getWorkspace(), name, args),
  browserNavigate: ({ url }) => browser.navigate(url),
  browserControl: ({ operation, selector, value }) => browser.control(operation, selector || '', value),
  browserCapture: async () => {
    const bytes = await browser.capture();
    const result = await dialog.showSaveDialog(window, {
      title: t('browser.capture'), defaultPath: 'forma-' + Date.now() + '.png', filters: [{ name: 'PNG', extensions: ['png'] }]
    });
    if (result.canceled) return false;
    await atomicWrite(result.filePath, bytes);
    return true;
  },
  taskNew: async () => {
    const task = newTask(getWorkspace());
    await store.change(state => {
      state.tasks.unshift(task);
      state.activeTask = task.id;
    });
    return task.id;
  },
  taskSelect: ({ id }) => store.change(state => {
    taskFor(id);
    state.activeTask = id;
  }),
  taskRename: ({ id, name }) => store.change(state => {
    if (typeof name !== 'string' || !name.trim() || name.length > 72) throw new AppError('invalidName');
    agent.task(id, state).name = name.trim();
  }),
  taskDelete: ({ id }) => store.change(state => {
    if (workflows.busy(id, state) || workflows.workers(id, state).some(task => workflows.busy(task.id, state))) throw new AppError('agentBusy');
    for (const task of state.tasks) {
      if (task.worker?.parent === id) delete task.worker;
      if (task.continuedTo === id) delete task.continuedTo;
      if (task.continuedFrom === id) delete task.continuedFrom;
    }
    state.tasks = state.tasks.filter(task => task.id !== id);
    if (state.activeTask === id) state.activeTask = state.tasks[0]?.id || null;
  }),
  taskOptions: ({ id, language, tools }) => store.change(state => {
    const task = agent.task(id, state);
    if (language != null) task.language = language === 'auto' ? 'auto' : supportedLanguage(language);
    if (tools != null) task.tools = Boolean(tools);
  }),
  taskCompress: ({ id }) => store.change(state => {
    const task = agent.task(id, state);
    const language = task.language === 'auto' ? state.prefs.language : task.language;
    const older = task.messages.filter(item => item.role !== 'status').slice(0, -3);
    const summary = summarize(older, language);
    if (!summary || tokens(summary) >= messageTokens(older)) throw new AppError('contextShort');
    task.forceCompact = true;
    return { before: messageTokens(older), after: tokens(summary), summary };
  }),
  goalStart: input => workflows.setGoal(input),
  goalGuide: input => workflows.guide(input),
  workerStart: input => workflows.createWorker(input),
  workControl: input => workflows.control(input),
  taskHandoff: ({ id }) => workflows.handoff(id),
  send: input => {
    const task = taskFor(input.task);
    if (task.continuedTo) throw new AppError('workMoved');
    if (workflows.busy(task.id)) throw new AppError('agentBusy');
    if (task.worker) return workflows.control({ id: task.id, kind: 'worker', action: 'resume', assignment: input.text });
    return agent.send(input);
  },
  agentStop: ({ id }) => { if (id) agent.cancel(id); },
  approval: ({ id, allowed }) => agent.resolve(id, allowed),
  updateSave: ({ url }) => store.change(state => {
    const value = url ? endpoint(url) : '';
    if (value && !value.startsWith('https://')) throw new AppError('invalidUrl');
    state.prefs.updateUrl = value;
  }),
  updater: ({ action }) => updater.action(action, store.data.prefs.updateUrl),
  diagnostics,
  exportDiagnostics: async () => {
    const result = await dialog.showSaveDialog(window, {
      title: t('settings.export'), defaultPath: 'forma-diagnostics.json', filters: [{ name: 'JSON', extensions: ['json'] }]
    });
    if (result.canceled) return false;
    await atomicWrite(result.filePath, JSON.stringify(await diagnostics(), null, 2));
    return true;
  },
  openProfile: async () => {
    if (await shell.openPath(app.getPath('userData'))) throw new AppError('fileAccess');
  },
  resetPreferences: async () => {
    if (agent.runs.size || terminal || store.data.tasks.some(task => workflows.busy(task.id))) throw new AppError('agentBusy');
    await mcp.closeAll();
    await store.change(state => {
      state.prefs = { ...defaultPreferences(), language: state.prefs.language };
    });
    await vault.clear();
  }
};

function serveRenderer() {
  const mime = { '.html': 'text/html', '.css': 'text/css', '.js': 'text/javascript', '.woff2': 'font/woff2', '.png': 'image/png' };
  return protocol.handle('forma', async request => {
    const url = new URL(request.url);
    if (url.hostname !== 'app' || !/^\/(?:assets\/)?[A-Za-z0-9_-]+\.[A-Za-z0-9]+$/.test(url.pathname)) return new Response(null, { status: 404 });
    const ext = path.extname(url.pathname);
    if (!mime[ext]) return new Response(null, { status: 404 });
    const bytes = await readFile(path.join(root, 'src/renderer', url.pathname.slice(1))).catch(() => null);
    return bytes ? new Response(bytes, { headers: { 'Content-Type': mime[ext] } }) : new Response(null, { status: 404 });
  });
}

if (!app.requestSingleInstanceLock()) app.quit();
else {
  app.on('second-instance', () => { if (window) { window.show(); window.focus(); } });
  app.on('window-all-closed', () => app.quit());
  app.on('before-quit', event => {
    if (quitting || !store) return;
    event.preventDefault();
    quitting = true;
    terminal?.abort();
    Promise.resolve(workflows?.close()).catch(() => {}).then(() =>
      Promise.allSettled([store.queue, vault?.queue, mcp?.closeAll()])).finally(() => app.quit());
  });
  app.whenReady().then(async () => {
    dictionary = Object.fromEntries(await Promise.all(['ru', 'en'].map(async language => [
      language, JSON.parse(await readFile(path.join(root, 'locales', language + '.json'), 'utf8'))
    ])));
    Menu.setApplicationMenu(null);
    const profile = app.getPath('userData');
    store = new Store(profile);
    vault = new Vault(profile, safeStorage);
    await store.initialize();
    await vault.initialize();
    const version = app.getVersion();
    mcp = new McpService(version, git);
    browser = new BrowserService(() => t('browser.window'));
    const manifest = await readFile(path.join(process.resourcesPath, 'app-update.yml'), 'utf8').catch(() => '');
    const defaultUrl = manifest.match(/^url: (.+)$/m)?.[1];
    updater = new Updates({ installed: app.isPackaged && !portable && process.platform === 'win32', defaultUrl: defaultUrl ? JSON.parse(defaultUrl) : '', emit: send });
    agent = new Agent({ store, vault, mcp, browser, git, emit: event => {
      send(event);
      if (event.type === 'end') workflows.kick();
    } });
    workflows = new Workflows({ store, agent, emit: send });
    agent.workflows = workflows;
    await workflows.recover();
    if (!store.data.activeTask || !store.data.tasks.some(task => task.id === store.data.activeTask)) await methods.taskNew();
    serveRenderer();
    ipcMain.handle('forma:invoke', async (event, method, args) => {
      if (!window || event.sender.id !== window.webContents.id || event.senderFrame?.url !== host + 'index.html' || !Object.hasOwn(methods, method)) {
        return { ok: false, error: { code: 'internal' } };
      }
      try { return { ok: true, value: await methods[method](args || {}) }; }
      catch (error) {
        const failure = parsePublicError(error);
        diagnosed = [...diagnosed.slice(-39), { at: new Date().toISOString(), method, code: failure.code }];
        return { ok: false, error: failure };
      }
    });
    trustedWindow();
  }).catch(error => {
    console.error('Forma Agent startup failed:', error instanceof AppError ? error.code : error.stack);
    dialog.showErrorBox('Forma Agent', t('error.internal'));
    app.quit();
  });
}
