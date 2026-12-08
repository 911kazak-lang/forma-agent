import { activeTask, button, count, date, detailsLine, errorText, fail, field, h, input, invoke, languages, modal, money, option, t, toast, ui, valueOf, work } from './ui.js';
import { apiForm, browserPanel, filesPanel, gitPanel, mcpPanel, settingsPanel, terminalPanel } from './panels.js';
import { childrenOf, openTask, queuedOrRunning, taskBusy, workflowPanels } from './workflows.js';

const app = document.querySelector('#app');
const modalElement = document.querySelector('#modal');
const panels = { files: filesPanel, terminal: terminalPanel, git: gitPanel, mcp: mcpPanel, browser: browserPanel, settings: settingsPanel };
const tabs = [['agent', '✦'], ['files', '▤'], ['terminal', '›_'], ['git', '⑂'], ['mcp', '◇'], ['browser', '◎']];

function logo() {
  return h('div', { class: 'brand' }, h('img', { src: 'assets/icon.png', alt: '', width: '34', height: '34' }),
    h('div', {}, h('strong', {}, 'Forma Agent'), h('span', {}, t('nav.subtitle'))));
}

export function navigate(page) {
  ui.page = page;
  render();
  if (page === 'files' && ui.data.prefs.workspace && !ui.view.files?.entries) filesPanel.refresh().catch(fail);
}

function header() {
  return h('header', { class: 'header' }, logo(),
    h('nav', { class: 'tabs', 'aria-label': t('nav.workspace') }, tabs.map(([key, icon]) =>
      button('nav.' + key, () => navigate(key), {
        id: 'nav-' + key, class: 'tab', 'aria-current': ui.page === key ? 'page' : null
      }, icon))),
    h('div', { class: 'header-end' }, languages(), button('nav.settings', () => navigate('settings'), {
      id: 'nav-settings', class: 'settings-link', 'aria-current': ui.page === 'settings' ? 'page' : null
    }, '⚙')));
}

async function createTask() {
  await invoke('taskNew');
  ui.page = 'agent';
  await refresh();
  document.querySelector('#chat-input')?.focus();
}

async function chooseWorkspace() {
  const selected = await invoke('workspaceChoose');
  if (!selected) return;
  ui.view.files = {};
  await refresh();
  if (ui.page === 'files') await filesPanel.refresh();
}
ui.chooseWorkspace = chooseWorkspace;

function sidebar() {
  const workspace = ui.data.prefs.workspace;
  const current = activeTask();
  const base = workspace.split(/[\\/]/).filter(Boolean).at(-1) || '';
  return h('aside', { class: 'sidebar' },
    h('div', { class: 'side-top' },
      h('span', { class: 'section-label' }, t('nav.workspace')),
      h('button', {
        id: 'workspace-choice', class: 'workspace-button', title: workspace || t('files.choose'),
        onclick: event => work(event, chooseWorkspace)
      }, h('span', { 'aria-hidden': 'true', class: 'folder-symbol' }, '▱'),
      h('span', { class: 'ellipsis' }, base || t('files.choose')))),
    h('div', { class: 'tasks-heading' }, h('span', { class: 'section-label' }, t('nav.tasks')),
      button('chat.new', event => work(event, createTask), { id: 'task-new', class: 'new-task compact' }, '+')),
    h('div', { class: 'task-list' }, [...ui.data.tasks].sort((a, b) => b.updated - a.updated).map(task =>
      h('button', {
        class: 'task-item', title: task.name || t('chat.untitled'), 'aria-current': current?.id === task.id ? 'true' : null,
        onclick: event => work(event, () => openTask(task.id))
      }, h('span', { class: 'task-dot', 'aria-hidden': 'true' }, taskBusy(task) ? '◌' : task.worker ? '↳' : '·'),
      h('span', { class: 'ellipsis' }, task.name || t('chat.untitled'))))),
    h('footer', { class: 'side-footer' }, h('span', {}, 'Forma Agent'), h('span', {}, 'v' + ui.data.version)));
}

