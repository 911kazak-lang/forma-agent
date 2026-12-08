import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { _electron } from 'playwright-core';
import { runtimeEnvironment } from './desktop.js';

const url = process.env.FORMA_CUSTOM_URL;
const model = process.env.FORMA_CUSTOM_MODEL;
if (!url || !model) throw new Error('Set FORMA_CUSTOM_URL and FORMA_CUSTOM_MODEL to a running model server');
const secret = process.env.FORMA_CUSTOM_API_KEY;
const executable = process.argv[2] && path.resolve(process.argv[2]);
const source = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const profile = await mkdtemp(path.join(tmpdir(), 'forma-live-model-'));
let instance;
try {
  instance = await _electron.launch({
    executablePath: executable, args: [...(executable ? [] : [source]), '--forma-profile=' + profile],
    env: runtimeEnvironment(), timeout: 90000
  });
  const page = await instance.firstWindow({ timeout: 35000 });
  page.setDefaultTimeout(35000);
  await page.locator('#locale-en').click();
  await page.locator('#api-options > summary').click();
  await page.locator('#provider-url').fill(url);
  await page.locator('#provider-model').fill(model);
  await page.locator('#provider-wire').selectOption('chat');
  if (secret) await page.locator('#provider-token').fill(secret);
  await page.locator('#provider-test').click();
  await page.locator('#provider-available').waitFor();
  await page.locator('#setup-finish').click();
  await page.locator('#chat-input').fill('Say hello in one short English sentence.');
  await page.locator('#chat-send').click();
  await page.locator('.message.assistant:not(.live) .prose').waitFor({ timeout: 90000 });
  await page.locator('#agent-stop').waitFor({ state: 'detached' });
  assert.ok((await page.locator('.message.assistant .prose').textContent()).trim().length);
  const { value } = await page.evaluate(() => window.forma.invoke('state'));
  const entry = value.ledger.at(-1);
  assert.equal(entry.provider, 'custom');
  assert.equal(entry.model, model);
  assert.ok(entry.usage?.input > 0 && entry.usage?.output > 0);
  console.log('Local model generation verified through the desktop UI. Provider usage input=' + entry.usage.input + ' output=' + entry.usage.output);
} finally {
  await instance?.close().catch(() => {});
  await rm(profile, { recursive: true, force: true, maxRetries: 7, retryDelay: 180 });
}
