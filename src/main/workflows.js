import { randomUUID } from 'node:crypto';
import { AppError, parsePublicError } from './core.js';
import { summarize, truncateTokens } from './context.js';
import { newMessage, newTask } from './agent.js';

const activePhases = new Set(['queued', 'running']);
const isActive = job => activePhases.has(job?.phase);
const languageOf = (task, prefs) => task.language === 'auto' ? prefs.language : task.language;

const instructions = {
  ru: {
    goal: 'Ты выполняешь очередной шаг пользовательской цели. Сделай законченную часть работы и сообщи факты, что проверено и что ещё нужно. Учитывай последние уточнения и отчёты воркеров. Если воркер ещё трудится, не опрашивай его повторно в одном шаге. В конце укажи ровно одну отдельную строку: [[FORMA_GOAL:DONE]] когда цель проверена и выполнена, [[FORMA_GOAL:CONTINUE]] когда возможен следующий полезный шаг, [[FORMA_GOAL:BLOCKED]] когда требуется пользователь или внешние данные. Перед статусом напиши содержательный итог.',
    step: 'Выполни следующий шаг этой цели. Учитывай историю работы и последние уточнения.',
    worker: 'Ты работаешь над отдельным поручением. Сосредоточься на нём и закончи конкретным отчётом для основного чата. Укажи, что произошло и какие вопросы остались. Не выдавай незавершённое за проверенный результат.',
    workerStep: 'Выполни поручение и верни отчёт для основного чата.',
    objective: 'Цель пользователя',
    checkpoint: 'Контекст из предыдущего чата',
    workerReports: 'Последние отчёты воркеров'
  },
  en: {
    goal: 'Carry out the next step of the user’s goal. Complete a useful portion and report what happened, what was verified, and what remains. Consider recent user guidance and worker reports. If a worker is still running, do not repeatedly poll it in the same step. End with exactly one separate line: [[FORMA_GOAL:DONE]] when the goal is verified and achieved, [[FORMA_GOAL:CONTINUE]] when useful work can continue, or [[FORMA_GOAL:BLOCKED]] when user input or outside information is required. Include a substantive report before the status.',
    step: 'Carry out the next step of this goal. Consider its history and the latest guidance.',
    worker: 'Work on the assigned subtask and finish with a concrete report for the parent conversation. State what happened and what remains. Distinguish verified results from incomplete work.',
    workerStep: 'Complete the assignment and return a report for the parent conversation.',
    objective: 'User goal',
    checkpoint: 'Context from the previous conversation',
    workerReports: 'Recent worker reports'
  }
};

export function decodeGoal(text) {
  const result = String(text || '').trim();
  const end = result.match(/(?:^|\r?\n)\[\[FORMA_GOAL:(DONE|CONTINUE|BLOCKED)\]\]$/i);
  if (!end) return { text: result, decision: null };
  const report = result.slice(0, end.index).trimEnd();
  return { text: report, decision: report ? end[1].toLowerCase() : null };
}

function requestText(value, length = 6000) {
  if (typeof value !== 'string' || !value.trim() || value.length > length) throw new AppError('workText');
  return value.trim();
}

function connectionOf(prefs) {
  const id = prefs.activeProvider;
  const { url, model, wire, connection, cliPath, envKey } = prefs.providers[id];
  return JSON.stringify([id, url, model, wire, connection, cliPath, envKey]);
}

function queueJob(job, prefs) {
  Object.assign(job, { phase: 'queued', error: null, ticket: randomUUID(), connection: connectionOf(prefs), at: Date.now() });
}

export class Workflows {
  constructor({ agent, store, emit }) {
    Object.assign(this, { agent, store, emit });
    this.active = new Map();
  }

  workers(parent, state = this.store.data) {
    return state.tasks.filter(task => task.worker?.parent === parent);
  }

  busy(id, state = this.store.data) {
    const task = this.agent.task(id, state);
    return this.agent.runs.has(id) || this.active.has(id) || isActive(task.worker) || isActive(task.goal);
  }

  workerStatus(id) {
    return this.workers(id).map(task => ({
      id: task.id, name: task.name, phase: task.worker.phase,
      report: truncateTokens(task.worker.report || '', 350) || undefined, error: task.worker.error?.code
    }));
  }

  canEdit(task) {
    if (task.continuedTo) throw new AppError('workMoved');
    if (task.worker) throw new AppError('workChild');
  }

