import { randomUUID } from 'node:crypto';
import { mkdir, open, readFile, rename, rm } from 'node:fs/promises';
import path from 'node:path';

export class AppError extends Error {
  constructor(code, details = {}) {
    super(code);
    this.code = code;
    this.details = details;
  }
}

export const providers = {
  openai: { url: 'https://api.openai.com/v1', model: 'gpt-4.1-mini', wire: 'responses', connection: 'direct', cliPath: '', envKey: '', input: null, cached: null, output: null },
  agentrouter: { url: 'https://agentrouter.org/v1', model: 'gpt-6.2-sol', wire: 'responses', connection: 'codex', cliPath: '', envKey: '', input: null, cached: null, output: null },
  custom: { url: '', model: '', wire: 'chat', connection: 'direct', cliPath: '', envKey: '', input: null, cached: null, output: null }
};

export const supportedLanguage = value => value === 'en' ? 'en' : 'ru';

export function defaultPreferences() {
  return {
    language: 'ru', onboarded: false, activeProvider: 'openai',
    providers: structuredClone(providers), workspace: '',
    budget: null, context: 12000, output: 1024, updateUrl: '', mcp: []
  };
}

function initialState() {
  return { format: 1, prefs: defaultPreferences(), tasks: [], activeTask: null, ledger: [] };
}

function validState(value) {
  return value?.format === 1 && value.prefs && typeof value.prefs === 'object'
    && Array.isArray(value.tasks) && Array.isArray(value.ledger);
}

export async function atomicWrite(file, content) {
  const temporary = path.join(path.dirname(file), '.' + randomUUID() + '.tmp');
  let handle;
  try {
    handle = await open(temporary, 'wx', 0o600);
    await handle.writeFile(content);
    await handle.sync();
    await handle.close();
    handle = undefined;
    for (let attempt = 0; ; attempt++) {
      try {
        await rename(temporary, file);
        break;
      } catch (error) {
        if (!['EPERM', 'EBUSY', 'EACCES'].includes(error.code) || attempt === 4) throw error;
        await new Promise(resolve => setTimeout(resolve, 50 * (attempt + 1)));
      }
    }
  } finally {
    await handle?.close().catch(() => {});
    await rm(temporary, { force: true }).catch(() => {});
  }
}

export class Store {
  constructor(directory) {
    this.directory = directory;
    this.file = path.join(directory, 'profile.json');
    this.backup = path.join(directory, 'profile.last-good.json');
    this.data = initialState();
    this.queue = Promise.resolve();
    this.recovery = '';
  }

  async initialize() {
    await mkdir(this.directory, { recursive: true });
    const load = async file => {
      const value = JSON.parse(await readFile(file, 'utf8'));
      if (!validState(value)) throw new Error('Unrecognized profile');
      return value;
    };
    try {
      this.data = await load(this.file);
    } catch (primaryError) {
      try {
        this.data = await load(this.backup);
        this.recovery = 'profileRestored';
      } catch (backupError) {
        if (primaryError.code === 'ENOENT' && backupError.code === 'ENOENT') return;
        this.recovery = 'profileRecoveredEmpty';
      }
      const suffix = '.corrupt-' + Date.now();
      if (primaryError.code !== 'ENOENT') await rename(this.file, this.file + suffix);
      if (this.recovery === 'profileRecoveredEmpty') {
        await rename(this.backup, this.backup + suffix).catch(error => {
          if (error.code !== 'ENOENT') throw error;
        });
      }
      await atomicWrite(this.file, JSON.stringify(this.data));
    }
    const defaults = defaultPreferences();
    this.data.prefs = { ...defaults, ...this.data.prefs };
    for (const id of Object.keys(providers)) {
      this.data.prefs.providers[id] = { ...defaults.providers[id], ...this.data.prefs.providers[id] };
    }
  }

  change(transform) {
    const operation = this.queue.then(async () => {
      const next = structuredClone(this.data);
      const result = await transform(next);
      await atomicWrite(this.backup, JSON.stringify(this.data));
      await atomicWrite(this.file, JSON.stringify(next));
      this.data = next;
      return result;
    });
    this.queue = operation.catch(() => {});
    return operation;
  }
}

export class Vault {
  constructor(directory, secureStorage) {
    this.file = path.join(directory, 'credentials.dat');
    this.storage = secureStorage;
    this.entries = {};
    this.queue = Promise.resolve();
    this.encryptionAvailable = false;
  }

  async initialize() {
    this.encryptionAvailable = await this.storage.isAsyncEncryptionAvailable().catch(() => false);
    try {
      const buffer = await readFile(this.file);
      if (!this.encryptionAvailable) throw new AppError('vaultUnavailable');
      const { result, shouldReEncrypt } = await this.storage.decryptStringAsync(buffer);
      const entries = JSON.parse(result);
      if (!entries || typeof entries !== 'object' || Array.isArray(entries)) throw new AppError('vaultLocked');
      this.entries = entries;
      if (shouldReEncrypt) {
        await this.storage.encryptStringAsync(result)
          .then(encrypted => atomicWrite(this.file, encrypted)).catch(() => {});
      }
    } catch (error) {
      if (error.code !== 'ENOENT') this.problem = error.code === 'vaultUnavailable' ? 'vaultUnavailable' : 'vaultLocked';
    }
  }

  get available() {
    return this.encryptionAvailable && !this.problem;
  }

  has(id, scope, legacyScope) {
    return Boolean(this.available && this.read(id, scope, legacyScope));
  }

  read(id, scope, legacyScope) {
    if (this.problem) throw new AppError(this.problem);
    const entry = Object.hasOwn(this.entries, id) ? this.entries[id] : null;
    if (typeof entry === 'string') return scope && scope !== legacyScope ? '' : entry;
    return entry?.scope === scope ? entry?.key || '' : '';
  }

