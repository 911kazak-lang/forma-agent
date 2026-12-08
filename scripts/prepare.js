import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { copyFile, mkdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { deflateSync } from 'node:zlib';

const gitArchive = 'MinGit-2.56.1.2-64-bit.zip';
const gitHash = 'e9a9cad9be796c049d2bf709aadb728d85615011675b8e0c67548bda66f30d28';

function pngChunk(type, data) {
  const content = Buffer.concat([Buffer.from(type), data]);
  let crc = 0xffffffff;
  for (const byte of content) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
  }
  const result = Buffer.alloc(content.length + 8);
  result.writeUInt32BE(data.length);
  content.copy(result, 4);
  result.writeUInt32BE((~crc) >>> 0, result.length - 4);
  return result;
}

function makeIcon() {
  const size = 256;
  const header = Buffer.alloc(13);
  header.writeUInt32BE(size, 0);
  header.writeUInt32BE(size, 4);
  header[8] = 8;
  header[9] = 6;
  const stride = size * 4 + 1;
  const pixels = Buffer.alloc(stride * size);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const corner = Math.hypot(Math.max(0, 48 - x, x - 207), Math.max(0, 48 - y, y - 207));
      const mark = (x >= 62 && x < 181 && y >= 65 && y < 91)
        || (x >= 62 && x < 88 && y >= 90 && y < 192)
        || (x >= 87 && x < 155 && y >= 116 && y < 141)
        || (x >= 173 && x < 193 && y >= 172 && y < 192);
      const offset = y * stride + 1 + x * 4;
      const colour = mark ? [20, 27, 22] : [178, 235, 160];
      pixels.set([...colour, Math.max(0, Math.min(255, Math.round(255 * (48.5 - corner))))], offset);
    }
  }
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    pngChunk('IHDR', header), pngChunk('IDAT', deflateSync(pixels)), pngChunk('IEND', Buffer.alloc(0))
  ]);
}

await mkdir('.build/assets', { recursive: true });
await mkdir('src/renderer/assets', { recursive: true });
await writeFile('.build/assets/icon.png', makeIcon());
await copyFile('.build/assets/icon.png', 'src/renderer/assets/icon.png');
for (const subset of ['latin', 'cyrillic']) {
  const name = 'inter-' + subset + '-wght-normal.woff2';
  await copyFile('node_modules/@fontsource-variable/inter/files/' + name, 'src/renderer/assets/' + name);
}
await copyFile('node_modules/@fontsource-variable/inter/LICENSE', 'src/renderer/assets/Inter-LICENSE');

const feed = process.env.FORMA_UPDATE_URL;
if (feed && new URL(feed).protocol !== 'https:') throw new Error('FORMA_UPDATE_URL must use HTTPS');
const manifest = 'updaterCacheDirName: forma-agent-updater\n' + (feed ? 'provider: generic\nurl: ' + JSON.stringify(feed) + '\n' : '');
await writeFile('.build/app-update.yml', manifest);

if (process.platform === 'win32' && !(await stat('.build/git/cmd/git.exe').catch(() => null))) {
  const archive = '.build/' + gitArchive;
  if (!(await stat(archive).catch(() => null))) {
    const response = await fetch('https://github.com/git-for-windows/git/releases/download/v2.56.1.windows.2/' + gitArchive, {
      signal: AbortSignal.timeout(120000)
    });
    if (!response.ok) throw new Error('MinGit download HTTP ' + response.status);
    await writeFile(archive, Buffer.from(await response.arrayBuffer()));
  }
  const bytes = await readFile(archive);
  if (createHash('sha256').update(bytes).digest('hex') !== gitHash) {
    throw new Error('MinGit SHA-256 mismatch. Remove the archive and retry.');
  }
  const temporary = '.build/git-extract-' + process.pid;
  await mkdir(temporary, { recursive: true });
  try {
    execFileSync('tar.exe', ['-xf', archive, '-C', temporary], { stdio: 'inherit' });
    if (!(await stat(temporary + '/cmd/git.exe')).isFile()) throw new Error('Incomplete MinGit extraction');
    await rename(temporary, '.build/git');
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
}
