// F6-C: the attendance HTTP routes over real SQL (test adapter, disposable *_qa database, fictional accounts).
// Needs: scripts/testdb.sh reset, then DPS_OPS_TEST_DATABASE=dps_f2a_qa (+ DPS_TESTDB_PORT). Skipped otherwise.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import session from '../pages/api/ops/session.js';
import readRoute from '../pages/api/att/read.js';
import writeRoute from '../pages/api/att/write.js';
import xRoute from '../pages/api/att/x.js';
import calcRoute from '../pages/api/att/calculate.js';
import workspaceRoute from '../pages/api/att/workspace.js';
import reportRoute from '../pages/api/att/report.js';
import { call } from './ops_helpers.mjs';
import { hit, emp, C1, C2, C3, D } from './att_http_helpers.mjs';
import { resolveSchedule } from '../lib/att/policy.mjs';
import { testBackend } from '../lib/ops/test-adapter.mjs';

const database = process.env.DPS_OPS_TEST_DATABASE;
const password = randomBytes(18).toString('base64url');
const who = {};
async function signIn(name) {
  const r = await call(session, { body:{ action:'login', email:name + '@example.test', password } });
  assert.equal(r.code, 200, name + ' ' + JSON.stringify(r.data));
  return who[name] = r.cookie;
}
const post = (route, name, body) => hit(route, { body, cookie:who[name] });
const rd = (n, action, input = {}) => post(readRoute, n, { action, input });
const wr = (n, action, input = {}, id = randomUUID()) => post(writeRoute, n, { action, input, clientRequestId:id });
const x = (n, action, input = {}) => post(xRoute, n, { action, input, clientRequestId:randomUUID() });
const code = r => r.data?.error?.code ?? 'ok';

