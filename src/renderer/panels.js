import { button, count, date, detailsLine, errorText, field, h, heading, input, invoke, languages, modal, money, option, outputBlock, t, toast, ui, valueOf, work } from './ui.js';

function view(name, defaults = {}) {
  return ui.view[name] ??= { ...defaults };
}

const workspaceEmpty = () => h('div', { class: 'card empty-card' }, h('p', {}, t('files.noWorkspace')),
  button('files.choose', event => work(event, ui.chooseWorkspace), { class: 'primary' }));
const saveButton = (key = 'common.save', attrs = {}) => h('button', { type: 'submit', class: 'primary', ...attrs }, t(key));
const select = (id, current, values, onchange) => h('select', { id, value: current, onchange }, values.map(([value, key]) => option(value, key)));
const numberInput = (id, value, max, step = 'any', min = '0') => input({ id, type: 'number', min, max, step, value: value ?? '' });
const success = () => toast('common.saved');

export function apiForm(setup = false) {
  const uiState = view('api', { draft: {}, key: '', clear: false, advanced: false, result: null });
  const id = ui.data.prefs.activeProvider;
  const saved = ui.data.prefs.providers[id];
  const data = { ...saved, ...uiState.draft };
  const configured = saved.url === data.url && ui.data.credentials[id];
  const result = uiState.result;
  const keys = ['url', 'model', 'wire', 'cliPath', 'envKey', 'input', 'cached', 'output'];
  const update = (draft = {}) => Object.assign(uiState, { draft, result: null, key: '', clear: false });
  function remember(form) {
    const settings = { ...data };
    for (const key of keys) {
      const current = form.querySelector('#provider-' + key);
      if (current) settings[key] = current.value;
    }
    uiState.draft = settings;
    uiState.key = valueOf(form, 'provider-token');
    uiState.clear = Boolean(form.querySelector('#provider-clear')?.checked);
    return { settings, credential: uiState.key, clear: uiState.clear };
  }
  const form = h('form', {
    class: 'settings-form', novalidate: true,
    oninput: event => {
      if (event.target.id === 'provider-available') return;
      if (event.target.id === 'provider-url' && saved.envKey && event.target.value.trim().replace(/\/+$/, '') !== saved.url) {
        const environment = form.querySelector('#provider-envKey');
        if (environment.value === saved.envKey) environment.value = '';
      }
      remember(form);
      if (uiState.result) {
        uiState.result = null;
        form.querySelector('#provider-result')?.remove();
        form.querySelector('#provider-model-picker')?.remove();
        form.querySelector('#provider-models')?.replaceChildren();
      }
    },
    onsubmit: event => work(event, async () => {
      const ready = await invoke('providerSave', remember(form));
      update();
      if (setup && ready) return ui.finishSetup();
      await ui.refresh();
      if (setup) throw { code: 'keyMissing' };
      success();
    })
  }, field('settings.key', input({ id: 'provider-token', type: 'password', autocomplete: 'new-password', value: uiState.key, maxlength: '6000' }),
    configured ? t('settings.keyReady') : ''),
  h('details', {
    class: 'api-options', id: 'api-options', open: uiState.advanced,
    ontoggle: ({ currentTarget }) => { if (currentTarget.isConnected) uiState.advanced = currentTarget.open; }
  }, h('summary', {}, t('settings.connectionConfig')), h('div', { class: 'api-option-fields' },
    h('div', { class: 'form-grid' },
      field('settings.url', input({ id: 'provider-url', type: 'url', value: data.url, placeholder: 'https://api.example.com/v1' })),
      field('settings.model', input({ id: 'provider-model', value: data.model, maxlength: '160', list: 'provider-models', spellcheck: 'false' })),
      h('datalist', { id: 'provider-models' }, result?.models.map(value => h('option', { value }))),
      field('settings.wire', select('provider-wire', data.wire, [['responses', 'settings.responses'], ['chat', 'settings.chat']])),
      field('settings.envKey', input({ id: 'provider-envKey', value: data.envKey, placeholder: 'API_KEY', maxlength: '128', spellcheck: 'false' }))),
    result?.models.length > 0 && h('div', { id: 'provider-model-picker' }, field('settings.modelList', h('select', {
      id: 'provider-available', value: result.models.includes(data.model) ? data.model : '',
      onchange: event => {
        if (!event.currentTarget.value) return;
        uiState.draft.model = event.currentTarget.value;
        ui.render();
      }
    }, h('option', { value: '' }, '—'), result.models.map(model => h('option', { value: model }, model))))),
    data.connection === 'codex' && h('div', { class: 'api-client-path' },
      field('settings.codexPath', input({ id: 'provider-cliPath', value: data.cliPath, placeholder: t('settings.codexAuto'), spellcheck: 'false' })),
      button('settings.pickCodex', event => work(event, async () => {
        const filename = await invoke('codexChoose');
        if (!filename) return;
        remember(form);
        uiState.draft.cliPath = filename;
        uiState.result = null;
        ui.render();
      }), { id: 'provider-codex-select' })),
    !saved.envKey && configured && h('label', { class: 'inline-check' },
      input({ id: 'provider-clear', type: 'checkbox', checked: uiState.clear }), t('settings.keyRemove')),
    !setup && h('fieldset', { class: 'rates' }, h('legend', {}, t('settings.rates')),
      h('div', { class: 'form-grid three' },
        field('settings.rateInput', numberInput('provider-input', data.input, 100000)),
        field('settings.rateCached', numberInput('provider-cached', data.cached, 100000)),
        field('settings.rateOutput', numberInput('provider-output', data.output, 100000)))),
    h('div', { class: 'actions' }, button('settings.importConfig', event => work(event, async () => {
      const config = await invoke('providerImport', {});
      if (!config) return;
      update(config.settings);
      uiState.advanced = true;
      ui.render();
      toast('settings.configLoaded');
    }), { id: 'provider-import', class: 'compact' })))),
  h('div', { class: 'actions' },
    saveButton(setup ? 'setup.finish' : 'common.save', { id: setup ? 'setup-finish' : 'provider-save' }),
    button('settings.test', event => work(event, async () => {
      const values = remember(form);
      const checked = await invoke('providerModels', values);
      if (uiState.draft !== values.settings) return;
      uiState.result = checked;
      ui.render();
      toast('settings.connectionOK');
    }), { id: 'provider-test' }, '↗')),
  result && h('p', { class: 'small accent', id: 'provider-result', role: 'status' }, t('settings.connectionOK')));
  return form;
}