  async setGoal({ id, objective, limit }) {
    objective = requestText(objective);
    if (!Number.isInteger(limit) || limit < 1 || limit > 12) throw new AppError('goalLimit');
    await this.store.change(state => {
      const task = this.agent.task(id, state);
      this.canEdit(task);
      if (this.busy(id, state)) throw new AppError('agentBusy');
      task.goal = { objective, limit, remaining: limit, steps: 0 };
      queueJob(task.goal, state.prefs);
      task.name ||= objective.split(/\r?\n/)[0].slice(0, 72);
      task.messages.push(newMessage('user', objective));
      task.updated = Date.now();
    });
    this.changed(id);
  }

  async guide({ id, text }) {
    const note = requestText(text, 3000);
    await this.store.change(state => {
      const task = this.agent.task(id, state);
      this.canEdit(task);
      if (!task.goal || task.goal.phase === 'done') throw new AppError('workMissing');
      task.messages.push(newMessage('user', note));
      task.updated = Date.now();
    });
    this.changed(id);
  }

  async createWorker({ parent, name, assignment }) {
    name = requestText(name, 72);
    assignment = requestText(assignment);
    const worker = await this.store.change(state => {
      const task = this.agent.task(parent, state);
      this.canEdit(task);
      const siblings = this.workers(parent, state);
      if (siblings.length >= 8) throw new AppError('workerLimit');
      const child = newTask(task.workspace);
      Object.assign(child, { name, tools: task.tools, language: task.language });
      child.worker = { parent, assignment, revision: 1 };
      queueJob(child.worker, state.prefs);
      child.messages.push(newMessage('user', assignment));
      state.tasks.unshift(child);
      return { id: child.id, name, phase: 'queued' };
    });
    this.changed(parent);
    return worker;
  }

  async control({ id, kind, action, assignment }) {
    if (!['goal', 'worker'].includes(kind) || !['pause', 'resume', 'stop'].includes(action)) throw new AppError('workMissing');
    let cancel;
    await this.store.change(state => {
      const task = this.agent.task(id, state);
      if (task.continuedTo) throw new AppError('workMoved');
      const job = task[kind];
      if (!job) throw new AppError('workMissing');
      if (action === 'resume') {
        if (isActive(job) || this.agent.runs.has(id)) throw new AppError('agentBusy');
        if (kind === 'goal') {
          if (job.phase === 'done') throw new AppError('workMissing');
          if (!job.remaining) job.remaining = job.limit;
        } else if (assignment || job.phase === 'done') {
          job.assignment = requestText(assignment);
          job.revision = (job.revision || 1) + 1;
          task.messages.push(newMessage('user', job.assignment));
        }
        queueJob(job, state.prefs);
      } else {
        if (!isActive(job)) throw new AppError('workMissing');
        cancel = job.phase === 'running';
        Object.assign(job, { phase: action === 'stop' ? 'stopped' : 'paused', error: null, ticket: randomUUID() });
      }
      task.updated = Date.now();
    });
    if (cancel) this.agent.cancel(id);
    this.changed(id);
  }

  async handoff(id) {
    const result = await this.store.change(state => {
      const source = this.agent.task(id, state);
      this.canEdit(source);
      const workers = this.workers(id, state);
      if (this.busy(id, state) || workers.some(worker => this.busy(worker.id, state))) throw new AppError('agentBusy');
      const lang = languageOf(source, state.prefs);
      const words = instructions[lang];
      const excerpt = summarize(source.messages, lang, 820);
      if (!excerpt) throw new AppError('contextShort');
      const reports = workers.filter(child => child.worker.report).slice(0, 5)
        .map(child => child.name + '\n' + truncateTokens(child.worker.report, 115));
      const body = [
        words.checkpoint,
        source.goal && words.objective + '\n' + truncateTokens(source.goal.objective, 340),
        excerpt,
        reports.length && words.workerReports + '\n' + reports.join('\n\n')
      ].filter(Boolean).join('\n\n');
      const next = Object.assign(newTask(source.workspace), {
        name: source.name, tools: source.tools, language: source.language, continuedFrom: id
      });
      if (source.goal) next.goal = { ...source.goal };
      next.messages.push(newMessage('checkpoint', truncateTokens(body, 1450)));
      source.continuedTo = next.id;
      for (const child of workers) child.worker.parent = next.id;
      state.tasks.unshift(next);
      state.activeTask = next.id;
      return next.id;
    });
    this.changed(result);
    return result;
  }

