import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { readFile, readdir, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';

const { version } = JSON.parse(await readFile('package.json', 'utf8'));
const output = process.argv[2] || 'release';
const manifestOnly = process.argv.includes('--manifest-only');
const installer = 'Forma-Agent-Setup-' + version + '-x64.exe';
const files = (await readdir(output)).filter(name => name.includes('-' + version + '-x64.exe') && !name.includes('__'));
if (!files.includes(installer) || !manifestOnly && !files.includes('Forma-Agent-Portable-' + version + '-x64.exe')) {
  throw new Error('Both Windows executables are required');
}

async function hash(file, algorithm, encoding) {
  const digest = createHash(algorithm);
  for await (const chunk of createReadStream(path.join(output, file))) digest.update(chunk);
  return digest.digest(encoding);
}

const sha = await hash(installer, 'sha512', 'base64');
const { size } = await stat(path.join(output, installer));
const latest = [
  'version: ' + version, 'files:', '  - url: ' + installer, '    sha512: ' + sha,
  '    size: ' + size, 'path: ' + installer, 'sha512: ' + sha,
  'releaseDate: ' + JSON.stringify(new Date().toISOString()), ''
];
await writeFile(path.join(output, 'latest.yml'), latest.join('\n'));
if (!manifestOnly) {
  const checksums = await Promise.all([...files.sort(), 'latest.yml'].map(async file => (await hash(file, 'sha256', 'hex')) + '  ' + file));
  await writeFile(path.join(output, 'SHA256SUMS.txt'), checksums.join('\n') + '\n');
}
