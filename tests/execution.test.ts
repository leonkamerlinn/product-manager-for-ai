// Who runs a task: the profile, the model and the effort the owner picks. Null means "the runner's default".
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDb } from '../server/db.ts';
import { createDomain, DomainError } from '../server/domain/tasks.ts';

function setup() {
  const db = openDb(':memory:');
  const d = createDomain(db, { uploadsDir: mkdtempSync(join(tmpdir(), 'pm-exec-')) });
  d.registerProject('demo');
  return { d, db };
}

function failure(fn: () => unknown): { code?: string; message?: string } {
  try {
    fn();
  } catch (e) {
    if (e instanceof DomainError) return { code: e.code, message: e.message };
    throw e;
  }
  return {};
}

const NOTHING = { agent_profile: null, model: null, effort_level: null };

test('execution: nothing is set by default; set, changed and cleared', () => {
  const { d, db } = setup();
  const t = d.createTask({ project: 'demo', kind: 'feature', title: 'Runs somewhere', body: '', released: true });
  const rows = () => (db.prepare('SELECT COUNT(*) AS n FROM task_execution_config').get() as { n: number }).n;

  assert.deepEqual(d.getTaskDetail(t.id).execution, NOTHING);
  assert.deepEqual(d.listTasks('demo')[0].execution, NOTHING);
  assert.equal(rows(), 0);

  const set = d.setExecution(t.id, { agent_profile: 'claude2', model: 'opus', effort_level: 'xhigh' });
  assert.deepEqual(set, { agent_profile: 'claude2', model: 'opus', effort_level: 'xhigh' });
  assert.deepEqual(d.getTaskDetail(t.id).execution, set);
  assert.deepEqual(d.listTasks('demo')[0].execution, set);

  // The call states all three: one left out is back to the runner's default.
  assert.deepEqual(d.setExecution(t.id, { agent_profile: 'manual' }), { agent_profile: 'manual', model: null, effort_level: null });
  assert.equal(rows(), 1);

  assert.deepEqual(d.setExecution(t.id, NOTHING), NOTHING);
  assert.equal(rows(), 0, 'nothing set: no row, like a normal priority');
  assert.deepEqual(d.getTaskDetail(t.id).execution, NOTHING);
});

test('execution: an unknown profile, model or effort is refused with its sentence', () => {
  const { d } = setup();
  const t = d.createTask({ project: 'demo', kind: 'issue', title: 'x', body: '' });
  assert.deepEqual(failure(() => d.setExecution(t.id, { agent_profile: 'codex' })), {
    code: 'invalid_input',
    message: 'Run by must be claude, claude2 or manual.',
  });
  assert.deepEqual(failure(() => d.setExecution(t.id, { model: 'gpt' })), {
    code: 'invalid_input',
    message: 'Model must be fable, opus, sonnet or haiku.',
  });
  assert.deepEqual(failure(() => d.setExecution(t.id, { effort_level: 'extreme' })), {
    code: 'invalid_input',
    message: 'Effort must be low, medium, high, xhigh or max.',
  });
  assert.equal(failure(() => d.setExecution(t.id, 'claude')).code, 'invalid_input', 'not an object');
  assert.equal(failure(() => d.setExecution(t.id, { agent_profile: 7 })).code, 'invalid_input');
  assert.deepEqual(d.getTaskDetail(t.id).execution, NOTHING, 'a refused call changes nothing');
  assert.equal(failure(() => d.setExecution(999, NOTHING)).code, 'not_found');
});

test('execution: allowed in every status, and it emits a change', () => {
  const { d } = setup();
  const t = d.createTask({ project: 'demo', kind: 'feature', title: 'Through the flow', body: '', released: true });
  let changes = 0;
  d.events.on('change', () => changes++);

  d.setExecution(t.id, { effort_level: 'low' });
  assert.equal(changes, 1);

  d.claimTask(t.id);
  d.submitPlan(t.id, { plan: 'p' });
  d.sendMessage(t.id, 'accept', d.previewMessage(t.id, 'accept').hash);
  d.startImplementation(t.id);
  d.submitForReview(t.id, 'ok');
  d.markDone(t.id);
  assert.deepEqual(d.setExecution(t.id, { model: 'haiku' }), { agent_profile: null, model: 'haiku', effort_level: null }, 'even when done');
});