  async recover() {
    if (!this.store.data.tasks.some(task => isActive(task.goal) || isActive(task.worker))) return;
    await this.store.change(state => {
      for (const task of state.tasks) {
        for (const job of [task.goal, task.worker].filter(isActive)) {
          Object.assign(job, { phase: 'paused', error: { code: 'workInterrupted' }, ticket: randomUUID() });
        }
      }
    });
  }

  changed(id) {
    this.emit({ type: 'update', task: id });
    this.kick();
  }

  kick() {
    if (this.closed || this.scheduled) return;
    this.scheduled = true;
    queueMicrotask(() => {
      this.scheduled = false;
      if (this.closed) return;
      const queue = this.store.data.tasks.filter(task => {
        const job = task.worker || task.goal;
        return !task.continuedTo && job?.phase === 'queued' && !this.active.has(task.id) &&
          !this.agent.runs.has(task.id) && (task.worker || !this.workers(task.id).some(child => isActive(child.worker)));
      }).sort((a, b) => Number(Boolean(b.worker)) - Number(Boolean(a.worker))
        || (a.worker || a.goal).at - (b.worker || b.goal).at);
      for (const task of queue) {
        if (this.agent.runs.size >= this.agent.limit || this.active.size >= this.agent.limit) break;
        const pending = this.run(task).catch(error => {
          this.emit({ type: 'work-error', task: task.id, error: parsePublicError(error) });
        }).finally(() => {
          this.active.delete(task.id);
          this.kick();
        });
        this.active.set(task.id, pending);
      }
    });
  }

  async run(task) {
    const kind = task.worker ? 'worker' : 'goal';
    const { ticket, connection, objective, assignment } = task[kind];
    const find = state => this.agent.task(task.id, state)[kind];
    const begin = () => this.store.change(state => {
      const job = find(state);
      if (job.ticket !== ticket || job.phase !== 'queued') throw new AppError('cancelled');
      if (connection !== connectionOf(state.prefs)) throw new AppError('workApiChanged');
      job.phase = 'running';
      if (kind === 'goal') {
        job.steps += 1;
        job.remaining -= 1;
      }
    }).then(() => this.emit({ type: 'update', task: task.id }));
    const language = languageOf(task, this.store.data.prefs);
    const words = instructions[language];
    let result;
    try {
      result = await this.agent.send({
        task: task.id, text: kind === 'goal' ? words.step : words.workerStep
      }, {
        start: begin, remember: false, decode: kind === 'goal' ? decodeGoal : undefined,
        instructions: kind === 'goal' ? words.goal + '\n' + words.objective + '\n' + truncateTokens(objective, 420)
          : words.worker + '\n' + truncateTokens(assignment, 420)
      });
    } catch (error) { result = { error: parsePublicError(error) }; }
    await this.store.change(state => {
      const job = find(state);
      if (job.ticket !== ticket || !isActive(job)) return;
      if (this.closed || result.error?.code === 'cancelled') {
        Object.assign(job, { phase: 'paused', error: { code: 'workInterrupted' } });
      } else if (result.error) {
        Object.assign(job, { phase: 'blocked', error: result.error });
      } else if (kind === 'worker') {
        Object.assign(job, { phase: 'done', report: result.text, error: null });
        const parent = this.agent.task(job.parent, state);
        parent.messages.push(newMessage('worker', truncateTokens(result.text, 1000), { worker: task.id, name: task.name }));
        parent.updated = Date.now();
      } else {
        this.advanceGoal(state, task.id, job, result.decision);
      }
      this.agent.task(task.id, state).updated = Date.now();
    });
    this.changed(task.id);
  }

  advanceGoal(state, id, job, decision) {
    if (decision === 'done' && !this.workers(id, state).some(worker => isActive(worker.worker))) {
      Object.assign(job, { phase: 'done', error: null });
    } else if (decision === 'done' || decision === 'continue') {
      Object.assign(job, job.remaining > 0 ? { phase: 'queued', error: null } : { phase: 'paused', error: { code: 'goalStepLimit' } });
      job.at = Date.now();
    } else {
      Object.assign(job, { phase: 'blocked', error: { code: decision === 'blocked' ? 'goalNeedsInput' : 'goalMissingDecision' } });
    }
  }

  async close() {
    this.closed = true;
    await this.agent.close();
    await Promise.allSettled([...this.active.values()]);
  }
}
