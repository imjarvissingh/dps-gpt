// F7-E: the two conversational routes over real SQL (test adapter, disposable *_qa database, fictional accounts).
// Needs: scripts/testdb.sh reset, then DPS_OPS_TEST_DATABASE=dps_f2a_qa (+ DPS_TESTDB_PORT). Skipped otherwise.
// Every response is checked against the frozen executable contract before anything else is asserted.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import session from '../pages/api/ops/session.js';
import messageRoute, { config as messageConfig } from '../pages/api/conv/message.js';
import confirmRoute, { config as confirmConfig } from '../pages/api/conv/confirm.js';
import { call } from './ops_helpers.mjs';
import { hit, C1, D } from './att_http_helpers.mjs';
import { validate } from '../lib/conv/schema.mjs';
import { addDays, isoWeekday } from '../lib/att/policy.mjs';

const database = process.env.DPS_OPS_TEST_DATABASE;
const password = randomBytes(18).toString('base64url');
const who = {};
const seen = new Set();

const sql = text => execFileSync('psql', ['-X', '-q', '-At', '-v', 'ON_ERROR_STOP=1', '-h', '127.0.0.1', '-p', process.env.DPS_TESTDB_PORT || '55471', '-d', database, '-c', text], { encoding:'utf8' }).trim();
const unlimited = () => globalThis.__dpsOpsLimits?.clear();
async function signIn(name) {
  unlimited();
  const r = await call(session, { body:{ action:'login', email:name + '@example.test', password } });
  assert.equal(r.code, 200, name + ' ' + JSON.stringify(r.data));
  return who[name] = r.cookie;
}

function checked(kind, r) {
  const schema = r.code !== 200 ? 'error-envelope' : kind === 'confirm' ? 'confirmation-response'
    : r.data.status === 'clarification_required' ? 'clarification-response'
    : r.data.status === 'completed' ? 'readonly-result' : 'conversation-response';
  assert.deepEqual(validate(schema, r.data), [], schema + ' ' + r.code + ' ' + JSON.stringify(r.data));
  seen.add(schema + ':' + r.code);
  assert.match(r.headers.get('Cache-Control'), /no-store/);
  assert.doesNotMatch(JSON.stringify(r.data), /pg_|SQLSTATE|psql|ERROR:|session_hash|createdBy/, 'no internals');
  return r;
}
const send = async (name, body, headers) => checked('message', await hit(messageRoute, { body, cookie:who[name], headers }));
const say = async (name, message, more = {}) => { unlimited(); return send(name, { message, clientRequestId:randomUUID(), ...more }); };
const decide = async (name, confirmationId, decision = 'approve', extra = {}) => {
  unlimited();
  return checked('confirm', await hit(confirmRoute, { body:{ confirmationId, decision, ...extra }, cookie:who[name] }));
};
const errorCode = r => r.data?.error?.code;
const spoken = d => new Intl.DateTimeFormat('en-GB', { day:'numeric', month:'long', year:'numeric', timeZone:'UTC' }).format(new Date(d));
const versions = () => +sql(`select count(*) from dps_att.schedule_versions where definition_id = 'b0000000-0000-4000-8000-000000000002'`);