function taskMenu(task) {
  return h('div', { class: 'actions task-actions' },
    button('chat.rename', () => modal({
      title: 'chat.rename', content: field('chat.rename', input({ id: 'task-name', value: task.name, maxlength: '72', required: true })),
      submit: async form => {
        await invoke('taskRename', { id: task.id, name: valueOf(form, 'task-name') });
        await refresh();
      }
    }), { class: 'compact subtle' }),
    button('chat.delete', () => modal({
      title: 'chat.delete', content: h('p', {}, t('chat.confirmDelete')), confirm: 'common.delete', danger: true,
      submit: async () => {
        await invoke('taskDelete', { id: task.id });
        ui.drafts.delete(task.id);
        await refresh();
      }
    }), { class: 'compact subtle', disabled: taskBusy(task) || childrenOf(task).some(taskBusy) }));
}

function contentText(text) {
  const sections = String(text).split(/^\x60\x60\x60([^\n\r]*)\r?\n([\s\S]*?)^\x60\x60\x60[ \t]*$/m);
  return sections.flatMap((section, index) => {
    if (index % 3 === 0) return section ? [h('div', { class: 'prose' }, section.trim())] : [];
    if (index % 3 === 1) return [h('div', { class: 'code-box' },
      h('div', { class: 'code-bar' }, h('span', {}, section.trim()),
        button('common.copy', event => work(event, async () => {
          await navigator.clipboard.writeText(sections[index + 1]);
          toast('common.copied');
        }), { class: 'subtle compact' })),
      h('pre', {}, h('code', {}, sections[index + 1])))];
    return [];
  });
}

function message(item) {
  if (item.role === 'status') return h('div', { class: 'inline-error', role: 'alert' }, errorText(item.error));
  if (item.role === 'tool') return h('details', { class: 'tool-message' },
    h('summary', {}, t('tool.' + item.name), ' · ', item.error ? errorText(item.error) : t('common.done')),
    !item.error && h('pre', {}, item.content));
  const title = ({
    user: t('chat.you'), worker: t('work.result', { name: item.name }), checkpoint: t('work.checkpoint')
  })[item.role] || t('chat.agent');
  const source = item.role === 'checkpoint' ? activeTask()?.continuedFrom : item.role === 'worker' ? item.worker : null;
  return h('article', { class: 'message ' + item.role },
    h('div', { class: 'message-meta' }, h('strong', {}, title), h('time', {}, date(item.at)),
      source && ui.data.tasks.some(task => task.id === source) &&
        button(item.role === 'checkpoint' ? 'work.original' : 'work.openWorker',
          event => work(event, () => openTask(source)), { class: 'compact subtle' })),
    contentText(item.content));
}

function hero(task) {
  const choices = [['chat.ideaReview', 'chat.promptReview', '▤'], ['chat.ideaPlan', 'chat.promptPlan', '⇢'], ['chat.ideaDebug', 'chat.promptDebug', '⌁']];
  return h('div', { class: 'hero' },
    h('div', { class: 'hero-mark', 'aria-hidden': 'true' }, '✦'),
    h('h1', {}, t('chat.heading')), h('p', {}, t('chat.intro')),
    h('div', { class: 'start-actions' },
      choices.map(([label, prompt, icon], index) => button(label, async event => work(event, async () => {
        const composer = document.querySelector('#chat-input');
        if (composer) {
          composer.value = t(prompt);
          ui.drafts.set(task.id, composer.value);
          composer.focus();
        }
        if (index === 0 && task.workspace && !task.tools) {
          await invoke('taskOptions', { id: task.id, tools: true });
          await refresh();
          document.querySelector('#chat-input')?.focus();
        }
      }), {}, icon))));
}

function statusStrip() {
  const id = ui.data.prefs.activeProvider;
  const settings = ui.data.prefs.providers[id];
  const configured = settings.model && settings.url && (ui.data.credentials[id] || id === 'custom');
  return h('div', { class: 'chat-provider' },
    configured ? h('span', { class: 'provider-name' }, h('span', { class: 'online-dot', 'aria-hidden': 'true' }), t('settings.api'))
      : button('chat.configure', () => { ui.view.settingsTab = 'provider'; navigate('settings'); }, { id: 'chat-provider', class: 'subtle compact' }, '↗'),
    h('span', { class: 'keyboard-hint' }, t('chat.shortcut')));
}

