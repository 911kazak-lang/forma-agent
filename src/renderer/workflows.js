import { button, errorText, field, h, input, invoke, modal, t, toast, ui, valueOf, work } from './ui.js';

export const queuedOrRunning = job => ['queued', 'running'].includes(job?.phase);
export const taskBusy = task => ui.data.activeRuns.includes(task.id) || ui.sending.has(task.id) ||
  queuedOrRunning(task.goal) || queuedOrRunning(task.worker);
export const childrenOf = task => ui.data.tasks.filter(child => child.worker?.parent === task.id);

export async function openTask(id) {
  await invoke('taskSelect', { id });
  ui.page = 'agent';
  await ui.refresh();
}

const compact = { class: 'compact' };

const textarea = (id, maximum) => h('textarea', { id, rows: '5', maxlength: maximum, required: true });

const refreshAfter = async (method, input) => {
  await invoke(method, input);
  await ui.refresh();
};

function goalForm(task) {
  modal({
    title: 'work.newGoal', confirm: 'work.runGoal',
    content: [
      field('work.objective', textarea('goal-objective', 6000)),
      field('work.maxSteps', input({ id: 'goal-limit', type: 'number', value: 4, min: 1, max: 12, required: true }))
    ],
    submit: form => refreshAfter('goalStart', {
      id: task.id, objective: valueOf(form, 'goal-objective'), limit: Number(valueOf(form, 'goal-limit'))
    })
  });
}

function guidanceForm(task) {
  modal({
    title: 'work.guidance', confirm: 'chat.send',
    content: field('work.guidanceText', textarea('goal-guidance', 3000)),
    submit: async form => {
      await refreshAfter('goalGuide', { id: task.id, text: valueOf(form, 'goal-guidance') });
      toast('work.guidanceSaved');
    }
  });
}

function workerForm(parent) {
  modal({
    title: 'work.newWorker', confirm: 'work.runWorker',
    content: [
      field('work.workerName', input({ id: 'worker-name', maxlength: '72', required: true })),
      field('work.assignment', textarea('worker-assignment', 6000))
    ],
    submit: form => refreshAfter('workerStart', {
      parent: parent.id, name: valueOf(form, 'worker-name'), assignment: valueOf(form, 'worker-assignment')
    })
  });
}

function controls(task, kind) {
  const job = task[kind];
  const command = (key, action) => button(key, event => work(event, () => refreshAfter('workControl', {
    id: task.id, kind, action
  })), { ...compact, id: kind + '-' + action });
  if (queuedOrRunning(job)) return [command('work.pause', 'pause'), command('chat.stop', 'stop')];
  if (job.phase === 'done') return [];
  return [command('work.resume', 'resume')];
}

function phase(job, waiting = false) {
  return h('span', { class: 'work-phase', 'data-phase': job.phase }, t('work.' + (waiting ? 'waiting' : job.phase)));
}

function problem(job) {
  return job?.error && h('p', { class: 'small work-note' }, errorText(job.error));
}

function goalPanel(task, children) {
  const job = task.goal;
  return h('section', { class: 'rail-block work-panel', id: 'goal-panel' },
    h('div', { class: 'work-head' }, h('h2', {}, t('work.goal')),
      job && phase(job, job.phase === 'queued' && children.some(child => queuedOrRunning(child.worker)))),
    job && h('p', { class: 'work-objective' }, job.objective),
    job && h('p', { class: 'small' }, t('work.progress', job)),
    problem(job),
    h('div', { class: 'actions' },
      (!job || ['done', 'stopped'].includes(job.phase)) &&
        button('work.newGoal', () => goalForm(task), { id: 'goal-start', class: 'compact', disabled: taskBusy(task) }),
      job && controls(task, 'goal'),
      job && !['done', 'stopped'].includes(job.phase) &&
        button('work.guidance', () => guidanceForm(task), { class: 'compact', id: 'goal-guide' })));
}

function workersPanel(task, children) {
  return h('section', { class: 'rail-block work-panel', id: 'workers-panel' },
    h('div', { class: 'work-head' }, h('h2', {}, t('work.workers')),
      button('work.newWorker', () => workerForm(task), { class: 'compact', id: 'worker-start' }, '+')),
    children.length > 0 && h('div', { class: 'worker-list' }, children.map(child =>
      h('button', {
        class: 'worker-link', type: 'button', 'data-worker-id': child.id, title: child.name,
        onclick: event => work(event, () => openTask(child.id))
      }, h('span', { class: 'ellipsis' }, child.name), phase(child.worker)))));
}

function workerPanel(task) {
  const job = task.worker;
  return h('section', { class: 'rail-block work-panel', id: 'worker-panel' },
    h('div', { class: 'work-head' }, h('h2', {}, t('work.worker')), phase(job)),
    h('p', { class: 'work-objective' }, job.assignment),
    problem(job),
    h('div', { class: 'actions' }, controls(task, 'worker')),
    button('work.parent', event => work(event, () => openTask(job.parent)), { ...compact, id: 'worker-parent' }, '↗'));
}

export function workflowPanels(task) {
  if (!task || task.continuedTo) return null;
  if (task.worker) return workerPanel(task);
  const children = childrenOf(task);
  return [goalPanel(task, children), workersPanel(task, children)];
}