function preferences() {
  const prefs = ui.data.prefs;
  return h('div', { class: 'card split-card' },
    h('div', { class: 'setting-row' }, h('strong', {}, t('settings.language')), languages('-settings')),
    h('form', { class: 'settings-form', onsubmit: event => work(event, async () => {
      const form = event.currentTarget;
      await invoke('usageSave', { budget: prefs.budget, context: valueOf(form, 'pref-context'), output: valueOf(form, 'pref-output') });
      await ui.refresh();
      success();
    }) }, h('div', { class: 'form-grid' },
      field('context.window', numberInput('pref-context', prefs.context, 120000, '1', '1024')),
      field('usage.outputLimit', numberInput('pref-output', prefs.output, 32768, '1', '16'))),
    h('div', { class: 'actions' }, saveButton('common.save', { id: 'preferences-save' }))));
}

function usagePanel() {
  const prefs = ui.data.prefs;
  const totals = ui.usageTotals();
  return h('div', { class: 'stack' },
    h('div', { class: 'cards-grid' },
      [['usage.known', ui.data.ledger.length && totals.missing === ui.data.ledger.length ? '—' : money(totals.known)],
        ['usage.input', count(totals.input)], ['usage.output', count(totals.output)], ['usage.missing', count(totals.missing)]]
        .map(([key, amount]) => h('div', { class: 'card stat' }, h('span', {}, t(key)), h('strong', {}, amount)))),
    h('div', { class: 'card' },
      h('form', { class: 'settings-form', onsubmit: event => work(event, async () => {
        await invoke('usageSave', { budget: valueOf(event.currentTarget, 'usage-budget'), context: prefs.context, output: prefs.output });
        await ui.refresh();
        success();
      }) }, h('p', { class: 'small' }, t('usage.about')), h('div', { class: 'actions inline-form' },
        field('usage.limit', numberInput('usage-budget', prefs.budget, 100000), t('common.optional')),
        saveButton('common.save', { id: 'usage-save' })))),
    h('div', { class: 'card table-card' }, ui.data.ledger.length ? h('table', {},
      h('thead', {}, h('tr', {}, ['usage.date', 'usage.model', 'usage.input', 'usage.cached', 'usage.output', 'usage.cost'].map(key => h('th', { scope: 'col' }, t(key))))),
      h('tbody', {}, [...ui.data.ledger].reverse().map(entry => h('tr', {},
        h('td', {}, date(entry.at)), h('td', {}, entry.model),
        h('td', {}, entry.usage ? count(entry.usage.input) : '—'), h('td', {}, entry.usage ? count(entry.usage.cached) : '—'),
        h('td', {}, entry.usage ? count(entry.usage.output) : '—'), h('td', {}, entry.cost == null ? '—' : money(entry.cost))))))
      : h('p', { class: 'small' }, t('usage.empty'))));
}