async function send(task) {
  const text = ui.drafts.get(task.id) || '';
  const guiding = queuedOrRunning(task.goal);
  if (!text.trim() || ui.sending.has(task.id) || task.continuedTo) return;
  if (!guiding && (taskBusy(task) || !task.worker && ui.data.activeRuns.length >= ui.data.runLimit)) return;
  ui.drafts.delete(task.id);
  ui.sending.add(task.id);
  render();
  try {
    if (guiding) await invoke('goalGuide', { id: task.id, text });
    else await invoke('send', { task: task.id, text });
  }
  catch (error) {
    ui.drafts.set(task.id, text);
    fail(error);
  } finally {
    ui.sending.delete(task.id);
    await refresh();
  }
}

function composer(task) {
  if (task.continuedTo) return h('div', { class: 'composer moved-chat' },
    h('span', {}, t('work.moved')),
    button('work.openContinuation', event => work(event, () => openTask(task.continuedTo)), { class: 'compact primary' }, '↗'));
  const guiding = queuedOrRunning(task.goal);
  const stop = !guiding && !task.worker && (ui.data.activeRuns.includes(task.id) || ui.sending.has(task.id));
  const disabled = ui.sending.has(task.id) ||
    !guiding && (taskBusy(task) || !task.worker && ui.data.activeRuns.length >= ui.data.runLimit);
  const placeholder = guiding ? 'work.guidanceText' : 'chat.placeholder';
  const field = h('textarea', {
    id: 'chat-input', placeholder: t(placeholder), 'aria-label': t(placeholder), maxlength: guiding ? 3000 : task.worker ? 6000 : 80000, rows: '3',
    oninput: event => ui.drafts.set(task.id, event.currentTarget.value),
    onkeydown: event => {
      if (event.ctrlKey && event.key === 'Enter') work(event, () => send(task));
    }
  }, ui.drafts.get(task.id) || '');
  return h('form', { class: 'composer', onsubmit: event => work(event, () => send(task)) },
    field, h('div', { class: 'composer-bar' }, statusStrip(),
      stop ? button('chat.stop', event => work(event, () => invoke('agentStop', { id: task.id })), { id: 'agent-stop', class: 'primary' }, '■')
        : h('button', { type: 'submit', id: 'chat-send', class: 'primary send-button', disabled }, t(guiding ? 'work.guidance' : 'chat.send'), h('span', { 'aria-hidden': 'true' }, '↑'))));
}

function chat() {
  const task = activeTask();
  if (!task) return h('div', { class: 'empty-main' }, button('chat.new', event => work(event, createTask), { class: 'primary' }, '+'));
  const isRunning = ui.data.activeRuns.includes(task.id);
  return h('section', { class: 'chat' },
    h('div', { class: 'chat-top' }, h('h2', { class: 'ellipsis' }, task.name || t('chat.untitled')), taskMenu(task)),
    h('div', { id: 'chat-scroll', class: 'chat-scroll' },
      h('div', { class: 'chat-content' }, task.messages.length ? h('div', { class: 'messages' }, task.messages.map(message)) : hero(task),
        isRunning && h('article', { class: 'message assistant live' },
          h('div', { class: 'message-meta' }, h('strong', {}, t('chat.agent')), h('span', { class: 'live-indicator', 'aria-hidden': 'true' }, '●')),
          h('div', { id: 'live-stream', class: 'prose', 'aria-live': 'off' }, ui.streams.get(task.id) || t('chat.generating'))))),
    h('div', { class: 'composer-wrap' }, composer(task)));
}

export function usageTotals() {
  return ui.data.ledger.reduce((sum, item) => ({
    input: sum.input + (item.usage?.input || 0), output: sum.output + (item.usage?.output || 0),
    cached: sum.cached + (item.usage?.cached || 0), known: sum.known + (item.cost || 0),
    missing: sum.missing + Number(item.cost == null)
  }), { input: 0, output: 0, cached: 0, known: 0, missing: 0 });
}
ui.usageTotals = usageTotals;

function toolOptions(task) {
  return h('section', { class: 'rail-block' }, h('h2', {}, t('chat.status')),
    field('chat.responseLanguage', h('select', {
      id: 'task-language', value: task.language,
      onchange: event => work(event, async () => {
        await invoke('taskOptions', { id: task.id, language: event.currentTarget.value });
        await refresh();
      })
    }, option('auto', 'lang.auto'), option('ru', 'lang.ru'), option('en', 'lang.en'))),
    h('label', { class: 'toggle-row', title: t('chat.toolsHint') },
      h('span', {}, t('chat.tools')),
      input({
        id: 'task-tools', type: 'checkbox', checked: task.tools, disabled: Boolean(task.continuedTo),
        onchange: event => work(event, async () => {
          await invoke('taskOptions', { id: task.id, tools: event.currentTarget.checked });
          await refresh();
        })
      })),
    task.workspace && h('div', { class: 'task-path', title: task.workspace }, h('span', {}, t('chat.project')), h('code', {}, task.workspace)));
}

