import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { _electron } from 'playwright-core';
import { runtimeEnvironment } from './desktop.js';

const executable = process.argv[2] ? path.resolve(process.argv[2]) : undefined;
const source = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const config = process.env.FORMA_AGENTROUTER_TEST_CONFIG;
assert.ok(config, 'Set FORMA_AGENTROUTER_TEST_CONFIG to a TOML configuration for this test');
assert.ok(process.env.AGENTROUTER_API_KEY, 'The AgentRouter API key is missing from the environment');
const storedProfile = process.env.FORMA_LIVE_AGENTROUTER_PROFILE;
const profile = storedProfile || await mkdtemp(path.join(tmpdir(), 'forma-live-agentrouter-'));
let instance;
let project;
try {
  instance = await _electron.launch({
    executablePath: executable, args: [...(executable ? [] : [source]), '--forma-profile=' + profile],
    env: { ...runtimeEnvironment(), AGENTROUTER_API_KEY: process.env.AGENTROUTER_API_KEY }, timeout: 90000
  });
  const page = await instance.firstWindow({ timeout: 35000 });
  page.on('pageerror', error => console.error('renderer:', error.message));
  page.setDefaultTimeout(35000);
  await page.locator('#setup-finish, #nav-settings').first().waitFor();
  const setup = await page.locator('#setup-finish').isVisible();
  if (!setup) await page.locator('#nav-settings').click();
  await page.locator('#api-options > summary').click();
  await page.locator('#provider-import').waitFor();
  await instance.evaluate(({ dialog }, filename) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [filename] });
  }, path.resolve(config));
  await page.locator('#provider-import').click();
  await page.waitForFunction(() => document.querySelector('#provider-model')?.value === 'gpt-6.2-sol');
  assert.equal(await page.locator('#provider-id, #provider-connection').count(), 0);
  assert.equal(await page.locator('#provider-model').inputValue(), 'gpt-6.2-sol');
  assert.equal(await page.locator('#provider-wire').inputValue(), 'responses');
  assert.equal(await page.locator('#provider-envKey').inputValue(), 'AGENTROUTER_API_KEY');
  await page.locator(setup ? '#setup-finish' : '#provider-save').click();
  if (!setup) {
    await page.locator('#nav-agent').click();
    await page.locator('#task-new').click();
  }
  await page.locator('#chat-input').fill('Ответь ровно OK.');
  await page.locator('#chat-send').click();
  await page.waitForFunction(() => document.querySelector('.message.assistant:not(.live) .prose, .inline-error, #notices [role=alert]'), undefined, { timeout: 145000 });
  const error = await page.locator('.inline-error, #notices [role=alert]').allTextContents();
  assert.equal(error.length, 0, error.join('\n'));
  assert.equal((await page.locator('.message.assistant .prose').last().textContent()).trim(), 'OK');
  const state = (await page.evaluate(() => window.forma.invoke('state'))).value;
  assert.equal(state.prefs.providers[state.prefs.activeProvider].connection, 'codex');
  const entry = state.ledger.at(-1);
  assert.equal(entry.provider, 'agentrouter');
  assert.equal(entry.model, 'gpt-6.2-sol');
  assert.ok(entry.usage?.input > 0 && entry.usage?.output > 0);
  console.log('AgentRouter via the actual Forma interface: gpt-6.2-sol answered OK and reported token usage');
  if (process.env.FORMA_LIVE_WORKFLOWS === '1') {
    project = await mkdtemp(path.join(tmpdir(), 'forma-live-tools-'));
    const proof = randomUUID();
    await writeFile(path.join(project, 'proof.txt'), proof);
    await page.locator('#task-new').click();
    await instance.evaluate(({ dialog }, directory) => {
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [directory] });
    }, project);
    await page.locator('#workspace-choice').click();
    await page.locator('#task-tools').check();
    await page.locator('#goal-start').click();
    await page.locator('#goal-objective').fill('Прочитай файл proof.txt инструментом read_file. Сообщи точное содержание и заверши цель сразу после проверки.');
    await page.locator('#goal-limit').fill('2');
    await page.locator('#modal button[type=submit]').click();
    await page.locator('#goal-panel [data-phase="done"], #goal-panel [data-phase="blocked"], #goal-panel [data-phase="paused"]').first().waitFor({ timeout: 200000 });
    const live = (await page.evaluate(() => window.forma.invoke('state'))).value;
    const task = live.tasks.find(item => item.id === live.activeTask);
    assert.equal(task.goal.phase, 'done', task.goal.error?.code);
    assert.ok(task.messages.some(message => message.role === 'tool' && message.name === 'read_file' && message.content.includes(proof)));
    assert.ok(task.messages.some(message => message.role === 'assistant' && message.content.includes(proof)));
    console.log('Live configured API completed a goal using a real workspace file tool');
  }
  if (process.env.FORMA_LIVE_WORKERS === '1') {
    await page.locator('#task-new').click();
    const names = ['FORMA_ALPHA', 'FORMA_BETA'];
    await page.evaluate(async names => {
      const current = (await window.forma.invoke('state')).value.activeTask;
      await Promise.all(names.map(async name => {
        const response = await window.forma.invoke('workerStart', {
          parent: current, name, assignment: 'Ответь ровно ' + name + '.'
        });
        if (!response.ok) throw new Error(response.error.code);
      }));
    }, names);
    await page.waitForFunction(async () => (await window.forma.invoke('state')).value.activeRuns.length >= 2);
    await page.locator('.message.worker').nth(1).waitFor({ timeout: 160000 });
    const reports = await page.locator('.message.worker .prose').allTextContents();
    for (const name of names) assert.ok(reports.some(report => report.includes(name)));
    console.log('Two live API workers ran in parallel and returned both results to the parent chat');
  }
} finally {
  await instance?.close().catch(() => {});
  if (project) await rm(project, { recursive: true, force: true, maxRetries: 7, retryDelay: 180 });
  if (!storedProfile) await rm(profile, { recursive: true, force: true, maxRetries: 7, retryDelay: 180 });
}