function updatePanel() {
  const current = ui.data.update;
  const id = { available: 'download', ready: 'install' }[current.phase] || 'check';
  const action = { download: 'settings.downloadUpdate', install: 'settings.installUpdate', check: 'settings.checkUpdates' }[id];
  return h('div', { class: 'card stack' },
    h('form', { class: 'inline-form', onsubmit: event => work(event, async () => {
      await invoke('updateSave', { url: valueOf(event.currentTarget, 'update-feed') });
      await ui.refresh();
      success();
    }) }, field('settings.feed', input({ id: 'update-feed', type: 'url', value: ui.data.prefs.updateUrl, placeholder: ui.data.defaultUpdateUrl || 'https://' })),
    h('div', { class: 'actions' }, saveButton())),
    h('p', { id: 'update-status', role: 'status' }, t('update.' + current.phase, current)),
    button(action, event => work(event, async () => {
      await invoke('updater', { action: id });
      await ui.refresh();
    }), { class: 'primary', id: 'update-action', disabled: ['unavailable', 'checking', 'downloading'].includes(current.phase) }));
}

function diagnosticPanel() {
  const current = ui.view.diagnostics;
  const yes = value => t(value == null ? 'common.unknown' : value ? 'common.ok' : 'common.no');
  return h('div', { class: 'stack' },
    h('div', { class: 'card stack' },
      h('div', { class: 'actions' },
        button('settings.runDiagnostics', event => work(event, async () => { ui.view.diagnostics = await invoke('diagnostics'); ui.render(); }), { id: 'diagnostic-run', class: 'primary' }),
        button('settings.export', event => work(event, async () => { if (await invoke('exportDiagnostics')) success(); })),
        button('settings.openProfile', event => work(event, () => invoke('openProfile')))),
      h('dl', {}, detailsLine('settings.version', ui.data.version), detailsLine('settings.secure', yes(ui.data.vaultAvailable)),
        detailsLine('settings.bundledGit', yes(ui.data.gitBundled)),
        current && [detailsLine('settings.os', current.windowsBuild), detailsLine('settings.workspaceStatus', yes(current.workspaceAvailable)),
          detailsLine('settings.repoStatus', yes(current.gitRepository))]),
      ui.data.recovery && h('p', { class: 'small' }, t('settings.' + ui.data.recovery)),
      ui.data.vaultProblem && h('p', { class: 'inline-error' }, errorText({ code: ui.data.vaultProblem })),
      current?.events.length > 0 && h('ul', { class: 'diagnostic-events' },
        current.events.slice(-8).reverse().map(event => h('li', {}, h('time', {}, date(new Date(event.at))), ' · ', errorText(event))))),
    h('div', { class: 'card' },
      button('settings.reset', () => modal({
        title: 'settings.reset', content: h('p', {}, t('settings.confirmReset')), confirm: 'settings.reset', danger: true,
        submit: async () => { await invoke('resetPreferences'); ui.view = {}; await ui.refresh(); success(); }
      }), { class: 'danger' })));
}