function rail() {
  const task = activeTask();
  const totals = usageTotals();
  const { budget, context } = ui.data.prefs;
  const status = ui.contexts.get(task?.id);
  return h('aside', { class: 'rail' },
    task && toolOptions(task),
    workflowPanels(task),
    h('section', { class: 'rail-block' }, h('h2', {}, t('context.title')),
      h('dl', {}, detailsLine('context.window', count(context)), detailsLine('context.last', status ? count(status.after) : '—')),
      status?.compressed && h('p', { class: 'small accent' }, t('context.compressed', status)),
      task && button('context.compress', event => work(event, async () => {
        const preview = await invoke('taskCompress', { id: task.id });
        modal({
          title: 'context.preview', content: [h('p', {}, t('context.compressed', preview)), h('p', {}, t('context.note')), h('pre', { class: 'approval-data' }, preview.summary)],
          confirm: 'common.done'
        });
      }), { id: 'context-compress', class: 'compact full', disabled: !task.messages.length || Boolean(task.continuedTo) }),
      task && !task.worker && !task.continuedTo && button('work.handoff', event => work(event, async () => {
        await invoke('taskHandoff', { id: task.id });
        await refresh();
        document.querySelector('#chat-input')?.focus();
      }), { id: 'context-handoff', class: 'compact full',
        disabled: !task.messages.length || taskBusy(task) || childrenOf(task).some(taskBusy) }, '↗')),
    h('section', { class: 'rail-block' }, h('h2', {}, t('usage.title')),
      h('div', { class: 'cost' }, ui.data.ledger.length && totals.missing === ui.data.ledger.length ? '—' : money(totals.known)),
      h('dl', {}, detailsLine('usage.limit', budget == null ? t('usage.unlimited') : money(budget)),
        detailsLine('usage.missing', count(totals.missing))),
      button('chat.report', () => { ui.view.settingsTab = 'usage'; navigate('settings'); }, { class: 'compact full' }, '↗')));
}

function setup() {
  return h('div', { class: 'setup' },
    h('header', { class: 'header' }, logo(), h('div', { class: 'header-end' }, languages())),
    h('main', { class: 'setup-main' },
      h('div', { class: 'setup-intro' }, h('h1', {}, t('setup.title')),
        h('p', { class: 'small' }, ui.data.systemLocale ? t('setup.detected', { locale: ui.data.systemLocale }) : t('setup.unknown'))),
      h('div', { class: 'card' }, apiForm(true)),
      h('div', { class: 'actions setup-footer' },
        button('setup.later', event => work(event, ui.finishSetup), { id: 'setup-later', class: 'subtle' }))));
}

function approvedAction(action) {
  const dialog = modalElement;
  const finish = allowed => invoke('approval', { id: action.id, allowed });
  const task = ui.data?.tasks.find(item => item.id === action.task);
  modal({
    title: 'chat.approval',
    content: [h('p', {}, t('tool.' + action.name)),
      task?.name && h('p', { class: 'small' }, t('work.approvalTask', { name: task.name })),
      action.workspace && h('div', { class: 'small' }, t('chat.approvalDirectory') + ' · ' + action.workspace),
      h('pre', { class: 'approval-data' }, JSON.stringify(action.args, null, 2)),
      button('chat.deny', event => work(event, () => finish(false)), { id: 'approval-decline' })],
    confirm: 'chat.allow', submit: () => finish(true), cancel: 'common.close',
    onCancel: () => finish(false).catch(() => {})
  });
  dialog.dataset.approval = action.id;
}

