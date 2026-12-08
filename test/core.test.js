import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { Store, Vault, apiSettings, defaultPreferences, endpoint, providerSettings, usageSettings } from '../src/main/core.js';
import { importCodexConfig } from '../src/main/provider-config.js';
import { enforceBudget, normalizeUsage, prepareContext, price, tokens } from '../src/main/context.js';
import { listEntries, makeDirectory, moveEntry, readText, workspacePath, writeText } from '../src/main/workspace.js';

async function temporary(t) {
  const root = await mkdtemp(path.join(tmpdir(), 'forma-unit-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

test('first launch uses Russian and simultaneous saves preserve both changes', async t => {
  const root = await temporary(t);
  const store = new Store(root);
  await store.initialize();
  assert.equal(store.data.prefs.language, 'ru');
  await Promise.all([
    store.change(state => { state.prefs.language = 'en'; }),
    store.change(state => { state.prefs.onboarded = true; })
  ]);
  const next = new Store(root);
  await next.initialize();
  assert.equal(next.data.prefs.language, 'en');
  assert.equal(next.data.prefs.onboarded, true);
});

test('corrupt profile is preserved and the last usable file is restored', async t => {
  const root = await temporary(t);
  const store = new Store(root);
  await store.initialize();
  await store.change(state => { state.prefs.language = 'en'; });
  await store.change(state => { state.prefs.budget = 1; });
  await writeFile(store.file, 'damaged');
  const next = new Store(root);
  await next.initialize();
  assert.equal(next.recovery, 'profileRestored');
  assert.equal(next.data.prefs.language, 'en');
  assert.equal(next.data.prefs.budget, null);
});

test('custom endpoints and provider settings validate the intended addresses', () => {
  assert.equal(endpoint('http://127.0.0.1:9020/v1/'), 'http://127.0.0.1:9020/v1');
  assert.equal(endpoint('https://example.com/v1'), 'https://example.com/v1');
  assert.equal(endpoint('http://example.com/', { browser: true }), 'http://example.com/');
  assert.throws(() => endpoint('http://example.com/v1'), { code: 'invalidUrl' });
  assert.throws(() => endpoint('https://key@example.com/v1'), { code: 'invalidUrl' });
  assert.throws(() => providerSettings('constructor', {}), { code: 'invalidProvider' });
  assert.equal(providerSettings('openai', { url: 'https://other.test/v1', model: 'foo', wire: 'chat', input: 0 }).url, 'https://other.test/v1');
  assert.equal(providerSettings('agentrouter', { model: 'foo', connection: 'codex', wire: 'chat' }).wire, 'responses');
  assert.deepEqual(usageSettings({ context: '4000', output: '512', budget: '' }), { context: 4000, output: 512, budget: null });
});

test('provider import selects the active TOML profile without importing secrets or unrelated settings', () => {
  const result = importCodexConfig([
    'model = "gpt-6.2-sol"', 'model_provider = "ar"',
    '[model_providers.unused]', 'base_url = "https://unused.example/v1"',
    '[model_providers.ar]', 'base_url = "https://agentrouter.org/v1/"',
    'env_key = "AGENTROUTER_API_KEY"', 'wire_api = "responses"',
    'experimental_bearer_token = "excluded"'
  ].join('\n'));
  assert.deepEqual(result, { id: 'agentrouter', settings: {
    model: 'gpt-6.2-sol', url: 'https://agentrouter.org/v1', envKey: 'AGENTROUTER_API_KEY', connection: 'codex', wire: 'responses'
  } });
  assert.throws(() => importCodexConfig('model = [broken'), { code: 'providerConfigFile' });
});

test('the generic API form keeps an existing connection and routes a new URL without a provider selection', () => {
  const prefs = defaultPreferences();
  prefs.activeProvider = 'agentrouter';
  prefs.providers.agentrouter.envKey = 'TEST_API_KEY';
  const existing = prefs.providers.agentrouter;
  const unchanged = apiSettings(prefs, existing);
  assert.equal(unchanged.id, 'agentrouter');
  assert.equal(unchanged.settings.connection, 'codex');
  assert.equal(unchanged.settings.envKey, 'TEST_API_KEY');
  assert.equal(apiSettings(prefs, existing, 'new-key').settings.envKey, '');
  const alternate = apiSettings(prefs, { url: 'http://127.0.0.1:8080/v1/', model: 'local', wire: 'chat' });
  assert.equal(alternate.id, 'custom');
  assert.equal(alternate.settings.connection, 'direct');
  assert.equal(alternate.settings.url, 'http://127.0.0.1:8080/v1');
  assert.equal(alternate.settings.envKey, '');
});

test('vault loads legacy values asynchronously and keeps keys bound to their configured API URL', async t => {
  const root = await temporary(t);
  const testStorage = {
    async isAsyncEncryptionAvailable() { return true; },
    async encryptStringAsync(text) { return Buffer.from(text).reverse(); },
    async decryptStringAsync(bytes) { return { result: Buffer.from(bytes).reverse().toString(), shouldReEncrypt: false }; }
  };
  const source = 'https://original.example/v1';
  const other = 'https://different.example/v1';
  const vault = new Vault(root, testStorage);
  await writeFile(vault.file, await testStorage.encryptStringAsync('{"agentrouter":"old-key"}'));
  await vault.initialize();
  assert.equal(vault.read('agentrouter', source, source), 'old-key');
  assert.equal(vault.read('agentrouter', other, source), '');
  await vault.bind('agentrouter', source);
  const restored = new Vault(root, testStorage);
  await restored.initialize();
  assert.equal(restored.read('agentrouter', other, other), '');
  assert.equal(restored.read('agentrouter', source, other), 'old-key');
});

test('context is language-aware and preserves the latest request when compressing older turns', () => {
  const history = Array.from({ length: 14 }, (_, i) => ({
    role: i % 2 ? 'assistant' : 'user', content: ('Older instruction ' + i + ' с примером. ').repeat(120)
  }));
  history.push({ role: 'user', content: 'Keep this latest request as is.' });
  const result = prepareContext({ history, language: 'ru', limit: 1024 });
  assert.match(result.messages[0].content, /на русском языке/);
  assert.match(result.summary, /Сжатая история/);
  assert.equal(result.messages.at(-1).content, history.at(-1).content);
  assert.ok(result.compressed && result.after <= 1024 && result.before > result.after);
  assert.equal(history.length, 15);
  assert.ok(tokens('Добрый день') > 0);
  assert.match(prepareContext({ history: [], language: 'en', limit: 1024 }).messages[0].content, /Reply in English/);
});

test('billing uses actual cached tokens and unknown usage stays unknown', () => {
  const rates = { input: 5, cached: 1, output: 20 };
  const usage = normalizeUsage({ input_tokens: 1000, output_tokens: 200, input_tokens_details: { cached_tokens: 400 } });
  assert.equal(price(usage, rates), 0.0074);
  assert.equal(price(usage, { ...rates, output: null }), null);
  assert.equal(normalizeUsage({ prompt_tokens: 22 }), null);
  assert.throws(() => enforceBudget([{ cost: null }], rates, 1, 512, 512), { code: 'budgetUnknown' });
  assert.throws(() => enforceBudget([{ cost: 1 }], rates, 1, 512, 512), { code: 'budgetExceeded' });
  assert.doesNotThrow(() => enforceBudget([], rates, 1, 512, 512));
});

test('file operations retain revisions and reject overwrites, traversal and Git internals', async t => {
  const root = await temporary(t);
  await makeDirectory(root, 'вложенные');
  const location = 'вложенные/файл.js';
  const first = await writeText(root, location, 'Исходный текст\r\n', 'new');
  assert.equal((await readText(root, location)).text, 'Исходный текст\r\n');
  await writeFile(path.join(root, location), 'external');
  await assert.rejects(writeText(root, location, 'conflict', first.revision), { code: 'fileConflict' });
  await moveEntry(root, location, 'moved.js');
  assert.equal(await readFile(path.join(root, 'moved.js'), 'utf8'), 'external');
  assert.deepEqual((await listEntries(root)).map(entry => entry.name), ['вложенные', 'moved.js']);
  for (const invalid of ['../outside', 'nested/../outside', '.git/config', 'C:\\Windows', 'NUL.txt']) {
    await assert.rejects(workspacePath(root, invalid, { missing: true }), { code: 'invalidPath' });
  }
});