export function settingsPanel() {
  const tab = ui.view.settingsTab || 'provider';
  const sections = [
    ['provider', 'settings.api', () => h('div', { class: 'card' }, apiForm())],
    ['preferences', 'settings.preferences', preferences], ['usage', 'usage.title', usagePanel],
    ['updates', 'settings.updates', updatePanel], ['diagnostics', 'settings.diagnostics', diagnosticPanel],
    ['help', 'settings.help', () => h('div', { class: 'card' }, h('p', {}, t('settings.helpText')))]
  ];
  return h('div', { class: 'page' }, heading('settings.title'),
    h('nav', { class: 'subtabs', 'aria-label': t('settings.title') }, sections.map(([key, label]) =>
      button(label, () => { ui.view.settingsTab = key; ui.render(); }, { id: 'settings-' + key, 'aria-current': tab === key ? 'page' : null }))),
    sections.find(([key]) => key === tab)[2]());
}

async function fileRefresh(folder) {
  const state = view('files', { folder: '' });
  if (!ui.data.prefs.workspace) return;
  const next = folder ?? state.folder ?? '';
  const entries = await invoke('fileList', { path: next });
  state.folder = next;
  state.entries = entries;
  ui.render();
}

function confirmDiscard(state, submit) {
  if (state.editor && state.draft !== state.editor.normalized) {
    modal({ title: 'files.unsaved', content: h('p', {}, t('files.discard')), confirm: 'common.ok', danger: true, submit });
  } else return submit();
}

async function fileOpen(state, entry) {
  const load = async () => {
    const editor = await invoke('fileRead', { path: entry.path });
    state.editor = editor;
    state.draft = editor.text.replace(/\r\n/g, '\n');
    editor.normalized = state.draft;
    ui.render();
  };
  if (entry.directory) return fileRefresh(entry.path);
  if (entry.path !== state.editor?.path) await confirmDiscard(state, load);
}

function fileDialog(state, action, source) {
  const titles = { file: 'files.new', folder: 'files.newFolder', rename: 'files.rename' };
  modal({
    title: titles[action],
    content: field('files.name', input({ id: 'file-dialog-name', required: true, value: source || (state.folder ? state.folder + '/' : '') })),
    submit: async form => {
      const filePath = valueOf(form, 'file-dialog-name');
      if (action === 'folder') await invoke('fileMkdir', { path: filePath });
      else if (action === 'file') await invoke('fileWrite', { path: filePath, text: '', revision: 'new' });
      else await invoke('fileMove', { from: source, to: filePath });
      if (action === 'file' || action === 'rename' && state.editor?.path === source) {
        state.editor = await invoke('fileRead', { path: filePath });
        state.draft = state.editor.normalized = state.editor.text.replace(/\r\n/g, '\n');
      }
      await fileRefresh();
      success();
    }
  });
}

function trashFile(state, file) {
  modal({
    title: 'files.trash', content: h('p', {}, t('files.confirmTrash', { name: file })), confirm: 'files.trash', danger: true,
    submit: async () => {
      await invoke('fileTrash', { path: file });
      if (state.editor?.path === file) state.editor = null;
      await fileRefresh();
    }
  });
}

async function fileSave(state) {
  if (!state.editor) return;
  const text = state.editor.text.includes('\r\n') ? state.draft.replace(/\r?\n/g, '\r\n') : state.draft;
  const result = await invoke('fileWrite', { path: state.editor.path, revision: state.editor.revision, text });
  state.editor = { ...result, text, normalized: state.draft };
  ui.render();
  success();
}

function editorPanel(state) {
  const editor = state.editor;
  if (!editor) return h('div', { class: 'editor empty-card' }, h('p', {}, t('files.noSelection')));
  const dirty = state.draft !== editor.normalized;
  return h('div', { class: 'editor' },
    h('div', { class: 'editor-bar' }, h('code', { title: editor.path, class: 'ellipsis' }, editor.path),
      h('div', { class: 'actions' },
        button('files.rename', () => confirmDiscard(state, () => fileDialog(state, 'rename', editor.path)), { class: 'compact' }),
        button('files.trash', () => trashFile(state, editor.path), { class: 'compact' }),
        button('common.save', event => work(event, () => fileSave(state)), { class: 'primary compact', id: 'file-save', disabled: !dirty }))),
    h('textarea', {
      id: 'file-editor', class: 'file-editor', 'aria-label': t('files.editor'), spellcheck: 'false',
      oninput: event => {
        state.draft = event.currentTarget.value;
        document.querySelector('#file-save').disabled = state.draft === editor.normalized;
      },
      onkeydown: event => {
        if (event.ctrlKey && event.key.toLowerCase() === 's') work(event, () => fileSave(state));
      }
    }, state.draft));
}