function render() {
  document.documentElement.lang = ui.language;
  const focused = document.activeElement;
  const focusedId = focused?.id;
  const selection = focused?.selectionStart;
  const end = focused?.selectionEnd;
  const oldScroll = document.querySelector('#chat-scroll');
  const scrolled = oldScroll && oldScroll.scrollHeight - oldScroll.clientHeight - oldScroll.scrollTop > 100;
  const railScroll = document.querySelector('.rail')?.scrollTop || 0;
  const mainScroll = document.querySelector('#main-panel')?.scrollTop || 0;
  const keepScroll = ui.view.renderedPage === ui.page;
  const keepTaskScroll = keepScroll && ui.view.renderedTask === ui.data.activeTask;
  app.replaceChildren(ui.data.prefs.onboarded
    ? h('div', { class: 'frame' }, header(),
      h('div', { class: 'layout ' + (ui.page === 'agent' ? 'has-rail' : '') }, sidebar(),
        h('main', { id: 'main-panel', class: ui.page === 'agent' ? 'main-chat' : 'main-panel' }, ui.page === 'agent' ? chat() : panels[ui.page]()),
        ui.page === 'agent' && rail()))
    : setup());
  ui.view.renderedPage = ui.page;
  ui.view.renderedTask = ui.data.activeTask;
  const newScroll = document.querySelector('#chat-scroll');
  if (newScroll) newScroll.scrollTop = keepTaskScroll && scrolled ? oldScroll.scrollTop : newScroll.scrollHeight;
  const railElement = document.querySelector('.rail');
  if (railElement && keepTaskScroll) railElement.scrollTop = railScroll;
  if (keepScroll && ui.page !== 'agent') {
    const main = document.querySelector('#main-panel');
    if (main) main.scrollTop = mainScroll;
  }
  if (focusedId && !modalElement.open) {
    const nextFocus = document.getElementById(focusedId);
    nextFocus?.focus({ preventScroll: true });
    if (nextFocus?.setSelectionRange && selection != null && nextFocus.type !== 'number') {
      try { nextFocus.setSelectionRange(selection, end); } catch { /* Input type does not accept selections. */ }
    }
  }
}
ui.render = render;

async function refresh() {
  ui.data = await invoke('state');
  ui.language = ui.data.prefs.language;
  render();
}
ui.refresh = refresh;

ui.setLocale = async language => {
  if (language === ui.language) return;
  await invoke('language', { value: language });
  await refresh();
};

ui.finishSetup = async () => { await invoke('onboard'); await refresh(); };
let refreshPending;
function requestRefresh() {
  if (refreshPending) return;
  refreshPending = setTimeout(() => {
    refreshPending = null;
    refresh().catch(fail);
  }, 55);
}

let frame;
window.forma.events(event => {
  if (event.type === 'delta') {
    ui.streams.set(event.task, (ui.streams.get(event.task) || '') + event.text);
    if (!frame) frame = requestAnimationFrame(() => {
      frame = null;
      const output = document.querySelector('#live-stream');
      const scroller = document.querySelector('#chat-scroll');
      if (output && activeTask()) {
        const close = scroller.scrollHeight - scroller.clientHeight - scroller.scrollTop < 100;
        output.textContent = ui.streams.get(activeTask().id) || t('chat.generating');
        if (close) scroller.scrollTop = scroller.scrollHeight;
      }
    });
  } else if (event.type === 'terminal') {
    terminalPanel.append(event);
  } else if (event.type === 'approval') {
    ui.approvals = event;
    if (!modalElement.open) approvedAction(event);
  } else if (event.type === 'approval-end') {
    if (ui.approvals?.id === event.id) ui.approvals = null;
    if (modalElement.dataset.approval === event.id) {
      delete modalElement.dataset.approval;
      if (modalElement.open) modalElement.close();
    }
  } else if (event.type === 'work-error') {
    fail(event.error);
    requestRefresh();
  } else if (event.type === 'context') {
    ui.contexts.set(event.task, event);
    requestRefresh();
  } else if (event.type === 'updater') {
    const label = document.querySelector('#update-status');
    if (label && event.value.phase === 'downloading') label.textContent = t('update.downloading', event.value);
    else if (ui.page === 'settings') requestRefresh();
  } else {
    if (event.type === 'round' || event.type === 'end') ui.streams.delete(event.task);
    requestRefresh();
  }
});

modalElement.addEventListener('close', () => {
  if (!modalElement.open && ui.approvals && modalElement.dataset.approval !== ui.approvals.id) approvedAction(ui.approvals);
});

invoke('init').then(result => {
  ui.dictionary = result.dictionary;
  ui.data = result;
  ui.language = result.prefs.language;
  render();
  if (result.recovery) toast('settings.' + result.recovery);
  if (result.vaultProblem) fail({ code: result.vaultProblem });
}).catch(fail);
