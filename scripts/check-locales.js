import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';

const files = await readdir('src', { recursive: true });
const readLocale = async language => JSON.parse(await readFile('locales/' + language + '.json', 'utf8'));
const [en, ru] = await Promise.all([readLocale('en'), readLocale('ru')]);
const keys = Object.keys(en).sort();
assert.deepEqual(keys, Object.keys(ru).sort(), 'Locale keys differ');
const variables = value => [...value.matchAll(/\{([A-Za-z0-9_]+)\}/g)].map(match => match[1]).sort();
for (const key of keys) {
  assert.ok(en[key]?.trim() && ru[key]?.trim(), 'Empty translation ' + key);
  assert.deepEqual(variables(en[key]), variables(ru[key]), 'Variable mismatch ' + key);
}

const required = new Set([
  ...['agent', 'files', 'terminal', 'git', 'mcp', 'browser', 'settings'].map(key => 'nav.' + key),
  ...['ru', 'en', 'auto'].map(key => 'lang.' + key),
  ...['profileRestored', 'profileRecoveredEmpty'].map(key => 'settings.' + key),
  ...['status', 'diff', 'staged', 'log', 'branches', 'init', 'stage', 'fetch', 'pull', 'push'].map(key => 'git.' + key),
  ...['idle', 'unavailable', 'checking', 'current', 'available', 'downloading', 'ready', 'error'].map(key => 'update.' + key),
  ...['queued', 'running', 'waiting', 'paused', 'blocked', 'done', 'stopped'].map(key => 'work.' + key)
]);
for (const file of files.filter(file => /\.(?:js|cjs)$/.test(file) && !file.includes('assets'))) {
  const body = await readFile('src/' + file, 'utf8');
  for (const match of body.matchAll(/\b(?:t|button|field|heading|option|detailsLine)\([^;\n]{0,140}?'((?:[a-z]+\.)+[A-Za-z_][A-Za-z0-9_]*)'/g)) {
    required.add(match[1]);
  }
  for (const match of body.matchAll(/\b(?:AppError\(|(?:code|error): )'([a-zA-Z]+)'/g)) {
    if (!['user', 'assistant', 'status', 'tool'].includes(match[1])) required.add('error.' + match[1]);
  }
}

for (const key of required) assert.ok(Object.hasOwn(en, key), 'Missing translation ' + key);
console.log('Locale coverage verified for ' + keys.length + ' Russian and English keys');