export function filesPanel() {
  const state = view('files', { folder: '' });
  const root = ui.data.prefs.workspace;
  const folder = state.folder || '';
  return h('div', { class: 'page files-page' }, heading('files.title', '', root &&
    [button('files.new', () => confirmDiscard(state, () => fileDialog(state, 'file')), { id: 'file-new' }, '+'),
      button('files.newFolder', () => fileDialog(state, 'folder'), { id: 'folder-new' }, '+'),
      button('common.refresh', event => work(event, () => fileRefresh()), {}, '↻')]),
  root ? h('div', { class: 'file-grid' },
    h('section', { class: 'file-tree' }, h('div', { class: 'file-directory' },
      folder && h('button', { type: 'button', class: 'compact', title: t('browser.back'),
        onclick: event => work(event, () => fileRefresh(folder.split('/').slice(0, -1).join('/'))) }, '↑'),
      h('code', { class: 'ellipsis', title: root + '\\' + folder }, folder || root.split(/[\\/]/).at(-1))),
    state.entries ? state.entries.length ? state.entries.map(entry =>
      h('button', { class: 'file-entry', 'aria-current': state.editor?.path === entry.path ? 'true' : null,
        title: entry.path, onclick: event => work(event, () => fileOpen(state, entry)) },
      h('span', { class: 'glyph', 'aria-hidden': 'true' }, entry.directory ? '▱' : '▤'), h('span', { class: 'ellipsis' }, entry.name)))
      : h('p', { class: 'small' }, t('files.none')) : h('p', { class: 'small' }, t('common.loading'))),
    editorPanel(state)) : workspaceEmpty());
}
filesPanel.refresh = fileRefresh;

function processResult(result) {
  if (!result) return null;
  return h('div', { class: 'process-result' },
    result.reason ? errorText({ code: result.reason }) : t('terminal.exit', { code: result.code ?? '—' }),
    result.truncated && ' · ' + t('terminal.truncated'));
}

export function terminalPanel() {
  const state = view('terminal', { command: '', output: '' });
  const running = ui.data.terminalRunning;
  return h('div', { class: 'page' }, heading('terminal.title', 'terminal.info'),
    ui.data.prefs.workspace ? h('div', { class: 'card stack' },
      h('form', { class: 'settings-form', onsubmit: event => work(event, async () => {
        if (ui.data.terminalRunning) return;
        ui.data.terminalRunning = true;
        state.output = '';
        state.result = null;
        ui.render();
        try { state.result = await invoke('terminalRun', { command: state.command }); }
        finally { ui.data.terminalRunning = false; ui.render(); }
      }) },
      field('terminal.input', h('textarea', {
        id: 'terminal-command', placeholder: t('terminal.placeholder'), rows: '3', class: 'mono', required: true, spellcheck: 'false',
        oninput: event => { state.command = event.currentTarget.value; }
      }, state.command)),
      h('div', { class: 'actions' }, running
        ? button('chat.stop', event => work(event, () => invoke('terminalStop')), { id: 'terminal-stop', class: 'primary' }, '■')
        : saveButton('terminal.run', { id: 'terminal-run' }),
      button('common.clear', () => { state.output = ''; state.result = null; ui.render(); }, { disabled: running }))),
      outputBlock(state.output, 'terminal.output', { id: 'terminal-output' }), processResult(state.result)) : workspaceEmpty());
}
terminalPanel.append = event => {
  const state = view('terminal', { command: '', output: '' });
  state.output += event.text;
  const output = document.querySelector('#terminal-output');
  if (output) { output.append(event.text); output.scrollTop = output.scrollHeight; }
};

const gitReadWrite = ['status', 'diff', 'staged', 'log', 'branches', 'init', 'stage', 'fetch', 'pull', 'push'];
async function gitOperation(operation, args = {}) {
  const state = view('git');
  state.result = await invoke('git', { operation, ...args });
  ui.render();
}

