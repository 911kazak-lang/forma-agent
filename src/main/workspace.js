import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { lstat, mkdir, readdir, readFile, realpath, rename, stat } from 'node:fs/promises';
import path from 'node:path';
import { AppError, atomicWrite } from './core.js';

const fileLimit = 1024 * 1024;
const excluded = new Set(['.git', 'node_modules']);
const reserved = /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i;

export async function workspaceRoot(root) {
  if (!root || !path.isAbsolute(root)) throw new AppError('workspaceMissing');
  try {
    const absolute = await realpath(root);
    if (!(await stat(absolute)).isDirectory()) throw new Error();
    return absolute;
  } catch { throw new AppError('workspaceMissing'); }
}

export async function workspacePath(root, relative = '', { missing = false, directory = false } = {}) {
  root = await workspaceRoot(root);
  if (typeof relative !== 'string' || path.isAbsolute(relative) || relative.length > 2000) throw new AppError('invalidPath');
  const segments = relative ? relative.split(/[\\/]/) : [];
  if (segments.some(part => !part || /^[. ]+$/.test(part) || /[. ]$/.test(part) || /[<>:"|?*\x00-\x1F]/.test(part)
    || reserved.test(part) || part.toLowerCase() === '.git')) throw new AppError('invalidPath');
  let current = root;
  for (const [index, segment] of segments.entries()) {
    current = path.join(current, segment);
    try {
      const info = await lstat(current);
      if (info.isSymbolicLink() || (index < segments.length - 1 || directory) && !info.isDirectory()) {
        throw new AppError('invalidPath');
      }
    } catch (error) {
      if (missing && index === segments.length - 1 && error.code === 'ENOENT') return current;
      if (error instanceof AppError) throw error;
      throw new AppError('fileMissing');
    }
  }
  return current;
}

function revision(bytes) {
  return createHash('sha256').update(bytes).digest('hex');
}

export async function listEntries(root, relative = '') {
  const directory = await workspacePath(root, relative, { directory: true });
  const entries = await readdir(directory, { withFileTypes: true }).catch(() => { throw new AppError('fileAccess'); });
  return entries.filter(item => !excluded.has(item.name.toLowerCase()) && (item.isDirectory() || item.isFile()))
    .map(item => ({ name: item.name, directory: item.isDirectory(), path: (relative ? relative + '/' : '') + item.name }))
    .sort((a, b) => Number(b.directory) - Number(a.directory) || a.name.localeCompare(b.name)).slice(0, 1500);
}

export async function readText(root, relative) {
  const absolute = await workspacePath(root, relative);
  try {
    const info = await lstat(absolute);
    if (!info.isFile() || info.size > fileLimit) throw new AppError('fileTooLarge');
    const bytes = await readFile(absolute);
    if (bytes.length > fileLimit || bytes.includes(0)) throw new AppError('fileTooLarge');
    let text;
    try { text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes); }
    catch { throw new AppError('fileTooLarge'); }
    return { path: relative, text, revision: revision(bytes) };
  } catch (error) {
    if (error instanceof AppError) throw error;
    throw new AppError('fileAccess');
  }
}

let mutation = Promise.resolve();
function fileMutation(operation) {
  const pending = mutation.then(operation);
  mutation = pending.catch(() => {});
  return pending;
}

export function writeText(root, relative, text, expected) {
  return fileMutation(async () => {
    if (!relative || typeof text !== 'string' || Buffer.byteLength(text) > fileLimit) throw new AppError('fileTooLarge');
    const absolute = await workspacePath(root, relative, { missing: true });
    const exists = await lstat(absolute).catch(error => {
      if (error.code !== 'ENOENT') throw new AppError('fileAccess');
      return null;
    });
    if (expected === 'new' && exists || !exists && expected && expected !== 'new') throw new AppError('fileConflict');
    if (exists) {
      const current = await readText(root, relative);
      if (expected && expected !== current.revision) throw new AppError('fileConflict');
    }
    await atomicWrite(absolute, text).catch(() => { throw new AppError('fileAccess'); });
    return { path: relative, revision: revision(Buffer.from(text)) };
  });
}

export function makeDirectory(root, relative) {
  return fileMutation(async () => {
    if (!relative) throw new AppError('invalidPath');
    const absolute = await workspacePath(root, relative, { missing: true });
    await mkdir(absolute).catch(error => { throw new AppError(error.code === 'EEXIST' ? 'fileConflict' : 'fileAccess'); });
    return { path: relative };
  });
}

export function moveEntry(root, source, target) {
  return fileMutation(async () => {
    if (!source || !target || source === target) throw new AppError('invalidPath');
    const from = await workspacePath(root, source);
    const to = await workspacePath(root, target, { missing: true });
    if (await lstat(to).catch(error => { if (error.code !== 'ENOENT') throw error; })) throw new AppError('fileConflict');
    await rename(from, to).catch(() => { throw new AppError('fileAccess'); });
    return { path: target };
  });
}

export function trashEntry(root, relative, trash) {
  return fileMutation(async () => {
    if (!relative) throw new AppError('invalidPath');
    const absolute = await workspacePath(root, relative);
    await trash(absolute).catch(() => { throw new AppError('fileAccess'); });
    return { path: relative };
  });
}

