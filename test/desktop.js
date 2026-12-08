import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { _electron } from 'playwright-core';
import { childEnvironment } from '../src/main/workspace.js';
import { fixture, fixtureToken, writtenText } from './fixtures.js';

const repo = path.dirname(path.dirname(fileURLToPath(import.meta.url)));

export function runtimeEnvironment() {
  const env = childEnvironment();
  if (process.platform === 'win32') {
    const windows = process.env.SystemRoot || 'C:\\Windows';
    for (const key of Object.keys(env)) if (key.toLowerCase() === 'path') delete env[key];
    env.Path = [windows, path.join(windows, 'System32'), path.join(windows, 'System32', 'WindowsPowerShell', 'v1.0')].join(path.delimiter);
  }
  return env;
}

async function hasText(locator, value) {
  await locator.filter({ hasText: value }).first().waitFor({ timeout: 17000 });
}

async function configure(page, base, { setup = false, wire = 'chat', token = fixtureToken } = {}) {
  await page.locator('#api-options > summary').click();
  await page.locator('#provider-url').fill(base + '/v1');
  await page.locator('#provider-model').fill('forma-test');
  await page.locator('#provider-wire').selectOption(wire);
  if (token) await page.locator('#provider-token').fill(token);
  await page.locator('#provider-test').click();
  await page.locator('#provider-available').waitFor();
  assert.equal(await page.locator('#provider-available option').count(), 3);
  await page.locator(setup ? '#setup-finish' : '#provider-save').click();
}

