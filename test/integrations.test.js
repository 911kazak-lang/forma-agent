import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { ProviderClient } from '../src/main/provider.js';
import { McpService } from '../src/main/mcp.js';
import { runGit, runTerminal } from '../src/main/workspace.js';
import { fixture, fixtureToken } from './fixtures.js';

const testMessage = [{ role: 'system', content: 'Reply in English' }, { role: 'user', content: 'test' }];

test('provider catalog, Chat Completions streaming and Responses streaming use the wire protocol', async t => {
  const mock = await fixture();
  t.after(mock.close);
  for (const wire of ['chat', 'responses']) {
    const api = new ProviderClient({
      id: 'custom', settings: { url: mock.base + '/v1', model: 'forma-test', wire }, credential: fixtureToken
    });
    assert.deepEqual(await api.models(), ['forma-test', 'forma-test-alt']);
    let received = '';
    const result = await api.complete({ messages: testMessage, maxOutput: 80, onDelta: delta => { received += delta; } });
    assert.equal(received, 'Reply verified in English.');
    assert.equal(result.text, received);
    assert.deepEqual(result.usage, { input: 70, output: 12, cached: 10 });
    assert.equal(mock.requests.at(-1).authorized, true);
    assert.equal(mock.requests.at(-1).url, wire === 'chat' ? '/v1/chat/completions' : '/v1/responses');
  }
});

test('provider errors are categorized without exposing credentials or error bodies', async t => {
  const mock = await fixture();
  t.after(mock.close);
  const create = (route, credential = fixtureToken) => new ProviderClient({
    id: 'custom', settings: { url: mock.base + route, model: 'forma-test', wire: 'chat' }, credential
  });
  await assert.rejects(create('/v1', '').models(), { code: 'providerAuth', details: { status: 401 } });
  await assert.rejects(create('/client-blocked').models(), { code: 'providerClientPolicy', details: { status: 401 } });
  await assert.rejects(create('/missing').models(), { code: 'providerNotFound', details: { status: 404 } });
  assert.throws(() => new ProviderClient({ id: 'openai', settings: { url: 'https://api.openai.com/v1' } }), { code: 'keyMissing' });
});

test('MCP lists tools and invokes a real SDK server over HTTP and stdio', async t => {
  const mock = await fixture();
  const service = new McpService('1.0.0');
  t.after(async () => { await service.closeAll(); await mock.close(); });
  for (const config of [
    { id: 'http-test', transport: 'http', url: mock.base + '/mcp' },
    { id: 'stdio-test', transport: 'stdio', command: process.execPath, args: [fileURLToPath(new URL('./mcp-stdio.js', import.meta.url))] }
  ]) {
    const tools = await service.list(config, '', '');
    assert.equal(tools[0].name, 'add');
    assert.deepEqual(tools[0].schema.required, ['left', 'right']);
    const result = await service.call(config, '', '', 'add', { left: 11, right: 4 });
    assert.equal(result.content[0].text, '15');
  }
});

test('terminal streams output, reports exits and stops a running process', async t => {
  const root = await mkdtemp(path.join(tmpdir(), 'forma-terminal-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  let streaming = '';
  const command = process.platform === 'win32' ? 'Write-Output "Форма"; exit 7' : 'echo Форма; exit 7';
  const result = await runTerminal(root, command, { output: event => { if (event.channel === 'stdout') streaming += event.text; } });
  assert.match(streaming, /Форма/);
  assert.equal(result.code, 7);
  assert.equal(result.stdout, streaming);
  const aborter = new AbortController();
  const delay = process.platform === 'win32' ? 'Start-Sleep -Seconds 15' : 'sleep 15';
  const pending = runTerminal(root, delay, { signal: aborter.signal });
  setTimeout(() => aborter.abort(), 400);
  assert.equal((await pending).reason, 'cancelled');
});

test('Git initializes, stages, commits and lists a branch using the bundled binary', async t => {
  const root = await mkdtemp(path.join(tmpdir(), 'forma-git-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const git = process.platform === 'win32' ? path.resolve('.build/git/cmd/git.exe') : undefined;
  const execute = (operation, fields) => runGit(root, { operation, ...fields }, { git });
  assert.equal((await execute('init')).code, 0);
  await writeFile(path.join(root, 'tracked.txt'), 'text');
  assert.match((await execute('status')).stdout, /tracked\.txt/);
  assert.equal((await execute('stage')).code, 0);
  assert.match((await execute('staged')).stdout, /text/);
  assert.equal((await execute('commit', { message: 'Forma test', name: 'Test', email: 'test@example.test' })).code, 0);
  assert.match((await execute('log')).stdout, /Forma test/);
  assert.equal((await execute('switch', { create: true, branch: 'working' })).code, 0);
  assert.match((await execute('branches')).stdout, /\* working/);
});