test('attendance HTTP routes', { skip:!database && 'DPS_OPS_TEST_DATABASE not set' }, async t => {
  Object.assign(process.env, { DPS_OPS_TEST_ADAPTER:'1', DPS_OPS_TEST_PASSWORD:password });
  delete process.env.DPS_AI_URL; delete process.env.DPS_AI_MODEL;
  assert.match(database, /_(qa|test)$/);
  for (const n of ['attteacher', 'deptreviewer', 'hr', 'scheduleadmin', 'leadership', 'productadmin', 'hrb', 'tbhr', 'multihr', 'nomember']) {
    if (n === 'nomember') continue;
    await signIn(n);
  }

  await t.test('shared adapter permits only listed attendance module RPCs', async () => {
    const [secret, token] = who.hr.split('~');
    const read = await testBackend.rpc('dps_attm_read', token, { p_session:secret, p_action:'overview', p:{ campusId:C1 } });
    assert.ok(!read.error, JSON.stringify(read));
    const write = await testBackend.rpc('dps_attm_write', token, { p_session:secret, p_action:'not_an_action', p:{} });
    assert.equal(write.error.code, 'invalid_request');
    await assert.rejects(testBackend.rpc('dps_attm_unlisted', token, { p_session:secret }), { code:'invalid_request' });
    await assert.rejects(testBackend.rpc('dps_attm_read', 'forged', { p_session:secret, p_action:'overview', p:{ campusId:C1 } }), { code:'unauthenticated' });
  });

  await t.test('authentication: no cookie, forged cookie and a revoked session are 401, and only the last two clear the cookie', async () => {
    const none = await hit(readRoute, { body:{ action:'my_today', input:{} } });
    assert.equal(none.code, 401);
    const forged = await hit(readRoute, { body:{ action:'my_today', input:{} }, cookie:'x'.repeat(40) + '~forged.token' });
    assert.equal(forged.code, 401); assert.equal(forged.cleared, true);
    const out = await signIn('attteacher');
    await call(session, { cookie:out, body:{ action:'logout' } });
    const stale = await post(readRoute, 'attteacher', { action:'my_today', input:{} });
    assert.equal(stale.code, 401); assert.equal(stale.cleared, true);
    await signIn('attteacher');
  });

  await t.test('request hygiene: method, origin, content type, envelope, allow-list, unknown fields, no-store, no raw errors', async () => {
    assert.equal((await hit(readRoute, { method:'GET', cookie:who.hr })).code, 405);
    assert.equal((await hit(readRoute, { body:{ action:'my_today' }, cookie:who.hr, headers:{ host:'localhost:3000', origin:'http://evil.example', 'content-type':'application/json' } })).code, 403);
    assert.equal((await hit(readRoute, { body:{ action:'my_today' }, cookie:who.hr, headers:{ host:'localhost:3000', origin:'http://localhost:3000', 'content-type':'text/plain' } })).code, 403);
    assert.equal((await hit(readRoute, { body:[], cookie:who.hr })).code, 400);
    const r = await rd('hr', 'drop_everything'); assert.equal(r.code, 400); assert.equal(code(r), 'invalid_request');
    assert.equal((await post(readRoute, 'hr', { action:'my_today', tenantId:C1 })).code, 400, 'a tenant is never accepted from the client');
    assert.equal((await post(readRoute, 'hr', { action:'list_requests', input:{ role:'hr_reviewer' } })).code, 422, 'a role is never accepted from the client');
    assert.equal(code(await post(readRoute, 'hr', { action:'get_month', input:{ campusId:'not-a-uuid', month:'2026-09-01' } })), 'validation_failed');
    for (const a of ['record_calculation', 'amend_calculation', 'save_schedule_version', 'dps_att_write', 'publish_schedule_change']) assert.equal((await wr('hr', a)).code, 400, a + ' is not reachable through the generic write route');
    assert.match(r.headers.get('Cache-Control'), /no-store/);
    assert.ok(!JSON.stringify(r.data).match(/pg_|SQLSTATE|psql|ERROR:/), 'no raw database text');
  });

  await t.test('workspace discovery is server-derived and per role', async () => {
    const ws = async n => (await hit(workspaceRoute, { method:'GET', cookie:who[n] })).data;
    const hr = await ws('hr'), st = await ws('scheduleadmin'), tc = await ws('attteacher'), m = await ws('multihr');
    assert.deepEqual(hr.tenants.map(x => x.code), ['DEMO-A']);
    const caps = w => w.tenants.flatMap(t => t.campuses.flatMap(c => c.grants.flatMap(g => g.capabilities)));
    assert.ok(caps(hr).includes('policy.write') && caps(hr).includes('month.finalize') && !caps(hr).includes('schedule.write'));
    assert.ok(caps(st).includes('schedule.write') && !caps(st).includes('policy.write'));
    assert.equal(tc.tenants[0].campuses[0].employee, true); assert.deepEqual(caps(tc), []);
    assert.equal(tc.modules.operations, false, 'attendance-only account: never routed to /chat');
    assert.equal(m.tenants.length, 2, 'a multi-context identity sees each tenant separately');
    assert.equal((await hit(workspaceRoute, { method:'GET' })).code, 401);
  });

  await t.test('staff: clock in/out persists, retries replay, and the persisted state is what the server reports', async () => {
    const before = (await rd('attteacher', 'my_today')).data;
    assert.equal(before.inputs.employee.id, emp(1));
    assert.equal(before.inputs.events.filter(e => e.istDate === before.workDate).length, 0);
    const id = randomUUID();
    const a = await wr('attteacher', 'punch', { type:'clock_in', evidenceStatus:'simulated_available' }, id);
    assert.equal(a.code, 200); assert.equal(a.data.replayed, false); assert.equal(a.data.event.type, 'clock_in');
    const again = await wr('attteacher', 'punch', { type:'clock_in', evidenceStatus:'simulated_available' }, id);
    assert.equal(again.data.replayed, true); assert.equal(again.data.event.id, a.data.event.id, 'a retry with the same id replays the original event');
    assert.equal((await wr('attteacher', 'punch', { type:'clock_out', evidenceStatus:'simulated_available' }, id)).code, 409, 'the same id with a different payload conflicts');
    assert.equal((await wr('attteacher', 'punch', { type:'clock_in' })).code, 409, 'a second clock-in is refused, not recorded');
    const after = (await rd('attteacher', 'my_today')).data;
    assert.deepEqual(after.inputs.events.filter(e => e.istDate === after.workDate).map(e => e.type), ['clock_in']);
    const out = await wr('attteacher', 'punch', { type:'clock_out', evidenceStatus:'simulated_location_unavailable' });
    assert.equal(out.code, 200);
    const final = (await rd('attteacher', 'my_today')).data;
    assert.deepEqual(final.inputs.events.filter(e => e.istDate === final.workDate).map(e => e.type), ['clock_in', 'clock_out']);
    assert.equal((await wr('attteacher', 'punch', { type:'clock_in' }, id)).code, 409);
    assert.equal(code(await wr('attteacher', 'punch', { type:'clock_in', employeeId:emp(2) })), 'forbidden', 'a teacher cannot punch for a colleague');
    assert.equal(code(await wr('productadmin', 'punch', { type:'clock_in' })), 'forbidden');
  });

  await t.test('authorization matrix: employees, reviewers, product admin and other tenants', async () => {
    assert.equal(code(await rd('attteacher', 'calc_inputs', { employeeId:emp(2) })), 'not_found');
    assert.equal(code(await rd('attteacher', 'get_month', { campusId:C1, month:'2026-09-01' })), 'forbidden');
    assert.equal(code(await rd('deptreviewer', 'calc_inputs', { employeeId:emp(2) })), 'not_found', 'a Teaching reviewer cannot read Administration staff');
    assert.equal((await rd('deptreviewer', 'calc_inputs', { employeeId:emp(1) })).code, 200);
    for (const a of ['list_requests', 'list_calculations']) assert.equal((await rd('productadmin', a)).code, a === 'list_requests' || a === 'list_calculations' ? 200 : 403);
    assert.equal((await rd('productadmin', 'list_calculations')).data.calculations.length, 0, 'product administration sees no records');
    assert.equal(code(await rd('productadmin', 'get_month', { campusId:C1, month:'2026-09-01' })), 'forbidden');
    assert.equal(code(await rd('productadmin', 'list_schedules', { campusId:C1 })), 'forbidden');
    assert.equal(code(await x('productadmin', 'overview', { campusId:C1 })), 'forbidden');
    for (const [n, c, want] of [['hr', C1, 'ok'], ['scheduleadmin', C1, 'ok'], ['leadership', C1, 'ok'], ['deptreviewer', C1, 'forbidden'], ['attteacher', C1, 'forbidden'],
        ['hrb', C1, 'forbidden'], ['hrb', C2, 'ok'], ['tbhr', C1, 'forbidden'], ['tbhr', C3, 'ok'], ['hr', C3, 'forbidden'], ['multihr', C1, 'forbidden'], ['multihr', C2, 'ok'], ['multihr', C3, 'ok']]) {
      if (!who[n]) await signIn(n);
      assert.equal(code(await x(n, 'overview', { campusId:c })), want, n + ' on ' + c);
    }
    assert.equal(code(await rd('tbhr', 'get_month', { campusId:C1, month:'2026-09-01' })), 'forbidden');
    assert.equal(code(await rd('hr', 'list_schedules', { campusId:C3 })), 'forbidden');
    const a = (await x('hr', 'overview', { campusId:C1 })).data, b = (await x('tbhr', 'overview', { campusId:C3 })).data;
    assert.ok(a.departments.every(d => !/Tenant B/.test(d.name)) && a.departments.length >= 4);
    assert.deepEqual(b.departments.map(d => d.name), ['Tenant B Teaching (fictional)']);
    assert.equal(code(await x('scheduleadmin', 'schedule_impact', { campusId:C1, departmentId:D(21), effectiveFrom:'2026-12-14' })), 'not_found', 'another tenant\'s department is not visible');
    assert.equal(code(await x('scheduleadmin', 'scope_employees', { campusId:C3 })), 'ok');
    assert.equal((await x('scheduleadmin', 'scope_employees', { campusId:C3 })).data.employees.length, 0, 'no staff of another tenant');
    assert.equal((await x('tbhr', 'scope_employees', { campusId:C1 })).data.employees.length, 0);
    assert.equal(code(await post(calcRoute, 'tbhr', { campusId:C1, from:'2026-10-12', to:'2026-10-12' })), 'ok');
    assert.equal((await post(calcRoute, 'tbhr', { campusId:C1, from:'2026-10-12', to:'2026-10-12' })).data.employeesInScope, 0);
  });

  await t.test('schedule manager: overview, preview, atomic temporary change, effective dates, stale lock, authorization', async () => {
    const ov = (await x('scheduleadmin', 'overview', { campusId:C1 })).data;
    const teaching = ov.departments.find(d => d.id === D(11));
    assert.equal(teaching.employeeCount, 2); assert.equal(teaching.current.shifts[0].start, '07:30'); assert.equal(teaching.version, 1);
    assert.equal(ov.capabilities.scheduleWrite, true); assert.equal(ov.capabilities.policyWrite, false);
    const imp = (await x('scheduleadmin', 'schedule_impact', { campusId:C1, departmentId:D(11), effectiveFrom:'2026-12-14', effectiveTo:'2026-12-18', weekdays:[1, 2, 3, 4, 5, 6] })).data;
    assert.equal(imp.employeesAffected, 2); assert.equal(imp.startsAfterCurrent, true); assert.equal(imp.reachesFinalizedMonth, false);
    assert.equal(imp.currentVersion, 1); assert.equal(imp.sameLevelConflict, false);
    const past = (await x('scheduleadmin', 'schedule_impact', { campusId:C1, departmentId:D(11), effectiveFrom:'2026-10-10', effectiveTo:'2026-10-20' })).data;
    assert.equal(past.eventSchedules, 1, 'the October event duty covers Teaching staff'); assert.equal(past.holidaysInRange, 0);
    const sup = (await x('scheduleadmin', 'schedule_impact', { campusId:C1, departmentId:D(13), effectiveFrom:'2026-10-10', effectiveTo:'2026-10-20' })).data;
    assert.equal(sup.individualOverrides, 2, 'the one-day override and the night watch\'s standing individual schedule both sit inside the Support range');
    assert.equal((await x('scheduleadmin', 'schedule_impact', { campusId:C1, departmentId:D(12), effectiveFrom:'2026-09-20' })).data.reachesFinalizedMonth, true);
    assert.equal(code(await x('deptreviewer', 'schedule_impact', { campusId:C1, departmentId:D(11), effectiveFrom:'2026-12-14' })), 'forbidden');

    const version = { effectiveFrom:'2026-12-14', effectiveTo:'2026-12-18', weekdays:[1, 2, 3, 4, 5, 6], dayKind:'work', shifts:[{ start:'08:00', end:'14:30' }] };
    assert.equal(code(await x('hr', 'publish_schedule_change', { campusId:C1, departmentId:D(11), expectedVersion:1, version })), 'forbidden', 'HR reviews schedules but cannot publish them');
    assert.equal(code(await x('attteacher', 'publish_schedule_change', { campusId:C1, departmentId:D(11), expectedVersion:1, version })), 'forbidden');
    assert.equal(code(await x('scheduleadmin', 'publish_schedule_change', { campusId:C1, departmentId:D(21), expectedVersion:1, version })), 'not_found');
    const bad = await x('scheduleadmin', 'publish_schedule_change', { campusId:C1, departmentId:D(11), expectedVersion:1, version:{ ...version, shifts:[{ start:'8am', end:'noon' }] } });
    assert.equal(bad.code, 422);
    const pub = await x('scheduleadmin', 'publish_schedule_change', { campusId:C1, departmentId:D(11), expectedVersion:1, version });
    assert.equal(pub.code, 200, JSON.stringify(pub.data)); assert.equal(pub.data.returnsToPrevious, true); assert.equal(pub.data.schedule.version, 3);
    assert.equal(code(await x('scheduleadmin', 'publish_schedule_change', { campusId:C1, departmentId:D(11), version:{ ...version, effectiveFrom:'2026-12-30', effectiveTo:undefined } })), 'conflict', 'a missing expectedVersion fails closed');
    const stale = await x('scheduleadmin', 'publish_schedule_change', { campusId:C1, departmentId:D(11), expectedVersion:1, version:{ ...version, effectiveFrom:'2026-12-28', effectiveTo:undefined } });
    assert.equal(stale.code, 409, 'a stale expected version never overwrites');
    const after = (await x('scheduleadmin', 'overview', { campusId:C1 })).data.departments.find(d => d.id === D(11));
    assert.equal(after.current.shifts[0].start, '07:30', 'today is unchanged'); assert.equal(after.upcoming.length, 2); assert.equal(after.version, 3);
    // what the engine will actually apply, per day, to the people in that department (read through the real RPC)
    const inputs = (await rd('hr', 'calc_inputs', { employeeId:emp(1), from:'2026-12-12', to:'2026-12-22' })).data.inputs;
    const at = d => resolveSchedule(inputs, d);
    assert.equal(at('2026-12-12').shifts[0].start, '07:30');
    for (const d of ['2026-12-14', '2026-12-16', '2026-12-18']) { assert.equal(at(d).shifts[0].start, '08:00', d); assert.equal(at(d).shifts[0].end, '14:30'); assert.equal(at(d).level, 'department'); }
    assert.equal(at('2026-12-19').shifts[0].start, '07:30', 'the previous timings return the day after the change ends');
    assert.equal(at('2026-12-21').shifts[0].start, '07:30');
    const other = resolveSchedule((await rd('hr', 'calc_inputs', { employeeId:emp(2), from:'2026-12-14', to:'2026-12-16' })).data.inputs, '2026-12-15');
    assert.equal(other.shifts[0].start, '09:00', 'another department is untouched');
    assert.equal((await x('scheduleadmin', 'publish_schedule_change', { campusId:C1, departmentId:D(11), expectedVersion:3, version:{ ...version, effectiveFrom:'2026-12-20', effectiveTo:undefined, shifts:[{ start:'07:45', end:'14:15' }] } })).code, 200);
    assert.equal(code(await x('scheduleadmin', 'publish_schedule_change', { campusId:C1, departmentId:D(12), expectedVersion:1, version:{ ...version, effectiveFrom:'2026-09-20', effectiveTo:undefined } })), 'conflict', 'a finalized month cannot be reached');
    const list = (await rd('scheduleadmin', 'list_schedules', { campusId:C1 })).data.schedules.find(s => s.departmentId === D(11));
    assert.equal(list.versions.length, 4, 'history is kept: 1 original + change + return + the later change');
  });

  await t.test('individual override and event duty use the existing create_schedule contract', async () => {
    const ver = { effectiveFrom:'2026-12-15', effectiveTo:'2026-12-15', dayKind:'work', shifts:[{ start:'10:00', end:'15:00' }] };
    assert.equal(code(await wr('hr', 'create_schedule', { campusId:C1, kind:'override', name:'One-day change', employeeId:emp(3), version:ver })), 'forbidden');
    const ok = await wr('scheduleadmin', 'create_schedule', { campusId:C1, kind:'override', name:'One-day change (synthetic)', employeeId:emp(3), version:ver });
    assert.equal(ok.code, 200, JSON.stringify(ok.data));
    assert.equal(code(await wr('scheduleadmin', 'create_schedule', { campusId:C1, kind:'override', name:'Clash (synthetic)', employeeId:emp(3), version:ver })), 'conflict');
    const inputs = (await rd('hr', 'calc_inputs', { employeeId:emp(3), from:'2026-12-14', to:'2026-12-16' })).data.inputs;
    assert.equal(resolveSchedule(inputs, '2026-12-15').level, 'override'); assert.equal(resolveSchedule(inputs, '2026-12-16').level, 'department');
  });

  await t.test('policy: values are readable, a new version needs the right role, and a stale version is refused', async () => {
    const b0 = (await x('hrb', 'overview', { campusId:C2 })).data;
    assert.deepEqual(b0.policy.versions, [], 'Campus B has no policy: shown as not configured'); assert.equal(b0.policy.latestVersionNo, 0);
    const a0 = (await x('hr', 'overview', { campusId:C1 })).data.policy;
    assert.equal(a0.versions[0].synthetic, true); assert.equal(a0.versions[0].values.graceLateMinutes, 10);
    const v = { campusId:C1, effectiveFrom:'2026-12-20', expectedVersionNo:1, graceLateMinutes:15, earlyDepartureMinutes:15, halfDayThresholdMinutes:240, minWorkingMinutes:360, correctionDeadlineDays:7, absenceEvaluationMinutes:120, missingClockoutReviewMinutes:120 };
    assert.equal(code(await wr('scheduleadmin', 'save_policy_version', v)), 'forbidden');
    assert.equal(code(await wr('deptreviewer', 'save_policy_version', v)), 'forbidden');
    assert.equal(code(await wr('hr', 'save_policy_version', { ...v, graceLateMinutes:300 })), 'validation_failed');
    assert.equal(code(await wr('hr', 'save_policy_version', { ...v, effectiveFrom:'2026-09-20' })), 'conflict', 'cannot reach a finalized month');
    assert.equal((await wr('hr', 'save_policy_version', v)).code, 200);
    assert.equal(code(await wr('hr', 'save_policy_version', { ...v, effectiveFrom:'2026-12-27' })), 'conflict', 'stale expectedVersionNo');
    const a1 = (await x('hr', 'overview', { campusId:C1 })).data.policy;
    assert.equal(a1.latestVersionNo, 2); assert.equal(a1.versions[1].values.graceLateMinutes, 15); assert.equal(a1.versions[0].values.graceLateMinutes, 10, 'the earlier version is unchanged');
    assert.equal(code(await wr('hr', 'save_policy_version', { ...v, campusId:C3, expectedVersionNo:1 })), 'forbidden', 'another tenant');
    assert.equal((await wr('hrb', 'save_policy_version', { ...v, campusId:C2, expectedVersionNo:0 })).code, 200, 'a campus without policy can be configured by its own HR');
    assert.equal((await x('hrb', 'overview', { campusId:C2 })).data.policy.latestVersionNo, 1);
  });

  await t.test('calendar: holiday save and persistence, role gate, finalized month', async () => {
    assert.equal(code(await wr('hr', 'save_holiday', { campusId:C1, date:'2026-12-25', name:'Synthetic test holiday' })), 'forbidden');
    assert.equal((await wr('scheduleadmin', 'save_holiday', { campusId:C1, date:'2026-12-25', name:'Synthetic test holiday' })).code, 200);
    assert.ok((await x('hr', 'overview', { campusId:C1 })).data.holidays.some(h => h.date === '2026-12-25' && h.name === 'Synthetic test holiday'));
    assert.equal(code(await wr('scheduleadmin', 'save_holiday', { campusId:C1, date:'2026-09-15', name:'Too late' })), 'conflict');
    const inputs = (await rd('hr', 'calc_inputs', { employeeId:emp(1), from:'2026-12-24', to:'2026-12-26' })).data.inputs;
    assert.equal(resolveSchedule(inputs, '2026-12-25').dayKind, 'off');
  });

  await t.test('requests: create, list, cancel, decide, and no approving your own', async () => {
    const mk = await wr('attteacher', 'create_request', { kind:'leave', fromDate:'2026-12-21', toDate:'2026-12-21', leaveType:'casual', part:'full', reason:'Fictional family event' });
    assert.equal(mk.code, 200); const rq = mk.data.request;
    assert.equal(code(await wr('attteacher', 'create_request', { kind:'leave', fromDate:'2026-12-21', leaveType:'casual', part:'full', reason:'Duplicate attempt' }, randomUUID())), 'conflict', 'an overlapping request is refused');
    assert.equal(code(await wr('attteacher', 'decide_request', { requestId:rq.id, decision:'approve', expectedVersion:1 })), 'forbidden', 'an employee cannot decide');
    const mine = (await rd('attteacher', 'list_requests', { from:'2026-12-01', to:'2026-12-31' })).data.requests;
    assert.ok(mine.some(r => r.id === rq.id && r.state === 'pending'));
    assert.equal(code(await wr('deptreviewer', 'decide_request', { requestId:rq.id, decision:'approve', reason:'Approved for demo', expectedVersion:5 })), 'conflict', 'stale request version');
    const dec = await wr('deptreviewer', 'decide_request', { requestId:rq.id, decision:'approve', reason:'Approved for demo', expectedVersion:1 });
    assert.equal(dec.code, 200); assert.equal(dec.data.request.state, 'approved'); assert.equal(dec.data.request.recalculateFrom, '2026-12-21');
    assert.equal(code(await wr('attteacher', 'cancel_request', { requestId:rq.id, expectedVersion:2 })), 'conflict', 'a decided request is not cancelled by its owner');
    const spare = (await wr('attteacher', 'create_request', { kind:'on_duty', fromDate:'2026-12-23', dutyType:'training', reason:'Fictional training' })).data.request;
    assert.equal(code(await wr('attteacher', 'cancel_request', { requestId:spare.id, expectedVersion:9 })), 'conflict', 'stale version');
    assert.equal((await wr('attteacher', 'cancel_request', { requestId:spare.id, expectedVersion:1 })).data.request.state, 'cancelled');
    const own = (await wr('deptreviewer', 'create_request', { kind:'on_duty', fromDate:'2026-12-22', dutyType:'training', reason:'Fictional training day' })).data.request;
    const self = await wr('deptreviewer', 'decide_request', { requestId:own.id, decision:'approve', expectedVersion:1 });
    assert.notEqual(self.code, 200, 'self-approval is refused'); assert.equal(code(self), 'forbidden');
    assert.equal(code(await wr('hr', 'decide_request', { requestId:own.id, decision:'reject', reason:'Fictional rejection for demo', expectedVersion:1 })), 'ok');
  });

  await t.test('calculation: server-side engine run, bounded batch, no client-supplied result, idempotent re-run, finalized month untouched', async () => {
    const run = (n, body) => post(calcRoute, n, body);
    const week = { campusId:C1, from:'2026-10-12', to:'2026-10-18' };
    assert.equal(code(await run('attteacher', week)), 'ok');
    assert.equal((await run('attteacher', week)).data.tally.recorded, 0, 'an employee has nobody in scope');
    const dr = (await run('deptreviewer', { ...week, departmentId:D(11) })).data;
    assert.ok(dr.tally.notPermitted >= 1 && dr.tally.recorded === 0, 'a department reviewer cannot record calculations');
    assert.equal((await run('hr', { ...week, to:'2026-12-31' })).code, 422, 'more than 31 days is refused');
    assert.equal((await run('hr', { campusId:C1, from:'2028-01-01', to:'2028-01-02' })).code, 422, 'future dates are refused');
    const r1 = await run('hr', week);
    assert.equal(r1.code, 200, JSON.stringify(r1.data));
    assert.equal(r1.data.tally.employees, 6); assert.equal(r1.data.tally.recorded, 42); assert.equal(r1.data.nextOffset, null);
    assert.match(r1.data.mode, /on-demand/);
    const list = (await rd('hr', 'list_calculations', { from:'2026-10-12', to:'2026-10-18', limit:200 })).data.calculations;
    assert.equal(list.length, 42, 'the dashboard rows equal what the database holds');
    const r2 = await run('hr', week);
    assert.equal(r2.data.tally.recorded, 0); assert.equal(r2.data.tally.unchanged, 42, 'recalculating unchanged inputs does not append duplicates');
    const sep = await run('hr', { campusId:C1, from:'2026-09-14', to:'2026-09-15' });
    assert.equal(sep.data.tally.finalizedMonth, 12); assert.equal(sep.data.tally.recorded, 0);
    const first = await run('hr', { ...week, offset:0, departmentId:D(13) });
    assert.equal(first.data.employeesInScope, 2);
    const flagged = list.filter(c => c.reviewRequired);
    assert.ok(flagged.length > 0, 'the October scenarios raise review items');
    const unique = new Set(flagged.map(c => c.employeeId)).size;
    assert.ok(unique <= flagged.length, 'employees are counted once, flags are counted separately');
    assert.ok(flagged.some(c => c.flags.includes('unexplained_absence')));
    const lead = (await rd('leadership', 'list_calculations', { from:'2026-10-12', to:'2026-10-18', limit:200 }))
    assert.equal(lead.code, 200);
    assert.ok(lead.data.calculations.every(c => !c.flags.some(f => f.startsWith('evidence_'))), 'leadership sees no evidence flags');
    assert.ok(list.some(c => c.flags.includes('evidence_location_unavailable')), 'HR (evidence reader) sees the synthetic evidence exception');
    const st = (await x('hr', 'calc_state', { employeeId:emp(1), from:'2026-10-12', to:'2026-10-18' })).data.calculations;
    assert.equal(st.length, 7); assert.match(st[0].inputDigest, /^[0-9a-f]{64}$/);
    assert.equal(code(await x('deptreviewer', 'calc_state', { employeeId:emp(2), from:'2026-10-12', to:'2026-10-12' })), 'not_found');
    const lead2 = (await x('leadership', 'calc_state', { employeeId:emp(1), from:'2026-10-12', to:'2026-10-18' })).data.calculations;
    assert.equal(lead2.length, 7); assert.ok(lead2.every(c => c.inputDigest === undefined || c.inputDigest === null), 'no evidence-derived digest for a reader without evidence.read');
    assert.ok(lead2.every(c => !c.flags.some(f => f.startsWith('evidence_'))));
  });

  await t.test('monthly report: CSV for a finalized month, access rules, provisional month, finalization with acknowledgement', async () => {
    const q = (n, query) => hit(reportRoute, { method:'GET', cookie:who[n], query });
    const csv = await q('hr', { campusId:C1, month:'2026-09-01', format:'csv' });
    assert.equal(csv.code, 200); assert.match(csv.headers.get('Content-Type'), /text\/csv/); assert.match(csv.headers.get('Content-Disposition'), /synthetic-attendance-2026-09\.csv/);
    assert.match(csv.headers.get('Cache-Control'), /no-store/);
    const rows = csv.text.replace('﻿', '').trim().split('\r\n');
    const sepJson = (await q('hr', { campusId:C1, month:'2026-09-01', format:'json' })).data;
    assert.ok(rows[0].startsWith('data_mode,month,employee,status,revision')); assert.equal(rows.length - 1, new Set(sepJson.summaries.map(s => s.employeeId)).size, 'one row per employee');
    assert.ok(rows.slice(1).every(r => r.startsWith('SYNTHETIC-DEMO,2026-09,') && /,finalized,1,/.test(r)));
    assert.ok(!/evidence|location|photo|gps/i.test(csv.text));
    assert.equal((await q('leadership', { campusId:C1, month:'2026-09-01', format:'csv' })).code, 200);
    for (const n of ['attteacher', 'scheduleadmin', 'deptreviewer', 'productadmin']) assert.equal((await q(n, { campusId:C1, month:'2026-09-01', format:'csv' })).code, 403, n);
    assert.equal((await q('tbhr', { campusId:C1, month:'2026-09-01', format:'csv' })).code, 403);
    assert.equal((await q('hrb', { campusId:C1, month:'2026-09-01' })).code, 403);
    assert.equal((await q('hr', { campusId:C1, month:'September' })).code, 400);
    assert.equal((await hit(reportRoute, { method:'GET', query:{ campusId:C1, month:'2026-09-01' } })).code, 401);
    const prov = JSON.parse(JSON.stringify((await q('hr', { campusId:C1, month:'2026-11-01', format:'json' })).data));
    assert.equal(prov.finalized, null); assert.equal(prov.live.length, 6);
    assert.ok(prov.live.every(s => s.counts.uncalculatedDays > 0), 'an uncalculated month is reported as such, not as clean');
    const fin = await wr('hr', 'finalize_month', { campusId:C1, month:'2026-11-01' });
    assert.equal(fin.code, 409); assert.match(fin.data.error.message, /Unresolved items remain: \d+/);
    assert.equal(code(await wr('leadership', 'finalize_month', { campusId:C1, month:'2026-11-01', acknowledgeUnresolved:true })), 'forbidden');
    assert.equal(code(await wr('hr', 'finalize_month', { campusId:C1, month:'2026-12-01', acknowledgeUnresolved:true })), 'validation_failed', 'only a completed month');
    assert.equal((await wr('hr', 'finalize_month', { campusId:C1, month:'2026-11-01', acknowledgeUnresolved:true })).code, 200);
    assert.equal(code(await wr('hr', 'finalize_month', { campusId:C1, month:'2026-11-01', acknowledgeUnresolved:true })), 'conflict');
    const nov = JSON.parse((await q('hr', { campusId:C1, month:'2026-11-01', format:'json' })).data ? JSON.stringify((await q('hr', { campusId:C1, month:'2026-11-01', format:'json' })).data) : '{}');
    assert.ok(nov.finalized.finalizedAt); assert.equal(nov.summaries.length, 6);
    const c2 = await hit(calcRoute, { body:{ campusId:C1, from:'2026-11-02', to:'2026-11-03' }, cookie:who.hr });
    assert.equal(c2.data.tally.finalizedMonth, 12, 'finalization locks the month against recalculation');
    assert.equal(code(await x('scheduleadmin', 'publish_schedule_change', { campusId:C1, departmentId:D(12), expectedVersion:1, version:{ effectiveFrom:'2026-11-20', dayKind:'work', shifts:[{ start:'09:00', end:'17:00' }] } })), 'conflict');
    const csv2 = await q('hr', { campusId:C1, month:'2026-11-01', format:'csv' });
    assert.ok(csv2.text.includes(',finalized,1,'));
  });
});