test('conversational HTTP routes', { skip:!database && 'DPS_OPS_TEST_DATABASE not set' }, async t => {
  Object.assign(process.env, { DPS_OPS_TEST_ADAPTER:'1', DPS_OPS_TEST_PASSWORD:password });
  assert.match(database, /_(qa|test)$/);
  sql(`insert into dps_att.role_grants(uid, role, campus_id, display_name) select 'a0000000-0000-4000-8000-000000000015', 'schedule_admin', '${C1}', 'Conv second scheduler (fictional)'
       where not exists (select 1 from dps_att.role_grants where uid = 'a0000000-0000-4000-8000-000000000015')`);
  t.after(() => sql(`delete from dps_att.role_grants where display_name = 'Conv second scheduler (fictional)'`));
  for (const n of ['attteacher', 'deptreviewer', 'hr', 'scheduleadmin', 'leadership', 'productadmin', 'hrb', 'tbhr', 'multihr', 'maintenance', 'unused15']) await signIn(n);

  // The latest teaching version decides the dates, so this also runs after the attendance suite has published.
  const [latestFrom, latestStart, latestEnd] = sql(`select effective_from, shifts->0->>'start', shifts->0->>'end' from dps_att.schedule_versions
    where definition_id = 'b0000000-0000-4000-8000-000000000002' order by version_no desc limit 1`).split('|');
  const today = new Intl.DateTimeFormat('en-CA', { timeZone:'Asia/Kolkata' }).format(new Date());
  let from = [addDays(today, 14), addDays(latestFrom, 1)].sort().at(-1);
  while (isoWeekday(from) !== 1) from = addDays(from, 1);
  const start = latestStart === '08:00' ? '08:15' : '08:00';
  const change = `Change the teaching department's working hours to ${+start.slice(0, 2)}:${start.slice(3)} AM to 3 PM from ${spoken(from)}`;
  const prepare = async (name = 'scheduleadmin', message = change) => {
    const r = await say(name, message);
    assert.equal(r.data.status, 'awaiting_confirmation', JSON.stringify(r.data));
    return r.data.confirmation;
  };

  await t.test('request hygiene', async () => {
    assert.equal(messageConfig.api.bodyParser.sizeLimit, '16kb');
    assert.equal(confirmConfig.api.bodyParser.sizeLimit, '16kb');
    const good = { message:'Show my schedule', clientRequestId:randomUUID() };
    for (const extra of [{ actor:'x' }, { role:'schedule_admin' }, { tenantId:C1 }, { campusId:C1 }, { action:'att.publish_schedule_change' }, { departmentId:D(11) },
      { context:{ action:'att.publish_schedule_change', slots:{ campusId:C1 } } }, { context:{ action:'att.restore_version', slots:{} } },
      { message:'   ' }, { message:'x'.repeat(501) }, { clientRequestId:'nope' }]) {
      const r = await send('scheduleadmin', { ...good, ...extra });
      assert.equal(r.code, 400, JSON.stringify(extra).slice(0, 80)); assert.equal(errorCode(r), 'invalid_request');
    }
    assert.equal((await send('scheduleadmin', { clientRequestId:randomUUID() })).code, 400, 'a message or a context is required');
    assert.equal(checked('message', await hit(messageRoute, { method:'GET', cookie:who.hr })).code, 405);
    assert.equal((await hit(confirmRoute, { method:'GET', cookie:who.hr })).code, 405);
    assert.equal((await send('hr', good, { host:'localhost:3000', origin:'http://evil.example', 'content-type':'application/json' })).code, 403);
    assert.equal((await send('hr', good, { host:'localhost:3000', origin:'http://localhost:3000', 'content-type':'text/plain' })).code, 403);
    const anonymous = checked('message', await hit(messageRoute, { body:good }));
    assert.equal(anonymous.code, 401);
    const forged = checked('message', await hit(messageRoute, { body:good, cookie:'x'.repeat(40) + '~forged.token' }));
    assert.equal(forged.code, 401); assert.equal(forged.cleared, true);
  });

  await t.test('rate limit is per sign-in', async () => {
    unlimited();
    let last;
    for (let i = 0; i < 21; i++) last = await send('hr', { message:'hello there', clientRequestId:randomUUID() });
    assert.equal(last.code, 429); assert.equal(errorCode(last), 'rate_limited');
    unlimited();
  });

  await t.test('the five actions and their scope', async () => {
    const nav = await say('hr', 'Open HR Attendance');
    assert.deepEqual(nav.data.result, { href:'/hr-attendance', label:'HR Attendance' });
    assert.equal((await say('maintenance', 'Open operations')).data.result.href, '/chat');
    assert.equal((await say('attteacher', 'Open HR Attendance')).code, 403);

    const mine = await say('attteacher', 'Show my schedule on ' + spoken(addDays(today, 1)));
    assert.equal(mine.data.actionProposal.action, 'att.my_schedule');
    assert.ok(['resolved', 'no_schedule'].includes(mine.data.result.outcome));
    assert.deepEqual(Object.keys(mine.data.result).sort(), ['date', 'dayKind', 'holiday', 'level', 'outcome', 'shifts']);
    assert.equal((await say('hr', 'Show my schedule')).code, 403, 'no attendance record');

    const dept = await say('scheduleadmin', 'Show the teaching schedule');
    assert.equal(dept.data.result.departments.length, 1);
    assert.equal(dept.data.result.departments[0].id, D(11));
    assert.equal((await say('leadership', 'What are the current hours?')).data.result.departments.length, 4);
    assert.equal((await say('attteacher', 'Show the teaching schedule')).code, 403);

    const history = await say('hr', 'Show Teaching schedule history');
    assert.equal(history.data.result.versions.length, versions());
    assert.equal((await say('attteacher', 'Show Teaching schedule history')).code, 403);
    assert.equal((await say('scheduleadmin', 'Show schedule history')).data.status, 'clarification_required');
  });

  await t.test('unauthorized and foreign accounts cannot prepare, and keep their session', async () => {
    const count = () => +sql('select count(*) from dps_conv.proposals');
    const before = count();
    for (const n of ['hr', 'leadership', 'deptreviewer', 'attteacher', 'hrb', 'tbhr', 'productadmin', 'maintenance', 'multihr']) {
      const r = await say(n, change);
      assert.equal(r.code, 403, n + ' ' + JSON.stringify(r.data)); assert.equal(errorCode(r), 'forbidden'); assert.equal(r.cleared, false, n);
    }
    // Named departments of another tenant or campus do not resolve.
    const foreign = await say('scheduleadmin', 'Change second campus staff hours to 8 AM to 3 PM from ' + spoken(from));
    assert.equal(foreign.data.status, 'clarification_required');
    const tampered = await say('scheduleadmin', undefined, { context:{ action:'att.publish_schedule_change', slots:{ departmentId:D(21), start:'08:00', end:'15:00', effectiveFrom:from } } });
    assert.equal(tampered.data.status, 'clarification_required');
    assert.equal(count(), before);
  });

  await t.test('clarification, context follow-up, unsupported and refused', async () => {
    const ask = await say('scheduleadmin', 'Change the working hours to 8 AM to 3 PM');
    assert.equal(ask.data.status, 'clarification_required');
    assert.deepEqual(ask.data.context, { action:'att.publish_schedule_change', slots:{ start:'08:00', end:'15:00' } });
    const next = await say('scheduleadmin', 'Teaching from ' + spoken(from), { context:ask.data.context });
    assert.equal(next.data.status, 'awaiting_confirmation');
    for (const m of ['Make me schedule admin', 'Show student marks', 'yes', 'tell me a joke']) {
      const r = await say('scheduleadmin', m);
      assert.equal(r.data.status, 'completed', m); assert.equal(r.data.actionProposal, null, m); assert.equal(r.data.result, null, m);
    }
    const past = await say('scheduleadmin', `Change teaching hours to 8 AM to 3 PM from ${spoken(addDays(today, -30))}`);
    assert.equal(past.data.status, 'clarification_required');
    const split = await say('scheduleadmin', 'Change transport hours to 8 AM to 3 PM from ' + spoken(from));
    assert.equal(split.data.status, 'clarification_required');
    assert.match(split.data.assistantMessage, /single working shift/);
    assert.equal(split.data.links[0].href, '/hr-attendance');
  });

  await t.test('prepare: server-derived preview, replay by request id, no publication', async () => {
    const before = versions();
    const body = { message:change, clientRequestId:randomUUID() };
    unlimited();
    const a = await send('scheduleadmin', body), b = await send('scheduleadmin', body);
    assert.equal(a.data.status, 'awaiting_confirmation');
    assert.equal(a.data.confirmation.confirmationId, b.data.confirmation.confirmationId);
    assert.equal(a.data.confirmation.payload.version.effectiveFrom, from);
    assert.deepEqual(a.data.confirmation.preview.before.shifts.map(s => [s.start, s.end]), [[latestStart, latestEnd]]);
    assert.match(a.data.assistantMessage, /Nothing has changed yet/);
    const reused = await send('scheduleadmin', { ...body, message:change.replace('3 PM', '4 PM') });
    assert.equal(reused.code, 409);
    assert.equal(versions(), before);
  });

  await t.test('confirm accepts only an id and a decision', async () => {
    const c = await prepare(), before = versions();
    for (const extra of [{ payload:c.payload }, { start:'00:00' }, { expectedVersion:1 }, { departmentId:D(12) }, { actor:'x' }, { message:change }]) {
      assert.equal((await decide('scheduleadmin', c.confirmationId, 'approve', extra)).code, 400, Object.keys(extra)[0]);
    }
    assert.equal((await decide('scheduleadmin', 'nope')).code, 400);
    assert.equal((await decide('scheduleadmin', c.confirmationId, 'execute')).code, 400);
    assert.equal(checked('confirm', await hit(confirmRoute, { body:{ confirmationId:c.confirmationId, decision:'approve' } })).code, 401);
    assert.equal(versions(), before);
  });

  await t.test('cross-actor, missing, cancelled, expired and conflicting proposals', async () => {
    const before = versions();
    let c = await prepare();
    assert.equal((await decide('unused15', c.confirmationId)).code, 404);
    assert.equal((await decide('hr', c.confirmationId)).code, 404);
    assert.equal((await decide('scheduleadmin', randomUUID())).code, 404);
    const cancelled = await decide('scheduleadmin', c.confirmationId, 'cancel');
    assert.equal(cancelled.data.confirmation.state, 'cancelled');
    assert.deepEqual(cancelled.data.result, { cancelled:true });
    assert.equal((await decide('scheduleadmin', c.confirmationId)).code, 409);

    c = await prepare();
    sql(`update dps_conv.proposals set expires_at = statement_timestamp() where id = '${c.confirmationId}'`);
    const expired = await decide('scheduleadmin', c.confirmationId);
    assert.equal(expired.code, 410); assert.equal(errorCode(expired), 'confirmation_expired');

    c = await prepare();
    const other = await prepare('scheduleadmin', change.replace('3 PM', '4 PM'));
    const superseded = await decide('scheduleadmin', c.confirmationId);
    assert.equal(superseded.code, 409); assert.equal(errorCode(superseded), 'conflict');
    await decide('scheduleadmin', other.confirmationId, 'cancel');
    assert.equal(versions(), before);
  });

  await t.test('session end and a newer sign-in cannot confirm', async () => {
    const before = versions();
    let c = await prepare();
    const old = who.scheduleadmin;
    await call(session, { cookie:old, body:{ action:'logout' } });
    const gone = await decide('scheduleadmin', c.confirmationId);
    assert.equal(gone.code, 401); assert.equal(gone.cleared, true);
    await signIn('scheduleadmin');
    assert.equal((await decide('scheduleadmin', c.confirmationId)).code, 409);
    c = await prepare();
    sql(`update dps_ops.sessions set expires_at = statement_timestamp() where uid = 'a0000000-0000-4000-8000-000000000013'`);
    assert.equal((await decide('scheduleadmin', c.confirmationId)).code, 401);
    await signIn('scheduleadmin');
    assert.equal(versions(), before);
  });

  await t.test('flagship: confirm once, replay, history, future schedule, Sunday still off', async () => {
    const c = await prepare(), before = versions();
    const [one, two] = await Promise.all([0, 1].map(async () => {
      return checked('confirm', await hit(confirmRoute, { body:{ confirmationId:c.confirmationId, decision:'approve' }, cookie:who.scheduleadmin }));
    }));
    assert.equal(one.code, 200, JSON.stringify(one.data)); assert.equal(two.code, 200);
    assert.deepEqual([one, two].map(r => !!r.data.result.replayed).sort(), [false, true]);
    assert.equal(one.data.result.schedule.versionId, two.data.result.schedule.versionId);
    assert.equal(versions(), before + 1);
    assert.equal(one.data.confirmation.state, 'executed');
    assert.equal(one.data.result.recalculateFrom, from);
    assert.equal(one.data.result.returnsToPrevious, false);
    assert.equal((await decide('scheduleadmin', c.confirmationId, 'cancel')).code, 409);

    const history = await say('scheduleadmin', 'Show Teaching schedule history');
    assert.equal(history.data.result.versions[0].versionId, one.data.result.schedule.versionId);
    const listed = await say('scheduleadmin', 'Show the teaching schedule');
    assert.ok(listed.data.result.departments[0].upcoming.some(v => v.versionId === one.data.result.schedule.versionId));

    const on = async day => (await say('attteacher', 'What is my schedule on ' + day + '?')).data.result;
    const monday = await on(from);
    assert.deepEqual(monday.shifts.map(s => [s.start, s.end]), [[start, '15:00']]);
    assert.equal(monday.level, 'department');
    const sunday = await on(addDays(from, 6));
    assert.equal(sunday.dayKind, 'off'); assert.deepEqual(sunday.shifts, []);
    const earlier = await on(addDays(from, -2));
    assert.deepEqual(earlier.shifts.map(s => [s.start, s.end]), [[latestStart, latestEnd]], 'earlier dates unchanged');
    if (from === '2026-12-28') assert.equal(addDays(from, 6), '2027-01-03');
  });

  await t.test('a change published by the form first is a conflict', async () => {
    const c = await prepare('scheduleadmin', change.replace(spoken(from), spoken(addDays(from, 28))).replace('3 PM', '4 PM'));
    sql(`insert into dps_att.schedule_versions(definition_id, version_no, effective_from, weekdays, day_kind, shifts)
         select definition_id, version_no + 1, effective_from + 7, weekdays, day_kind, shifts from dps_att.schedule_versions
          where definition_id = 'b0000000-0000-4000-8000-000000000002' order by version_no desc limit 1;
         update dps_att.schedule_definitions set version = version + 1 where id = 'b0000000-0000-4000-8000-000000000002'`);
    const before = versions();
    const r = await decide('scheduleadmin', c.confirmationId);
    assert.equal(r.code, 409); assert.equal(versions(), before);
  });

  await t.test('a refusal by the domain service at confirm is 422 and publishes nothing', async () => {
    const c = await prepare('scheduleadmin', `Change administration hours to 8 AM to 4 PM from ${spoken(from)}`);
    const count = () => sql('select count(*) from dps_att.schedule_versions');
    const before = count();
    sql(`create function public.zz_refuse() returns trigger language plpgsql as 'begin raise check_violation; end';
         create trigger zz_refuse before insert on dps_att.schedule_versions for each row execute function public.zz_refuse()`);
    try {
      const r = await decide('scheduleadmin', c.confirmationId);
      assert.equal(r.code, 422, JSON.stringify(r.data)); assert.equal(errorCode(r), 'validation_failed');
      assert.equal(count(), before);
      assert.equal((await decide('scheduleadmin', c.confirmationId)).code, 409, 'the failed proposal is closed');
    } finally {
      sql('drop function public.zz_refuse() cascade');
    }
  });

  await t.test('a response that fails its contract after commit is reported as retry-safe, not as failure to save', async () => {
    const c = await prepare('scheduleadmin', `Change support hours to 7 AM to 2 PM from ${spoken(from)}`);
    assert.equal((await decide('scheduleadmin', c.confirmationId)).code, 200);
    // Only the superuser can do this; it stands for a stored row the frozen validator rejects.
    sql(`update dps_conv.proposals set result = result || '{"unexpected":true}' where id = '${c.confirmationId}'`);
    const logged = t.mock.method(console, 'error', () => {});
    const r = await decide('scheduleadmin', c.confirmationId);
    assert.equal(r.code, 503);
    assert.match(r.data.error.message, /Retry is safe/);
    assert.doesNotMatch(r.data.error.message, /not (saved|published)|rolled back/i);
    assert.equal(logged.mock.callCount(), 1);
    logged.mock.restore();
  });

  await t.test('every response category was exercised', () => {
    for (const k of ['conversation-response:200', 'clarification-response:200', 'readonly-result:200', 'confirmation-response:200',
      ...[400, 401, 403, 404, 405, 409, 410, 422, 429, 503].map(n => 'error-envelope:' + n)]) assert.ok(seen.has(k), k);
  });
});
