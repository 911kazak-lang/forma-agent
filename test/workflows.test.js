import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import test from 'node:test';
import { Agent, newTask } from '../src/main/agent.js';
import { Store } from '../src/main/core.js';
import { decodeGoal, Workflows } from '../src/main/workflows.js';
import { fixture, fixtureToken } from './fixtures.js';

async function until(probe) {
  const deadline = Date.now() + 7000;
  do {
    const value = probe();
    if (value) return value;
    await delay(20);
  } while (Date.now() < deadline);
  assert.fail('Expected workflow state was not reached');
}

const contains = (items, fragment) => items.some(item => JSON.stringify(item.content).includes(fragment));
const goalRequest = items => contains(items.filter(item => item.role === 'system'), 'FORMA_GOAL');
const memo = (text, decision) => text + '\n[[FORMA_GOAL:' + decision + ']]';

function runtime(store, events = []) {
  let work;
  const emit = event => {
    events.push(event);
    if (event.type === 'end') work.kick();
  };
  const agent = new Agent({ store, vault: { read: () => fixtureToken }, emit });
  work = new Workflows({ store, agent, emit });
  agent.workflows = work;
  return { agent, work, events };
}

async function workspace(t, respond) {
  const directory = await mkdtemp(path.join(tmpdir(), 'forma-workflows-'));
  const server = await fixture({ respond });
  const store = new Store(directory);
  await store.initialize();
  const parent = newTask(directory);
  await store.change(next => {
    next.prefs.language = 'en';
    next.prefs.activeProvider = 'custom';
    Object.assign(next.prefs.providers.custom, { url: server.base + '/v1', model: 'forma-test' });
    next.tasks.push(parent);
    next.activeTask = parent.id;
  });
  const result = runtime(store);
  t.after(async () => {
    await result.work.close();
    await server.close();
    await rm(directory, { recursive: true, force: true });
  });
  return { ...result, store, server, id: parent.id };
}

test('goal status is accepted only from a final marker accompanied by a report', () => {
  assert.deepEqual(decodeGoal(memo('Checked all requirements.', 'DONE')), { text: 'Checked all requirements.', decision: 'done' });
  assert.equal(decodeGoal('[[FORMA_GOAL:DONE]]').decision, null);
  assert.equal(decodeGoal('[[FORMA_GOAL:DONE]]\nQuoted from an earlier reply.').decision, null);
});

test('a goal runs successive API steps and includes clarification added during the first request', async t => {
  let release;
  const firstRun = new Promise(resolve => { release = resolve; });
  let count = 0;
  const env = await workspace(t, async ({ items }) => {
    if (!goalRequest(items)) return;
    count += 1;
    if (count === 1) {
      await firstRun;
      return memo('Initial progress.', 'CONTINUE');
    }
    return memo('Verified with clarification.', 'DONE');
  });
  try {
    await env.work.setGoal({ id: env.id, objective: 'Check the available evidence.', limit: 4 });
    await until(() => count === 1);
    await env.work.guide({ id: env.id, text: 'Inspect the green record.' });
  } finally { release(); }
  await until(() => env.agent.task(env.id).goal.phase === 'done');
  const task = env.agent.task(env.id);
  assert.equal(task.goal.steps, 2);
  assert.equal(task.goal.remaining, 2);
  assert.ok(contains(env.server.requests.at(-1).body.messages, 'Inspect the green record.'));
  assert.ok(task.messages.some(message => message.content === 'Verified with clarification.'));
  assert.ok(task.messages.every(message => !message.content.includes('[[FORMA_GOAL:')));
});

test('two workers are in flight together and handoff keeps their history, reports and workspace', async t => {
  let release;
  const barrier = new Promise(resolve => { release = resolve; });
  const inFlight = new Set();
  const env = await workspace(t, async ({ items }) => {
    for (const name of ['Apple task', 'Cherry task']) {
      if (!contains(items.filter(item => item.role === 'system'), name)) continue;
      inFlight.add(name);
      await barrier;
      return name + ' verified';
    }
  });
  let workers;
  try {
    workers = await Promise.all([
      env.work.createWorker({ parent: env.id, name: 'Apple', assignment: 'Apple task' }),
      env.work.createWorker({ parent: env.id, name: 'Cherry', assignment: 'Cherry task' })
    ]);
    await until(() => inFlight.size === 2);
    assert.equal(env.agent.runs.size, 2);
    await assert.rejects(env.work.handoff(env.id), { code: 'agentBusy' });
  } finally { release(); }
  await until(() => workers.every(task => env.agent.task(task.id).worker.phase === 'done') && env.work.active.size === 0);
  const old = structuredClone(env.agent.task(env.id));
  assert.deepEqual(old.messages.map(message => message.role), ['worker', 'worker']);
  const next = await env.work.handoff(env.id);
  assert.equal(env.store.data.activeTask, next);
  assert.equal(env.agent.task(next).workspace, old.workspace);
  assert.equal(env.agent.task(next).continuedFrom, env.id);
  assert.equal(env.agent.task(env.id).continuedTo, next);
  assert.deepEqual(env.agent.task(env.id).messages, old.messages);
  await env.agent.send({ task: next, text: 'Use the reports.' });
  const outbound = env.server.requests.at(-1).body.messages;
  for (const worker of workers) assert.equal(env.agent.task(worker.id).worker.parent, next);
  assert.ok(contains(outbound, 'Apple task verified'));
  assert.ok(contains(outbound, 'Cherry task verified'));
});

