// End-to-end through the real route handlers and real SQL, using the test adapter.
// Needs: scripts/testdb.sh reset, then DPS_OPS_TEST_DATABASE=dps_f2a_qa. Skipped otherwise.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { execFileSync } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import session from '../pages/api/ops/session.js';
import chat from '../pages/api/ops/chat.js';
import action from '../pages/api/ops/action.js';
import confirm from '../pages/api/ops/confirm.js';
import { call } from './ops_helpers.mjs';
import { indiaToday } from '../lib/ops/service.mjs';

const database = process.env.DPS_OPS_TEST_DATABASE;
const sql = q => execFileSync('psql', ['-X','-q','-At','-v','ON_ERROR_STOP=1','-h','127.0.0.1','-p',process.env.DPS_TESTDB_PORT || '55471','-d',database,'-c',q]).toString().trim();
const MAINT = 'd0000000-0000-4000-8000-000000000001';
const ACAD = 'd0000000-0000-4000-8000-000000000002';
const password = randomBytes(18).toString('base64url');

async function signIn(name, cookie) {
  const r = await call(session, { body:{ action:'login', email:name+'@example.test', password }, cookie });
  assert.equal(r.code, 200, name+': '+JSON.stringify(r.data));
  assert.equal(r.data.authMode, 'test-adapter');
  return r.cookie;
}
const ask = (cookie, message, extra = {}) => call(chat, { cookie, body:{ message, clientRequestId:randomUUID(), ...extra } });
const act = (cookie, name, input, clientRequestId = randomUUID()) => call(action, { cookie, body:{ action:name, input, clientRequestId } });
const decide = (cookie, confirmationId, decision = 'approve') => call(confirm, { cookie, body:{ confirmationId, decision } });