function gitCommit() {
  modal({
    title: 'git.commit', confirm: 'git.commit',
    content: [field('git.message', input({ id: 'git-message', required: true, maxlength: '1000' })),
      h('div', { class: 'form-grid' }, field('git.author', input({ id: 'git-author', maxlength: '120' }), t('common.optional')),
        field('git.email', input({ id: 'git-email', type: 'email', maxlength: '160' }), t('common.optional')))],
    submit: form => gitOperation('commit', { message: valueOf(form, 'git-message'), name: valueOf(form, 'git-author'), email: valueOf(form, 'git-email') })
  });
}

function gitBranch(create) {
  modal({
    title: create ? 'git.create' : 'git.switch',
    content: field('git.branch', input({ id: 'git-branch', required: true, maxlength: '180' })),
    submit: form => gitOperation('switch', { branch: valueOf(form, 'git-branch'), create })
  });
}

export function gitPanel() {
  const state = view('git');
  return h('div', { class: 'page' }, heading('git.title', 'git.info'),
    ui.data.prefs.workspace ? h('div', { class: 'card stack' }, h('div', { class: 'actions git-actions' },
      gitReadWrite.map(operation => button('git.' + operation, event => work(event, () => gitOperation(operation)), { id: 'git-' + operation })),
      button('git.commit', gitCommit, { id: 'git-commit', class: 'primary' }),
      button('git.switch', () => gitBranch(false)), button('git.create', () => gitBranch(true))),
    outputBlock(state.result && [state.result.stdout, state.result.stderr].filter(Boolean).join('\n'), 'git.output', { id: 'git-output' }),
    processResult(state.result)) : workspaceEmpty());
}

function mcpDialog(server) {
  const data = server || { name: '', transport: 'http', url: '', args: [], command: '' };
  const rows = h('div', { class: 'stack' });
  const transport = select('mcp-transport', data.transport,
    [['http', 'mcp.http'], ['sse', 'mcp.sse'], ['stdio', 'mcp.stdio']], () => buildRows());
  const buildRows = () => rows.replaceChildren(...(transport.value === 'stdio'
    ? [field('mcp.command', input({ id: 'mcp-command', value: data.command || '', required: true })),
      field('mcp.args', input({ id: 'mcp-process-args', value: JSON.stringify(data.args || []), required: true }))]
    : [field('mcp.url', input({ id: 'mcp-url', value: data.url || '', type: 'url', required: true })),
      field('mcp.token', input({ id: 'mcp-token', type: 'password', autocomplete: 'new-password' }),
        t(ui.data.credentials[data.id] ? 'settings.keyKeep' : 'common.optional')),
      ...(ui.data.credentials[data.id] ? [h('label', { class: 'inline-check' }, input({ id: 'mcp-clear', type: 'checkbox' }), t('settings.keyRemove'))] : [])]));
  buildRows();
  modal({
    title: server ? 'mcp.edit' : 'mcp.add',
    content: [field('mcp.name', input({ id: 'mcp-name', value: data.name, required: true, maxlength: '80' })), field('mcp.transport', transport), rows],
    submit: async form => {
      let args = [];
      try { if (transport.value === 'stdio') args = JSON.parse(valueOf(form, 'mcp-process-args')); }
      catch { throw { code: 'mcpConfig' }; }
      const id = await invoke('mcpSave', {
        id: server?.id, name: valueOf(form, 'mcp-name'), transport: transport.value, url: valueOf(form, 'mcp-url'),
        command: valueOf(form, 'mcp-command'), args, credential: valueOf(form, 'mcp-token'), clear: Boolean(form.querySelector('#mcp-clear')?.checked)
      });
      ui.view.mcp = { id, arguments: '{}' };
      await ui.refresh();
      success();
    }
  });
}