test('the step cap pauses a goal and explicit resume can complete it', async t => {
  let count = 0;
  const env = await workspace(t, ({ items }) => goalRequest(items) && memo('Step report.', ++count === 1 ? 'CONTINUE' : 'DONE') || undefined);
  await env.work.setGoal({ id: env.id, objective: 'Take a limited number of steps.', limit: 1 });
  const paused = await until(() => env.agent.task(env.id).goal.phase === 'paused' && env.agent.task(env.id).goal);
  assert.equal(paused.error.code, 'goalStepLimit');
  assert.equal(paused.remaining, 0);
  assert.equal(env.server.requests.length, 1);
  await env.work.control({ id: env.id, kind: 'goal', action: 'resume' });
  await until(() => env.agent.task(env.id).goal.phase === 'done');
  assert.equal(env.agent.task(env.id).goal.steps, 2);
});

test('a reloaded profile pauses unfinished work without sending API requests', async t => {
  const env = await workspace(t, ({ items }) => goalRequest(items) ? memo('Recovered progress verified.', 'DONE') : undefined);
  await env.store.change(next => {
    next.tasks[0].goal = { objective: 'Recover existing work.', phase: 'running', steps: 1, remaining: 1, limit: 2 };
  });
  const reloaded = new Store(env.store.directory);
  await reloaded.initialize();
  const next = runtime(reloaded);
  try {
    await next.work.recover();
    assert.equal(next.agent.task(env.id).goal.phase, 'paused');
    assert.equal(next.agent.task(env.id).goal.error.code, 'workInterrupted');
    assert.equal(env.server.requests.length, 0);
    await next.work.control({ id: env.id, kind: 'goal', action: 'resume' });
    await until(() => next.agent.task(env.id).goal.phase === 'done');
    assert.equal(next.agent.task(env.id).goal.steps, 2);
  } finally { await next.work.close(); }
});

test('parallel requests cannot spend another request’s budget reservation', async t => {
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  const env = await workspace(t, async () => { await gate; return 'OK'; });
  const other = newTask('');
  await env.store.change(next => {
    next.tasks.push(other);
    next.prefs.budget = 1;
    Object.assign(next.prefs.providers.custom, { input: 1, output: 1 });
  });
  const first = env.agent.send({ task: env.id, text: 'Budget probe' });
  try {
    const reserved = await until(() => env.agent.runs.get(env.id)?.reserved);
    await env.store.change(next => { next.prefs.budget = reserved * 1.5; });
    const second = await env.agent.send({ task: other.id, text: 'Budget probe' });
    assert.equal(second.error.code, 'budgetExceeded');
    assert.equal(env.server.requests.length, 1);
  } finally { release(); await first; }
});

test('approvals from different workers are presented one at a time', async t => {
  const env = await workspace(t);
  const run = id => ({ id, controller: new AbortController() });
  const first = env.agent.ask(run('first'), 'write_file', { path: 'first.txt' });
  const second = env.agent.ask(run('second'), 'write_file', { path: 'second.txt' });
  const actions = () => env.events.filter(event => event.type === 'approval');
  assert.equal(actions().length, 1);
  env.agent.resolve(actions()[0].id, false);
  assert.equal(await first, false);
  assert.equal(actions()[1].task, 'second');
  env.agent.resolve(actions()[1].id, true);
  assert.equal(await second, true);
  assert.equal(env.agent.approvals.size, 0);
});

test('a model can delegate a worker only after approving the proposal', async t => {
  const env = await workspace(t, ({ items, body }) => {
    if (contains(items, 'Inspect the fixture independently.')) return 'Independent check complete.';
    if (body.tools?.some(tool => tool.function.name === 'delegate_task') && !items.some(item => item.role === 'tool')) {
      return { call: { name: 'delegate_task', args: { name: 'Inspector', assignment: 'Inspect the fixture independently.' } } };
    }
    return 'Worker queued.';
  });
  await env.store.change(next => { next.tasks[0].tools = true; });
  const response = env.agent.send({ task: env.id, text: 'Delegate a fixture check.' });
  const approval = await until(() => env.events.find(event => event.type === 'approval'));
  assert.equal(approval.name, 'delegate_task');
  assert.equal(env.work.workers(env.id).length, 0);
  env.agent.resolve(approval.id, true);
  await response;
  await until(() => env.work.workers(env.id)[0]?.worker.phase === 'done');
  assert.ok(env.agent.task(env.id).messages.some(message => message.role === 'worker' && message.content === 'Independent check complete.'));
});
