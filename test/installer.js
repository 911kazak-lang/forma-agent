import assert from 'node:assert/strict';
import { execFile, execFileSync, spawn } from 'node:child_process';
import { createHash, X509Certificate } from 'node:crypto';
import { once } from 'node:events';
import { createReadStream } from 'node:fs';
import { access, copyFile, mkdir, mkdtemp, readFile, readdir, rm, stat } from 'node:fs/promises';
import https from 'node:https';
import net from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as sleep } from 'node:timers/promises';
import { promisify } from 'node:util';
import { _electron, chromium } from 'playwright-core';
import { desktop, runtimeEnvironment } from './desktop.js';

const { version } = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'));
const output = path.resolve(process.env.FORMA_TEST_OUTPUT || 'release');
const setup = path.join(output, 'Forma-Agent-Setup-' + version + '-x64.exe');
const portable = path.join(output, 'Forma-Agent-Portable-' + version + '-x64.exe');
const releaseFiles = new Set(['latest.yml', path.basename(setup), path.basename(setup) + '.blockmap']);
const appName = 'Forma Agent';
const powershell = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32/WindowsPowerShell/v1.0/powershell.exe');
const windowsPaths = () => JSON.parse(execFileSync(powershell, ['-NoProfile', '-NonInteractive', '-Command', [
  '[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)',
  "$roots = @('HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*', 'HKLM:\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*', 'HKLM:\\Software\\WOW6432Node\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*')",
  "$item = Get-ItemProperty $roots -ErrorAction SilentlyContinue | Where-Object DisplayName -match '^Forma Agent(?:\\s|$)' | Select-Object -First 1",
  "@{Desktop=[Environment]::GetFolderPath('DesktopDirectory');Programs=[Environment]::GetFolderPath('Programs');Registered=[bool]$item;Version=$item.DisplayVersion} | ConvertTo-Json -Compress"
].join('; ')], { encoding: 'utf8', windowsHide: true }));
const exists = file => access(file).then(() => true, () => false);

async function waitFor(probe, message, ms = 90000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const value = await probe();
    if (value) return value;
    await sleep(500);
  }
  throw new Error(message);
}

async function execute(file, args) {
  const child = spawn(file, args, { argv0: '"' + file + '"', stdio: 'ignore', windowsHide: true, windowsVerbatimArguments: true, env: runtimeEnvironment() });
  const timeout = setTimeout(() => child.kill(), 150000);
  try {
    const [code] = await once(child, 'exit');
    assert.equal(code, 0, path.basename(file) + ' exited with ' + code);
  } finally { clearTimeout(timeout); }
}

async function checkPortable(root) {
  const directory = path.join(root, 'portable');
  await mkdir(directory);
  const standalone = path.join(directory, path.basename(portable));
  await copyFile(portable, standalone);
  const reservation = net.createServer().listen(0, '127.0.0.1');
  await once(reservation, 'listening');
  const port = reservation.address().port;
  await new Promise(resolve => reservation.close(resolve));
  const runner = spawn(standalone, ['--remote-debugging-port=' + port], { windowsHide: true, stdio: 'ignore', env: runtimeEnvironment() });
  let connection;
  let page;
  try {
    const address = 'http://127.0.0.1:' + port;
    await waitFor(() => fetch(address + '/json/version', { signal: AbortSignal.timeout(1000) }).then(r => r.ok, () => false),
      'Portable executable did not start');
    connection = await chromium.connectOverCDP(address, { timeout: 20000 });
    const context = connection.contexts()[0];
    page = await waitFor(() => context.pages().find(tab => tab.url().startsWith('forma://app/')), 'No portable application window');
    await page.getByRole('heading', { name: 'Добро пожаловать в Forma Agent' }).waitFor();
    const state = await page.evaluate(() => window.forma.invoke('state'));
    assert.equal(state.value.portable, true);
    assert.equal(state.value.gitBundled, true);
    assert.equal(state.value.version, version);
    assert.equal(state.value.profile, path.join(directory, 'Forma Agent Data'));
    assert.equal(await exists(path.join(directory, 'Forma Agent Data', 'profile.json')), true);
    await page.close();
    await waitFor(() => runner.exitCode !== null, 'Portable wrapper did not exit', 30000);
  } finally {
    if (page && !page.isClosed()) await page.close().catch(() => {});
    await connection?.close().catch(() => {});
    if (runner.exitCode === null) runner.kill();
  }
  console.log('Portable executable verified with bundled runtime and data next to the EXE');
}