export function mcpPanel() {
  const state = view('mcp', { arguments: '{}' });
  const servers = ui.data.prefs.mcp;
  const server = servers.find(item => item.id === state.id) || servers[0];
  const selected = state.tools?.find(tool => tool.name === state.tool);
  return h('div', { class: 'page' }, heading('mcp.title', 'mcp.info', button('mcp.add', () => mcpDialog(), { id: 'mcp-add', class: 'primary' }, '+')),
    !server ? h('div', { class: 'card empty-card' }, h('p', {}, t('mcp.empty'))) :
      h('div', { class: 'card stack' },
        field('mcp.name', h('select', {
          id: 'mcp-select', value: server.id, onchange: event => { ui.view.mcp = { id: event.currentTarget.value, arguments: '{}' }; ui.render(); }
        }, servers.map(item => h('option', { value: item.id }, item.name)))),
        h('div', { class: 'actions' },
          button('mcp.connect', event => work(event, async () => {
            state.tools = await invoke('mcpList', { id: server.id });
            state.tool = state.tools[0]?.name;
            state.result = undefined;
            ui.render();
          }), { id: 'mcp-connect', class: 'primary' }),
          button('mcp.edit', () => mcpDialog(server)),
          button('common.delete', () => modal({
            title: 'common.delete', content: h('p', {}, t('mcp.confirmDelete')), confirm: 'common.delete', danger: true,
            submit: async () => { await invoke('mcpDelete', { id: server.id }); ui.view.mcp = { arguments: '{}' }; await ui.refresh(); }
          }))),
        state.tools && !state.tools.length && h('p', { class: 'small' }, t('mcp.noTools')),
        selected && h('form', { class: 'settings-form', onsubmit: event => work(event, async () => {
          let args;
          try { args = JSON.parse(state.arguments); } catch { throw { code: 'mcpArguments' }; }
          state.result = await invoke('mcpCall', { id: server.id, name: selected.name, args });
          ui.render();
        }) }, field('mcp.tool', h('select', {
          id: 'mcp-tool', value: selected.name,
          onchange: event => { state.tool = event.currentTarget.value; state.arguments = '{}'; state.result = undefined; ui.render(); }
        }, state.tools.map(tool => h('option', { value: tool.name }, tool.name)))),
        selected.description && h('p', { class: 'small' }, selected.description),
        h('details', {}, h('summary', {}, t('mcp.schema')), outputBlock(JSON.stringify(selected.schema, null, 2), 'mcp.schema')),
        field('mcp.arguments', h('textarea', {
          id: 'mcp-call-args', class: 'mono', rows: '4', spellcheck: 'false',
          oninput: event => { state.arguments = event.currentTarget.value; }
        }, state.arguments)), h('div', { class: 'actions' }, saveButton('mcp.call', { id: 'mcp-call' }))),
        state.result && outputBlock(JSON.stringify(state.result, null, 2), 'mcp.output', { id: 'mcp-output' })));
}

export function browserPanel() {
  const state = view('browser', { url: '', selector: '', value: '' });
  const op = async operation => {
    state.result = operation === 'navigate'
      ? await invoke('browserNavigate', { url: state.url })
      : await invoke('browserControl', { operation, selector: state.selector, value: state.value });
    if (state.result.url) state.url = state.result.url;
    ui.render();
  };
  return h('div', { class: 'page' }, heading('browser.title', 'browser.info'),
    h('div', { class: 'card stack' },
      h('form', { class: 'inline-form', onsubmit: event => work(event, () => op('navigate')) },
        field('browser.url', input({ id: 'browser-url', type: 'url', value: state.url, placeholder: 'https://', required: true,
          oninput: event => { state.url = event.currentTarget.value; } })),
        h('div', { class: 'actions' }, saveButton('browser.open', { id: 'browser-open' }))),
      h('div', { class: 'actions' },
        ['focus', 'back', 'reload'].map(item => button('browser.' + item, event => work(event, () => op(item)), { id: 'browser-' + item })),
        button('browser.capture', event => work(event, async () => { if (await invoke('browserCapture')) success(); }), { id: 'browser-capture' })),
      h('div', { class: 'form-grid' },
        field('browser.selector', input({ id: 'browser-selector', value: state.selector, placeholder: '#id', spellcheck: 'false',
          oninput: event => { state.selector = event.currentTarget.value; } })),
        field('browser.value', input({ id: 'browser-value', value: state.value, oninput: event => { state.value = event.currentTarget.value; } }))),
      h('div', { class: 'actions' }, ['read', 'click', 'fill'].map(item =>
        button('browser.' + item, event => work(event, () => op(item)), { id: 'browser-' + item }))),
      state.result && outputBlock([state.result.title, state.result.url, state.result.text].filter(Boolean).join('\n\n'), 'browser.output', { id: 'browser-output' })));
}