export async function desktop(executablePath) {
  const temp = await mkdtemp(path.join(tmpdir(), 'forma-desktop-'));
  const profile = path.join(temp, 'profile');
  const project = path.join(temp, 'project');
  let goalSteps = 0;
  const mock = await fixture({ respond: ({ items }) => {
    const system = String(items.find(item => item.role === 'system')?.content || '');
    if (system.includes('Desktop goal fixture') && system.includes('FORMA_GOAL')) {
      goalSteps += 1;
      return goalSteps === 1 ? 'Первый шаг проверен.\n[[FORMA_GOAL:CONTINUE]]' : 'Результат подтверждён.\n[[FORMA_GOAL:DONE]]';
    }
    if (system.includes('Desktop worker fixture')) return 'Отчёт с проверенными данными.';
  } });
  await mkdir(project);
  let instance;
  async function launch() {
    instance = await _electron.launch({
      executablePath, args: [ ...(executablePath ? [] : [repo]), '--forma-profile=' + profile ],
      env: runtimeEnvironment(), timeout: 85000
    });
    const page = await instance.firstWindow({ timeout: 35000 });
    page.setDefaultTimeout(18000);
    return page;
  }
  try {
    let page = await launch();
    page.on('pageerror', error => console.error('renderer:', error.message));
    await hasText(page.locator('h1'), 'Добро пожаловать');
    await page.locator('#provider-token').waitFor();
    assert.equal(await page.locator('#provider-id, #provider-connection').count(), 0);
    assert.equal(await page.locator('#provider-url').isVisible(), false);
    assert.doesNotMatch(await page.locator('form').innerText(), /\b(?:AgentRouter|OpenAI|Codex)\b/i);
    if (process.env.FORMA_SETUP_SCREENSHOT) await page.screenshot({ path: process.env.FORMA_SETUP_SCREENSHOT });
    instance.process().stdout?.destroy();
    instance.process().stderr?.destroy();
    await page.locator('#locale-en').click();
    await hasText(page.locator('h1'), 'Welcome to Forma Agent');
    await configure(page, mock.base, { setup: true });
    await hasText(page.locator('h1'), 'What are we working on?');
    if (process.env.FORMA_SCREENSHOT) await page.screenshot({ path: process.env.FORMA_SCREENSHOT });
    const secrets = await readFile(path.join(profile, 'credentials.dat'));
    assert.equal(secrets.includes(fixtureToken), false);
    assert.equal((await readFile(path.join(profile, 'profile.json'), 'utf8')).includes(fixtureToken), false);
    await instance.close();
    instance = undefined;

    page = await launch();
    page.on('pageerror', error => console.error('renderer:', error.message));
    assert.equal(await page.locator('html').getAttribute('lang'), 'en');
    await page.locator('#nav-settings').click();
    await hasText(page.locator('#settings-provider'), 'API');
    await hasText(page.locator('form'), 'API key configured.');
    await page.locator('#api-options > summary').click();
    await page.locator('#provider-token').fill('incorrect-test-token');
    await page.locator('#provider-test').click();
    await hasText(page.locator('#notices'), 'HTTP 401');
    await page.locator('#provider-token').fill('');
    await page.locator('#provider-test').click();
    await page.locator('#provider-available').waitFor();
    await page.locator('#provider-input').fill('5');
    await page.locator('#provider-cached').fill('1');
    await page.locator('#provider-output').fill('20');
    await page.locator('#provider-save').click();
    await hasText(page.locator('#notices'), 'Saved');
    await page.locator('#settings-usage').click();
    await page.locator('#usage-budget').fill('0.05');
    await page.locator('#usage-save').click();
    await hasText(page.locator('#notices'), 'Saved');
    await page.locator('#nav-agent').click();

    await instance.evaluate(({ dialog }, directory) => {
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [directory] });
    }, project);
    await page.locator('#workspace-choice').click();
    await hasText(page.locator('#workspace-choice'), 'project');
    await page.locator('#chat-input').fill('A simple real request against the local fixture');
    await page.locator('#chat-send').click();
    await hasText(page.locator('.message.assistant .prose'), 'Reply verified in English.');
    await page.locator('#chat-send').waitFor();
    await page.locator('#task-language').selectOption('ru');
    await page.waitForFunction(() => document.querySelector('#task-language')?.value === 'ru');
    await page.locator('#task-tools').check();
    await page.locator('#chat-input').fill('forma-test-write');
    await page.locator('#chat-send').click();
    await hasText(page.locator('#modal'), 'Review tool action');
    await page.locator('#modal button[type=submit]').click();
    await hasText(page.locator('.message.assistant .prose'), 'Ответ проверен на русском.');
    assert.equal(await readFile(path.join(project, 'approved.txt'), 'utf8'), writtenText);
    assert.ok(mock.requests.some(request => request.body.messages?.some(message => message.role === 'tool' && message.tool_call_id === 'write-1')));
    await page.locator('#nav-settings').click();
    await page.locator('#settings-usage').click();
    await hasText(page.locator('tbody'), '0.00055');
    await page.locator('#usage-budget').fill('0');
    await page.locator('#usage-save').click();
    await page.locator('#nav-agent').click();
    const previousRequests = mock.requests.length;
    await page.locator('#chat-input').fill('This should be blocked by the budget.');
    await page.locator('#chat-send').click();
    await hasText(page.locator('.inline-error'), 'exceeds your remaining budget');
    assert.equal(mock.requests.length, previousRequests);

    await page.locator('#nav-files').click();
    await hasText(page.locator('.file-entry'), 'approved.txt');
    await page.locator('#file-new').click();
    await page.locator('#file-dialog-name').fill('notes.txt');
    await page.locator('#modal button[type=submit]').click();
    await page.locator('#file-editor').fill('edited through the app');
    await page.locator('#file-save').click();
    await hasText(page.locator('#notices'), 'Saved');
    assert.equal(await readFile(path.join(project, 'notes.txt'), 'utf8'), 'edited through the app');

    await page.locator('#nav-terminal').click();
    await page.locator('#terminal-command').fill('Write-Output "Форма terminal"; git --version');
    await page.locator('#terminal-run').click();
    await hasText(page.locator('#terminal-output'), 'Форма terminal');
    await hasText(page.locator('#terminal-output'), 'git version');
    await hasText(page.locator('.process-result'), 'Exit code 0');

    await page.locator('#nav-git').click();
    await page.locator('#git-init').click();
    await hasText(page.locator('#git-output'), 'Initialized empty Git repository');
    await page.locator('#git-status').click();
    await hasText(page.locator('#git-output'), 'notes.txt');

    await page.locator('#nav-mcp').click();
    await page.locator('#mcp-add').click();
    await page.locator('#mcp-name').fill('Local protocol server');
    await page.locator('#mcp-url').fill(mock.base + '/mcp');
    await page.locator('#modal button[type=submit]').click();
    await page.locator('#mcp-connect').click();
    await page.locator('#mcp-call-args').fill('{"left":20,"right":22}');
    await page.locator('#mcp-call').click();
    await hasText(page.locator('#mcp-output'), '"42"');
    await page.locator('#mcp-add').click();
    await page.locator('#mcp-name').fill('Bundled Node test');
    await page.locator('#mcp-transport').selectOption('stdio');
    await page.locator('#mcp-command').fill('node');
    await page.locator('#mcp-process-args').fill(JSON.stringify([path.join(repo, 'test', 'mcp-stdio.js')]));
    await page.locator('#modal button[type=submit]').click();
    await page.locator('#mcp-connect').click();
    await page.locator('#mcp-call-args').fill('{"left":12,"right":9}');
    await page.locator('#mcp-call').click();
    await hasText(page.locator('#mcp-output'), '"21"');

    await page.locator('#nav-browser').click();
    await page.locator('#browser-url').fill(mock.base + '/page');
    await page.locator('#browser-open').click();
    await hasText(page.locator('#browser-output'), 'Browser fixture');
    await page.locator('#browser-selector').fill('#field');
    await page.locator('#browser-value').fill('browser action verified');
    await page.locator('#browser-fill').click();
    await page.locator('#browser-selector').fill('#apply');
    await page.locator('#browser-click').click();
    await page.locator('#browser-selector').fill('#text');
    await page.locator('#browser-read').click();
    await hasText(page.locator('#browser-output'), 'browser action verified');

    await page.locator('#nav-settings').click();
    await page.locator('#settings-diagnostics').click();
    await page.locator('#diagnostic-run').click();
    await hasText(page.locator('dl'), 'Windows version');
    await page.locator('#locale-ru').click();
    await hasText(page.locator('h1'), 'Настройки');
    await page.locator('#nav-agent').click();
    await hasText(page.locator('.message.assistant .prose'), 'Ответ проверен на русском.');
    await page.locator('#nav-settings').click();
    await page.locator('#settings-usage').click();
    await page.locator('#usage-budget').fill('');
    await page.locator('#usage-save').click();
    await hasText(page.locator('#notices'), 'Сохранено');
    await page.locator('#nav-agent').click();
    await page.locator('#task-new').click();
    await page.locator('#goal-start').click();
    await page.locator('#goal-objective').fill('Desktop goal fixture');
    await page.locator('#modal button[type=submit]').click();
    await hasText(page.locator('#goal-panel [data-phase="done"]'), 'Завершён');
    assert.equal(goalSteps, 2);
    await page.locator('#worker-start').click();
    await page.locator('#worker-name').fill('Проверка');
    await page.locator('#worker-assignment').fill('Desktop worker fixture');
    await page.locator('#modal button[type=submit]').click();
    await hasText(page.locator('.message.worker'), 'Отчёт с проверенными данными.');
    await page.locator('#context-handoff').click();
    await hasText(page.locator('.message.checkpoint'), 'Отчёт с проверенными данными.');
    assert.equal(await page.locator('#workers-panel .worker-link').count(), 1);
    await page.locator('.message.checkpoint button').click();
    await hasText(page.locator('.moved-chat'), 'Работа продолжена в новом чате.');
    await page.locator('.moved-chat button').click();
    await page.locator('#chat-input').waitFor();
    console.log('Desktop verified: bilingual onboarding and restart, encrypted credentials, API error, streaming and tool approval, budgets, files, PowerShell, bundled Git and Node, MCP, browser, diagnostics');
    console.log('Desktop workflows verified: automatic goal steps, worker report, and a usable continuation');
  } finally {
    await instance?.close().catch(() => {});
    await mock.close();
    await rm(temp, { recursive: true, force: true, maxRetries: 7, retryDelay: 180 });
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  if (process.platform !== 'win32') throw new Error('Desktop test requires Windows');
  await desktop(process.argv[2] ? path.resolve(process.argv[2]) : undefined);
}