  async bind(id, scope) {
    const old = Object.hasOwn(this.entries, id) ? this.entries[id] : null;
    if (typeof old === 'string' && old) await this.set(id, old, scope);
  }

  set(id, key, scope) {
    const operation = this.queue.then(async () => {
      if (!this.available) throw new AppError(this.problem || 'vaultUnavailable');
      const next = { ...this.entries };
      if (key) next[id] = scope ? { key, scope } : key;
      else delete next[id];
      const data = await this.storage.encryptStringAsync(JSON.stringify(next)).catch(() => {
        throw new AppError('vaultUnavailable');
      });
      await atomicWrite(this.file, data);
      this.entries = next;
    });
    this.queue = operation.catch(() => {});
    return operation;
  }

  clear() {
    const operation = this.queue.then(async () => {
      await rm(this.file, { force: true });
      this.entries = {};
      this.problem = '';
    });
    this.queue = operation.catch(() => {});
    return operation;
  }
}

export function endpoint(value, { browser = false } = {}) {
  let url;
  try { url = new URL(value); } catch { throw new AppError('invalidUrl'); }
  if (url.username || url.password || !['https:', 'http:'].includes(url.protocol)) throw new AppError('invalidUrl');
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  if (!browser && (!local && url.protocol !== 'https:' || url.search || url.hash)) throw new AppError('invalidUrl');
  return browser ? url.href : url.href.replace(/\/+$/, '');
}

function number(value, min, max, integer = false) {
  if (value === '' || value === null || value === undefined) return null;
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed < min || parsed > max || integer && !Number.isInteger(parsed)) {
    throw new AppError('invalidNumber');
  }
  return parsed;
}

export function providerSettings(id, value) {
  const defaults = Object.hasOwn(providers, id) && providers[id];
  if (!defaults || !value) throw new AppError('invalidProvider');
  const model = String(value.model || '').trim();
  if (model.length > 160 || /[\r\n]/.test(model)) throw new AppError('modelMissing');
  const connection = id === 'agentrouter' && (value.connection || defaults.connection) === 'codex' ? 'codex' : 'direct';
  const cliPath = String(value.cliPath || '').trim();
  if (cliPath && (!path.isAbsolute(cliPath) || path.extname(cliPath).toLowerCase() !== '.exe' || /[\x00-\x1f]/.test(cliPath))) {
    throw new AppError('codexPath');
  }
  const envKey = String(value.envKey || '').trim();
  if (envKey && !/^[A-Z_][A-Z0-9_]{0,127}$/i.test(envKey)) throw new AppError('invalidEnvKey');
  return {
    url: value.url ? endpoint(value.url.trim()) : defaults.url,
    model,
    wire: connection === 'codex' ? 'responses' : ['chat', 'responses'].includes(value.wire) ? value.wire : defaults.wire,
    connection, cliPath: connection === 'codex' ? cliPath : '', envKey,
    input: number(value.input, 0, 100000),
    cached: number(value.cached, 0, 100000),
    output: number(value.output, 0, 100000)
  };
}

export function providerIdForUrl(url) {
  const host = new URL(url).hostname;
  if (host === 'api.openai.com') return 'openai';
  if (host === 'agentrouter.org') return 'agentrouter';
  return 'custom';
}

export function apiSettings(prefs, draft, credential) {
  const url = endpoint(String(draft?.url ?? '').trim());
  const current = prefs.providers[prefs.activeProvider];
  const id = current?.url === url ? prefs.activeProvider : providerIdForUrl(url);
  const saved = prefs.providers[id];
  const sameEndpoint = saved.url === url;
  const wire = draft.wire || (sameEndpoint ? saved.wire : providers[id].wire);
  const connection = wire === 'responses' && sameEndpoint && wire === saved.wire ? saved.connection
    : wire === 'responses' ? providers[id].connection : 'direct';
  const settings = providerSettings(id, {
    ...draft, url, wire, connection,
    cliPath: sameEndpoint ? draft.cliPath : '',
    envKey: credential ? '' : draft.envKey
  });
  if (!settings.model) throw new AppError('modelMissing');
  return { id, settings, previousUrl: saved.url };
}

export function providerCredential(vault, id, settings, previousUrl, credential, clear) {
  if (clear) return '';
  if (typeof credential === 'string' && credential.trim()) return credential.trim();
  if (settings.envKey) return process.env[settings.envKey]?.trim() || '';
  return vault.read(id, settings.url, previousUrl);
}

export function usageSettings(value) {
  const context = number(value.context, 1024, 120000, true);
  const output = number(value.output, 16, 32768, true);
  if (!context || !output) throw new AppError('invalidNumber');
  return { budget: number(value.budget, 0, 100000), context, output };
}

export function parsePublicError(error) {
  return error instanceof AppError ? { code: error.code, details: error.details } : { code: 'internal', details: {} };
}

export function publicState(store, vault, runtime) {
  const { prefs, tasks, activeTask, ledger } = store.data;
  return {
    prefs, tasks, activeTask, ledger,
    credentials: Object.fromEntries([
      ...Object.keys(providers).map(id => {
        const { url, envKey } = prefs.providers[id];
        return [id, envKey ? Boolean(process.env[envKey]?.trim()) : vault.has(id, url, url)];
      }),
      ...prefs.mcp.map(mcp => [mcp.id, vault.has(mcp.id)])
    ]),
    recovery: store.recovery,
    vaultAvailable: vault.available,
    vaultProblem: vault.problem || '',
    ...runtime
  };
}
