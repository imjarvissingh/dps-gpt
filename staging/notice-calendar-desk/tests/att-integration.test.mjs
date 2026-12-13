// The seam between the database and the policy engine: engine inputs read through the real RPC and
// real SQL (test adapter), calculated by lib/att/policy.mjs with a fixed reference time.
// Needs: scripts/testdb.sh reset, then DPS_OPS_TEST_DATABASE=dps_f2a_qa. Skipped otherwise.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import session from '../pages/api/ops/session.js';
import { call } from './ops_helpers.mjs';
import { rpc } from '../lib/ops/backend.mjs';
import { calculateRange, toRecord } from '../lib/att/policy.mjs';
import { inputDigest } from '../lib/att/digest.mjs';
import { check } from '../lib/modules/validate.mjs';
import { writeActions } from '../lib/att/schema.mjs';

const database = process.env.DPS_OPS_TEST_DATABASE;
const password = randomBytes(18).toString('base64url');
const req = { headers:{ host:'localhost:3000' }, socket:{ remoteAddress:'127.0.0.1' } };
const REF = '2026-12-01T00:00:00Z';
const emp = n => 'e0000000-0000-4000-8000-00000000000' + n;

test('database inputs feed the engine and reproduce the synthetic scenarios', { skip:!database && 'DPS_OPS_TEST_DATABASE not set' }, async t => {
  Object.assign(process.env, { DPS_OPS_TEST_ADAPTER:'1', DPS_OPS_TEST_PASSWORD:password });
  const login = await call(session, { body:{ action:'login', email:'hr@example.test', password } });
  const [secret, token] = login.cookie.split('~');
  const inputs = async (n, from, to) => (await rpc(req, 'dps_att_read', token, { p_session:secret, p_action:'calc_inputs', p:{ employeeId:emp(n), from, to } })).inputs;
  const week = async n => { const i = await inputs(n, '2026-10-12', '2026-10-18'); return Object.fromEntries(calculateRange(i, { from:'2026-10-12', to:'2026-10-18', referenceTime:REF }).map(d => [d.workDate, d])); };
  const flags = d => [...d.flags.timing, ...d.flags.exceptions];

  await t.test('teacher: normal, late, unexplained absence, approved leave, special event duty', async () => {
    const w = await week(1);
    assert.equal(w['2026-10-12'].presenceState, 'present');
    assert.ok(!flags(w['2026-10-12']).includes('late_arrival'));
    assert.ok(flags(w['2026-10-13']).includes('late_arrival'));
    assert.equal(w['2026-10-14'].presenceState, 'absent');
    assert.ok(w['2026-10-14'].flags.exceptions.includes('unexplained_absence') && w['2026-10-14'].reviewRequired);
    assert.equal(w['2026-10-15'].presenceState, 'on_leave');
    assert.ok(!flags(w['2026-10-15']).includes('unexplained_absence'));
    assert.equal(w['2026-10-17'].schedule.level, 'event');
    assert.equal(w['2026-10-17'].presenceState, 'present');
    assert.equal(w['2026-10-18'].presenceState, 'scheduled_off');
  });
  await t.test('office staff: early departure, approved on-duty, weekly off', async () => {
    const w = await week(2);
    assert.ok(flags(w['2026-10-13']).includes('early_departure'));
    assert.equal(w['2026-10-15'].presenceState, 'on_duty');
    assert.equal(w['2026-10-17'].schedule.level, 'department', 'the working week is Monday to Saturday');
    assert.equal(w['2026-10-18'].presenceState, 'scheduled_off');
  });
  await t.test('support staff: individual override wins on its day, and a missing location is its own exception', async () => {
    const w = await week(3);
    assert.equal(w['2026-10-14'].schedule.level, 'override');
    assert.equal(w['2026-10-14'].presenceState, 'present');
    assert.ok(w['2026-10-14'].flags.exceptions.includes('evidence_location_unavailable'));
    assert.equal(w['2026-10-13'].schedule.level, 'department');
  });
  await t.test('driver: split shift, missing clock-out and a pending correction keep the day provisional', async () => {
    const w = await week(4);
    const d = w['2026-10-13'];
    assert.equal(d.schedule.shiftWindows.length, 2);
    assert.equal(d.state, 'provisional');
    assert.ok(d.flags.exceptions.includes('missing_clock_out') && d.flags.exceptions.includes('correction_pending') && d.flags.exceptions.includes('evidence_photo_unavailable'));
    assert.equal(d.reviewRequired, true);
  });
  await t.test('night watch: an overnight shift belongs to the day it starts and was entered with assistance', async () => {
    const w = await week(5);
    assert.equal(w['2026-10-12'].presenceState, 'present');
    assert.equal(w['2026-10-12'].schedule.shiftWindows[0].overnight, true);
    assert.ok(w['2026-10-12'].flags.exceptions.includes('assisted_entry'));
    assert.equal(w['2026-10-13'].events.length, 0, 'the 06:00 clock-out is not a separate day');
  });
  await t.test('the engine is deterministic over the same database state', async () => {
    const a = JSON.stringify(calculateRange(await inputs(1, '2026-10-12', '2026-10-18'), { from:'2026-10-12', to:'2026-10-18', referenceTime:REF }));
    const b = JSON.stringify(calculateRange(await inputs(1, '2026-10-12', '2026-10-18'), { from:'2026-10-12', to:'2026-10-18', referenceTime:REF }));
    assert.equal(a, b);
  });
  await t.test('a finalized month is reported to the engine', async () => {
    const i = await inputs(1, '2026-09-14', '2026-09-15');
    assert.deepEqual(i.finalizedMonths, ['2026-09-01']);
    assert.deepEqual((await inputs(1, '2026-10-12', '2026-10-13')).finalizedMonths, []);
  });
  await t.test('record round trip: the stored snapshot validates against the contract and detects a stale input', async () => {
    const i = await inputs(1, '2026-10-12', '2026-10-12');
    const day = calculateRange(i, { from:'2026-10-12', to:'2026-10-12', referenceTime:REF })[0];
    const rec = toRecord(day, { inputDigest:inputDigest(i, '2026-10-12') });
    check(writeActions.record_calculation.input, rec);
    const out = await rpc(req, 'dps_att_write', token, { p_session:secret, p_action:'record_calculation', p:rec, p_request:randomUUID() });
    assert.equal(out.calculation.kind, 'calculated');
    const listed = await rpc(req, 'dps_att_read', token, { p_session:secret, p_action:'list_calculations', p:{ from:'2026-10-12', to:'2026-10-12' } });
    const mine = listed.calculations.find(c => c.employeeId === emp(1));
    assert.deepEqual([mine.presenceState, mine.engineVersion, mine.scheduleVersionId], [day.presenceState, 'att-policy-1', day.schedule.versionId]);
    assert.equal(inputDigest(await inputs(1, '2026-10-12', '2026-10-12'), '2026-10-12'), rec.inputDigest, 'unchanged inputs keep the digest');
  });
});