test('operations vertical slice', { skip:!database && 'DPS_OPS_TEST_DATABASE not set' }, async t => {
  Object.assign(process.env, { DPS_OPS_TEST_ADAPTER:'1', DPS_OPS_TEST_PASSWORD:password });
  delete process.env.DPS_AI_URL;
  assert.match(database, /_(qa|test)$/);
  sql('truncate dps_ops.report_items, dps_ops.tasks, dps_ops.daily_reports, dps_ops.confirmations, dps_ops.sessions, dps_ops.events');
  const count = table => Number(sql('select count(*) from dps_ops.'+table));
  let staff, reportId, taskId;

  await t.test('sign-in: wrong password, non-member, then staff', async () => {
    const wrong = await call(session, { body:{ action:'login', email:'maintenance@example.test', password:'x'.repeat(password.length) } });
    assert.equal(wrong.code, 401);
    const outsider = await call(session, { body:{ action:'login', email:'nomember@example.test', password } });
    assert.equal(outsider.code, 403);
    staff = await signIn('maintenance');
    const me = await call(session, { method:'GET', cookie:staff });
    assert.deepEqual(me.data.user.departments.map(d => d.role), ['non_teaching']);
  });

  await t.test('natural language draft -> edit -> approve -> replay', async () => {
    const message = 'Aaj lab ka nal theek kar diya. Generator check kiya. Bulb order karna hai.';
    const body = { message, clientRequestId:randomUUID() };
    const first = await call(chat, { cookie:staff, body });
    assert.equal(first.data.status, 'draft_ready', JSON.stringify(first.data));
    assert.equal(first.data.inference.mode, 'deterministic');
    assert.deepEqual(first.data.confirmation.payload.pending, ['Bulb order karna hai']);
    const retry = await call(chat, { cookie:staff, body });
    assert.equal(retry.data.confirmation.confirmationId, first.data.confirmation.confirmationId);
    assert.equal(count('daily_reports'), 0);

    const { departmentId, ...payload } = first.data.confirmation.payload;
    const edited = await act(staff, 'draft_daily_report', { ...payload, departmentId, notes:'Reviewed' });
    assert.equal(edited.data.status, 'draft_ready', JSON.stringify(edited.data));
    assert.equal((await decide(staff, first.data.confirmation.confirmationId)).code, 409);

    const open = await call(confirm, { method:'GET', cookie:staff });
    assert.equal(open.data.pending.length, 1, 'reload recovery');

    const id = edited.data.confirmation.confirmationId;
    const saved = await decide(staff, id);
    assert.equal(saved.data.status, 'completed', JSON.stringify(saved.data));
    reportId = saved.data.result.reportId; taskId = saved.data.result.taskIds[0];
    const again = await decide(staff, id);
    assert.equal(again.data.result.reportId, reportId);
    assert.equal(again.data.result.replayed, true);
    assert.deepEqual([count('daily_reports'), count('report_items'), count('tasks')], [1,3,1]);
    const recent = await call(confirm, { method:'GET', cookie:staff });
    assert.equal(recent.data.recent[0].result.reportId, reportId);
  });

  await t.test('pending tasks and status update', async () => {
    const list = await ask(staff, "Show today's incomplete tasks.");
    assert.equal(list.data.status, 'completed');
    assert.deepEqual(list.data.result.tasks.map(x => x.id), [taskId]);
    const proposed = await act(staff, 'update_task_status', { taskId, status:'in_progress', expectedVersion:1 });
    assert.equal(proposed.data.status, 'awaiting_confirmation');
    assert.equal((await decide(staff, proposed.data.confirmation.confirmationId)).data.result.version, 2);
  });

  await t.test('forged fields, unsupported actions and cross-scope writes are refused', async () => {
    const base = { completed:['x'], pending:[] };
    for (const input of [{ ...base, actorId:randomUUID() }, { ...base, role:'principal' }, { ...base, confirmed:true }]) {
      assert.equal((await act(staff, 'draft_daily_report', input)).code, 422);
    }
    assert.equal((await act(staff, 'drop_table', {})).code, 400);
    assert.equal((await act(staff, 'submit_daily_report', { confirmationId:randomUUID() })).code, 400);
    assert.equal((await act(staff, 'draft_daily_report', { ...base, departmentId:ACAD })).code, 403);
    assert.equal((await ask(staff, "Prepare today's operations summary.")).code, 403);
    assert.equal(count('daily_reports'), 1);
  });

  await t.test('another department cannot read, approve or update', async () => {
    const teacher = await signIn('teacher');
    assert.equal((await act(teacher, 'get_daily_report', { reportId })).code, 404);
    assert.equal((await act(teacher, 'list_pending_tasks', {})).data.result.totalCount, 0);
    assert.equal((await act(teacher, 'update_task_status', { taskId, status:'completed', expectedVersion:2 })).code, 404);
    const mine = await act(staff, 'create_task', { title:'Staff only' });
    assert.equal((await decide(teacher, mine.data.confirmation.confirmationId)).code, 404);
  });

  await t.test('leadership totals and citations match stored rows', async () => {
    const principal = await signIn('principal');
    const missing = await ask(principal, "Which departments haven't submitted their reports?");
    assert.deepEqual(missing.data.result.departments.filter(d => !d.submitted).map(d => d.id).includes(ACAD), true);
    const summary = await ask(principal, "Prepare today's operations summary for the principal.");
    assert.equal(summary.data.status, 'completed', JSON.stringify(summary.data));
    const { counts } = summary.data.result;
    assert.equal(counts.reports, count('daily_reports'));
    assert.equal(counts.completedItems, Number(sql("select count(*) from dps_ops.report_items where state='completed'")));
    assert.equal(counts.openTasks, Number(sql("select count(*) from dps_ops.tasks where status<>'completed'")));
    assert.equal(counts.missingReports, 2);
    assert.deepEqual(summary.data.sources.map(s => s.id).sort(), [reportId, taskId].sort());
    assert.ok(summary.data.sources.every(s => s.at));
    assert.match(summary.data.assistantMessage, /1 report\(s\)/);
  });

  await t.test('active department files new drafts and tasks but never narrows a read (leadership overview stays school-wide)', async () => {
    const principal = await signIn('principal');
    const depts = Number(sql('select count(*) from dps_ops.departments where expects_daily_report'));
    const read = await ask(principal, 'Show operations summary', { departmentId:MAINT });
    assert.equal(read.data.status, 'completed', JSON.stringify(read.data));
    assert.equal(read.data.result.counts.departments, depts, 'a department id sent with a read must not narrow it');
    const write = await ask(principal, 'Create a task to inspect the gate.', { departmentId:ACAD });
    assert.equal(write.data.status, 'awaiting_confirmation', JSON.stringify(write.data));
    assert.equal(write.data.confirmation.payload.departmentId, ACAD, 'the selected department still files the new task');
    const unselected = await ask(principal, 'Create a task to inspect the gate.');
    assert.equal(unselected.data.status, 'clarification_required', 'with no department a multi-department user is asked, not defaulted');
  });

  await t.test('F4C-04: relative ranges reach the database as explicit dates, with leadership-only access', async () => {
    const principal = await signIn('principal');
    const today = indiaToday();
    const day = n => new Date(Date.parse(today + 'T00:00:00Z') + n * 86400000).toISOString().slice(0, 10);
    const week = await ask(principal, 'Show operations summary for the last 7 days');
    assert.equal(week.data.status, 'completed', JSON.stringify(week.data));
    assert.deepEqual([week.data.result.from, week.data.result.to], [day(-6), today]);
    const expecting = Number(sql('select count(*) from dps_ops.departments where expects_daily_report'));
    const reported = Number(sql(`select count(distinct (department_id, report_date)) from dps_ops.daily_reports r join dps_ops.departments d on d.id = r.department_id where d.expects_daily_report and report_date between '${day(-6)}' and '${today}'`));
    assert.equal(week.data.result.counts.missingReports, expecting * 7 - reported, 'missing is the calendar-day count the card now labels as such');
    assert.equal(week.data.result.counts.reports, Number(sql(`select count(*) from dps_ops.daily_reports where report_date between '${day(-6)}' and '${today}'`)));
    const yesterday = await ask(principal, 'Show operations summary for yesterday');
    assert.deepEqual([yesterday.data.result.from, yesterday.data.result.to], [day(-1), day(-1)]);
    assert.equal(yesterday.data.result.counts.reports, 0);
    const tooLong = await ask(principal, 'Show operations summary for the last 90 days');
    assert.equal(tooLong.data.status, 'clarification_required');
    assert.match(tooLong.data.assistantMessage, /31 days/);
    assert.equal((await act(principal, 'get_operations_summary', { from:day(-40), to:today })).code, 422, 'server enforces the limit itself');
    const staffAgain = await signIn('maintenance');
    assert.equal((await ask(staffAgain, 'Show operations summary for the last 7 days')).code, 403, 'range wording grants nothing');
    assert.equal((await act(staffAgain, 'get_operations_summary', { from:day(-6), to:today })).code, 403);
  });

  await t.test('model path over HTTP: valid proposal used, forged proposal discarded', async () => {
    let reply;
    const stub = createServer((req, res) => { req.resume(); req.on('end', () => res.end(JSON.stringify({ choices:[{ message:{ content:reply } }] }))); });
    await new Promise(done => stub.listen(0, '127.0.0.1', done));
    Object.assign(process.env, { DPS_AI_URL:'http://127.0.0.1:'+stub.address().port, DPS_AI_MODEL:'test-stub' });
    try {
      reply = JSON.stringify({ kind:'proposed_action', action:'create_task', input:{ title:'From stub' } });
      const good = await ask(staff, 'please remember the thing');
      assert.equal(good.data.status, 'awaiting_confirmation', JSON.stringify(good.data));
      assert.equal(good.data.confirmation.payload.departmentId, MAINT);
      reply = JSON.stringify({ kind:'proposed_action', action:'create_task', input:{ title:'x', departmentId:ACAD, role:'principal' } });
      const forged = await ask(staff, 'please remember the other thing');
      assert.equal(forged.data.status, 'inference_unavailable');
      assert.equal(forged.data.confirmation, null);
    } finally {
      stub.close();
      delete process.env.DPS_AI_URL; delete process.env.DPS_AI_MODEL;
    }
    assert.equal(count('tasks'), 1, 'nothing written without approval');
  });

  await t.test('logout revokes the cookie server-side; user switch ends the previous session', async () => {
    const out = await call(session, { cookie:staff, body:{ action:'logout' } });
    assert.equal(out.cookie, '');
    assert.equal((await act(staff, 'list_pending_tasks', {})).code, 401, 'replayed cookie');
    const first = await signIn('maintenance');
    const second = await signIn('teacher', first);
    assert.equal((await act(first, 'list_pending_tasks', {})).code, 401);
    assert.equal((await act(second, 'list_pending_tasks', {})).code, 200);
  });

  await t.test('events hold identifiers, not report text', () => {
    assert.equal(sql("select count(*) from dps_ops.events e where e::text ilike '%generator%' or e::text ilike '%bulb%'"), '0');
  });
});