export function childEnvironment(gitPath) {
  const output = Object.fromEntries(Object.entries(process.env).filter(([key]) =>
    !/(?:^|_)(?:API_?KEY|ACCESS_?TOKEN|AUTH_?TOKEN|SECRET|PASSWORD|CREDENTIALS?)(?:$|_)/i.test(key)
    && !/^(?:ELECTRON_RUN_AS_NODE|GH_TOKEN|GITHUB_TOKEN|NODE_OPTIONS)$/i.test(key)));
  if (gitPath) {
    const pathKey = Object.keys(output).find(key => key.toLowerCase() === 'path') || 'PATH';
    output[pathKey] = path.dirname(gitPath) + path.delimiter + (output[pathKey] || '');
  }
  return output;
}

function stopProcess(child) {
  if (child.exitCode != null || !child.pid) return;
  if (process.platform === 'win32') {
    const command = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'taskkill.exe');
    const killer = spawn(command, ['/pid', String(child.pid), '/t', '/f'], { stdio: 'ignore', windowsHide: true });
    killer.on('error', () => child.kill());
    killer.on('exit', () => { if (child.exitCode == null) child.kill(); });
  } else if (child.pid) {
    try { process.kill(-child.pid, 'SIGKILL'); } catch { child.kill(); }
  }
}

export function runProcess(executable, args, { cwd, env = childEnvironment(), signal, timeout = 120000, input, output = () => {} }) {
  if (signal?.aborted) return Promise.reject(new AppError('cancelled'));
  return new Promise((resolve, reject) => {
    const child = spawn(executable, args, {
      cwd, env, windowsHide: true, detached: process.platform !== 'win32', stdio: [input == null ? 'ignore' : 'pipe', 'pipe', 'pipe']
    });
    if (child.stdin) {
      child.stdin.on('error', () => {});
      child.stdin.end(input, 'utf8');
    }
    const log = { stdout: '', stderr: '' };
    let reason;
    let truncated = false;
    function finish(code) {
      reason = code;
      stopProcess(child);
    }
    const deadline = setTimeout(() => finish('timedOut'), timeout);
    const abort = () => finish('cancelled');
    signal?.addEventListener('abort', abort, { once: true });
    const cleanup = () => {
      clearTimeout(deadline);
      signal?.removeEventListener('abort', abort);
    };
    for (const channel of ['stdout', 'stderr']) {
      child[channel].setEncoding('utf8');
      child[channel].on('data', data => {
        const remaining = 300000 - log[channel].length;
        if (data.length > remaining) truncated = true;
        if (remaining <= 0) return;
        const text = data.slice(0, remaining);
        log[channel] += text;
        output({ channel, text });
      });
    }
    child.once('error', () => {
      cleanup();
      reject(new AppError('processFailed'));
    });
    child.once('close', code => {
      cleanup();
      resolve({ code, ...log, truncated, reason });
    });
  });
}

export async function runTerminal(root, command, options) {
  if (typeof command !== 'string' || !command.trim() || command.length > 12000) throw new AppError('commandMissing');
  const cwd = await workspaceRoot(root);
  const env = childEnvironment(options.git);
  if (process.platform === 'win32') {
    const executable = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
    const script = "[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)\n$ProgressPreference = 'SilentlyContinue'\n" + command + '\nif ($?) { exit 0 } elseif ($LASTEXITCODE) { exit $LASTEXITCODE } else { exit 1 }';
    return runProcess(executable, ['-NoLogo', '-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')], { cwd, env, ...options });
  }
  return runProcess('/bin/sh', ['-c', command], { cwd, env, ...options });
}

const gitCommands = {
  init: () => ['init', '--initial-branch=main'],
  status: () => ['status', '--short', '--branch'],
  diff: () => ['--no-pager', 'diff', '--no-ext-diff', '--no-textconv'],
  staged: () => ['--no-pager', 'diff', '--staged', '--no-ext-diff', '--no-textconv'],
  log: () => ['--no-pager', 'log', '-25', '--oneline', '--decorate', '--graph'],
  branches: () => ['branch', '--all', '--no-color'],
  stage: () => ['add', '--all'],
  fetch: () => ['fetch', '--all', '--prune'],
  pull: () => ['pull', '--ff-only'],
  push: () => ['push'],
  commit: request => {
    const message = String(request.message || '').trim();
    if (!message || message.length > 1000) throw new AppError('commitMissing');
    const name = String(request.name || '').trim();
    const email = String(request.email || '').trim();
    if (Boolean(name) !== Boolean(email) || /[\r\n]/.test(name + email)) throw new AppError('gitIdentity');
    return [...(name ? ['-c', 'user.name=' + name, '-c', 'user.email=' + email] : []), 'commit', '-m', message];
  },
  switch: request => {
    const branch = String(request.branch || '').trim();
    if (!branch || branch.startsWith('-') || branch.length > 180 || /\s/.test(branch)) throw new AppError('branchMissing');
    return ['switch', ...(request.create ? ['-c'] : []), branch];
  }
};

export async function runGit(root, request, options) {
  const build = Object.hasOwn(gitCommands, request.operation) && gitCommands[request.operation];
  if (!build) throw new AppError('gitOperation');
  const cwd = await workspaceRoot(root);
  const env = { ...childEnvironment(options.git), GIT_TERMINAL_PROMPT: '0', GIT_OPTIONAL_LOCKS: '0', GCM_INTERACTIVE: 'Never' };
  return runProcess(options.git || 'git', ['-c', 'color.ui=false', ...build(request)], { cwd, env, ...options });
}