async function serveRelease() {
  const certificateScript = fileURLToPath(new URL('./test-certificate.ps1', import.meta.url));
  const material = JSON.parse(execFileSync('pwsh', ['-NoProfile', '-NonInteractive', '-File', certificateScript], { encoding: 'utf8', windowsHide: true }));
  const cert = new X509Certificate(Buffer.from(material.cert, 'base64'));
  const fingerprint = createHash('sha256').update(cert.publicKey.export({ type: 'spki', format: 'der' })).digest('base64');
  const server = https.createServer({ pfx: Buffer.from(material.pfx, 'base64'), passphrase: 'forma-local-test' }, async (request, response) => {
    const name = new URL(request.url, 'https://127.0.0.1').pathname.slice(1);
    if (!releaseFiles.has(name)) { response.writeHead(404).end(); return; }
    const file = path.join(output, name);
    const entry = await stat(file).catch(() => null);
    if (!entry) { response.writeHead(404).end(); return; }
    response.writeHead(200, { 'Content-Length': entry.size, 'Content-Type': 'application/octet-stream' });
    createReadStream(file).on('error', () => response.destroy()).pipe(response);
  }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  return {
    fingerprint, url: 'https://127.0.0.1:' + server.address().port,
    close: () => new Promise(resolve => { server.close(resolve); server.closeAllConnections(); })
  };
}

async function checkUpdates(executable, root, installedVersion) {
  const profile = path.join(root, 'upgrade-profile');
  const feed = await serveRelease();
  let instance;
  let application;
  try {
    instance = await _electron.launch({ executablePath: executable, timeout: 85000, env: runtimeEnvironment(),
      args: ['--forma-profile=' + profile, '--ignore-certificate-errors-spki-list=' + feed.fingerprint] });
    application = instance.process();
    const page = await instance.firstWindow({ timeout: 45000 });
    page.setDefaultTimeout(90000);
    await page.locator('#locale-en').click();
    await page.locator('#setup-later').click();
    await page.locator('#nav-settings').click();
    await page.locator('#settings-updates').click();
    await page.locator('#update-feed').fill(feed.url);
    await page.locator('main form button[type=submit]').click();
    await page.locator('#notices').filter({ hasText: 'Saved' }).waitFor();
    await page.locator('#update-action').click();
    if (!installedVersion || installedVersion === version) {
      await page.locator('#update-status').filter({ hasText: 'The installed version is up to date.' }).waitFor({ timeout: 30000 });
      console.log('Installed updater verified against the real release manifest over HTTPS');
      return;
    }
    await page.locator('#update-status').filter({ hasText: 'Version ' + version + ' is available.' }).waitFor({ timeout: 30000 });
    await page.locator('#update-action').click();
    await page.locator('#update-status').filter({ hasText: 'Version ' + version + ' is ready to install.' }).waitFor({ timeout: 90000 });
    console.log('HTTPS updater found and downloaded ' + version);
    const installer = path.join(process.env.LOCALAPPDATA, 'forma-agent-updater', 'pending', path.basename(setup));
    await page.locator('#update-action').click().catch(error => {
      if (!/closed/i.test(error.message)) throw error;
    });
    await waitFor(() => application.exitCode !== null, 'App did not quit for update', 40000);
    await promisify(execFile)('pwsh', ['-NoProfile', '-NonInteractive', '-File', fileURLToPath(new URL('./update-wizard.ps1', import.meta.url)), '-Installer', installer],
      { windowsHide: true, timeout: 135000 });
    await waitFor(() => windowsPaths().Version === version, 'Updated installer did not register the expected version', 80000);
    const stored = JSON.parse(await readFile(path.join(profile, 'profile.json'), 'utf8'));
    assert.equal(stored.prefs.language, 'en');
    console.log('Updated through the app from ' + installedVersion + ' to ' + version + ' using NSIS and the HTTPS feed');
  } finally {
    if (application?.exitCode === null) await instance?.close().catch(() => {});
    await feed.close();
  }
}

async function stopLaunchedCopy(executable) {
  const known = process.env.FORMA_TEST_INSTALL;
  if (!known || path.dirname(executable) !== known) throw new Error('Unexpected test install target');
  const script = "$target = Join-Path $env:FORMA_TEST_INSTALL 'Forma Agent.exe'; Get-Process -Name 'Forma Agent' -ErrorAction SilentlyContinue | Where-Object { $_.Path -eq $target } | ForEach-Object { if (-not $_.CloseMainWindow()) { return }; $_.WaitForExit(15000) | Out-Null }; exit 0";
  execFileSync(powershell, ['-NoProfile', '-NonInteractive', '-Command', script], { windowsHide: true, env: { ...runtimeEnvironment(), FORMA_TEST_INSTALL: known } });
}

if (process.platform !== 'win32') throw new Error('Installer test requires Windows');
if (process.argv.includes('--portable-only')) {
  await access(portable);
  const directory = await mkdtemp(path.join(tmpdir(), 'forma-portable-'));
  try { await checkPortable(directory); }
  finally { await rm(directory, { recursive: true, force: true, maxRetries: 7, retryDelay: 180 }); }
  process.exit(0);
}
for (const artifact of [setup, path.join(output, 'latest.yml')]) await access(artifact);
const hostPaths = windowsPaths();
if (hostPaths.Registered) throw new Error('Uninstall the existing Forma Agent first or run on another Windows account');
const root = await mkdtemp(path.join(tmpdir(), 'forma-installer-'));
const directory = path.join(root, 'installed', appName);
process.env.FORMA_TEST_INSTALL = directory;
const executable = path.join(directory, appName + '.exe');
const desktopLink = path.join(hostPaths.Desktop, appName + '.lnk');
const startLink = path.join(hostPaths.Programs, appName + '.lnk');
const previous = process.env.FORMA_PREVIOUS_INSTALLER;
const uninstall = async () => {
  if (!await exists(directory)) return;
  await stopLaunchedCopy(executable);
  const entry = (await readdir(directory)).find(name => /^uninstall.+\.exe$/i.test(name));
  if (!entry) return;
  await execute(path.join(directory, entry), ['/S', '/currentuser']);
  await waitFor(async () => !await exists(executable) && !windowsPaths().Registered, 'Uninstaller did not remove the test installation', 60000);
};
try {
  assert.equal(await exists(desktopLink) || await exists(startLink), false, 'Existing shortcuts would be overwritten');
  await execute(previous ? path.resolve(previous) : setup, ['/S', '/currentuser', '/D=' + directory]);
  await waitFor(() => exists(executable), 'No installed executable found');
  assert.equal(await exists(desktopLink), true, 'Desktop shortcut missing');
  assert.equal(await exists(startLink), true, 'Start menu shortcut missing');
  const registered = windowsPaths();
  assert.equal(registered.Registered, true);
  if (!previous) assert.equal(registered.Version, version);
  console.log('Installed for the current user in a fresh directory. Desktop and Start menu shortcuts verified');
  await checkUpdates(executable, root, registered.Version);
  await stopLaunchedCopy(executable);
  await desktop(executable);
  await uninstall();
  await waitFor(async () => !(await exists(executable) || await exists(desktopLink) || await exists(startLink)), 'Uninstall left application artifacts');
  assert.equal(windowsPaths().Registered, false);
  console.log('Uninstall removed the installed EXE, both shortcuts and the registration');
  await waitFor(() => exists(path.join(output, 'SHA256SUMS.txt')), 'Portable artifacts were not ready', 480000);
  await checkPortable(root);
} finally {
  if (await exists(executable)) await uninstall().catch(error => console.error('Test uninstall failed:', error.message));
  delete process.env.FORMA_TEST_INSTALL;
  if (!windowsPaths().Registered) await rm(root, { recursive: true, force: true, maxRetries: 7, retryDelay: 180 });
}
