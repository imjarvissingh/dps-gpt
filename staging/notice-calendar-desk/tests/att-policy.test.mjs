// Pure policy-engine tests: no database, no network, no clock. Covers the policy edge cases that are
// decidable without persistence. Cases that need the database (idempotent punches, finalized months,
// optimistic locking, authorization) are marked below and live in tests/att.sql and module-authz.test.mjs.
//
//  #  scenario                       where
//  1  normal departmental schedule   here           19 overnight shift               here
//  2  two departments differ         here           20 additional working hours      here
//  3  temporary dept-wide change     here           21 correction pending            here
//  4  individual override            here           22 approved correction           here
//  5  conflicting overrides          here + att.sql 23 rejected correction           here
//  6  late within grace              here           24 retrospective schedule change att.sql
//  7  late beyond grace              here           25 month boundary                here
//  8  early departure                here           26 IST calendar boundary         here
//  9  missing clock-in               here           27 synthetic GPS unavailable     here
// 10  missing clock-out              here           28 synthetic photo unavailable   here
// 11  duplicate clock-in             here + att.sql 29 connectivity retry            att.sql (idempotency key)
// 12  duplicate clock-out            here + att.sql 30 cross-department access       att.sql + module-authz
// 13  approved full-day leave        here           31 assisted entry                att.sql
// 14  approved partial-day leave     here           32 monthly reconciliation        att.sql
// 15  approved off-campus duty       here           33 finalized-record correction   att.sql
// 16  holiday                        here           34 shared-device logout          module-authz
// 17  weekly off                     here           35 simultaneous schedule edits   att.sql
// 18  special event schedule         here
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { calculateRange, resolveSchedule, assignEvents, istDate, istInstant, isoWeekday, monthOf, addDays, toRecord, ENGINE_VERSION } from '../lib/att/policy.mjs';
import { inputDigest } from '../lib/att/digest.mjs';

const E = 'emp-1', C = 'campus-1', D = 'dept-teach', D2 = 'dept-admin';
const POL = { id:'pol-1', campusId:C, versionNo:1, effectiveFrom:'2026-01-01', synthetic:true,
  params:{ graceLateMinutes:10, earlyDepartureMinutes:15, halfDayThresholdMinutes:240, minWorkingMinutes:360, correctionDeadlineDays:7, absenceEvaluationMinutes:120, missingClockoutReviewMinutes:120 } };
let n = 0;
const sched = o => ({ definitionId:'def-' + (++n), versionId:'ver-' + n, versionNo:1, level:'department', campusId:C, departmentId:D, employeeId:null,
  effectiveFrom:'2026-01-01', effectiveTo:null, weekdays:[1,2,3,4,5], dayKind:'work', shifts:[{ start:'07:30', end:'14:00' }], params:{}, ...o });
const inputs = (o = {}) => ({ employee:{ id:E }, assignments:[{ campusId:C, departmentId:D, effectiveFrom:'2026-01-01', effectiveTo:null }],
  schedules:[sched({ level:'department' })], holidays:[], policies:[POL], events:[], requests:[], ...o });
const ev = (id, type, local, o = {}) => ({ id, type, at:local + '+05:30', istDate:local.slice(0, 10), source:'self', evidence:'simulated_available', ...o });
const REF = '2026-12-01T00:00:00Z';
const day = (i, date, referenceTime = REF) => calculateRange(i, { from:date, to:date, referenceTime })[0];
const MON = '2026-10-12', TUE = '2026-10-13', SAT = '2026-10-17', SUN = '2026-10-18';

test('purity: the engine imports nothing and reads no clock or environment', () => {
  const src = readFileSync(new URL('../lib/att/policy.mjs', import.meta.url), 'utf8').replace(/\/\/.*$/gm, '');
  assert.doesNotMatch(src, /^\s*import\s/m);
  assert.doesNotMatch(src, /Date\.now|new Date\(\)|process\.|Math\.random|fetch\(/);
  assert.throws(() => calculateRange(inputs(), { from:MON, to:MON }), /explicit UTC offset/, 'a reference time is mandatory');
});

test('#1 normal departmental schedule resolves level 4 and is present with no exceptions', () => {
  const r = day(inputs({ events:[ev('a', 'clock_in', MON + 'T07:28'), ev('b', 'clock_out', MON + 'T14:05')] }), MON);
  assert.equal(r.schedule.level, 'department');
  assert.equal(r.presenceState, 'present');
  assert.deepEqual(r.flags.exceptions, []);
  assert.equal(r.reviewRequired, false);
  assert.equal(r.state, 'complete');
  assert.deepEqual([r.durations.scheduledMinutes, r.durations.recordedMinutes, r.durations.lateMinutes], [390, 397, 0]);
});

test('#2 two departments with different timings resolve independently', () => {
  const sd = [sched({ departmentId:D }), sched({ departmentId:D2, shifts:[{ start:'09:00', end:'17:00' }] })];
  const a = resolveSchedule(inputs({ schedules:sd }), MON);
  const b = resolveSchedule(inputs({ schedules:sd, assignments:[{ campusId:C, departmentId:D2, effectiveFrom:'2026-01-01' }] }), MON);
  assert.equal(a.shifts[0].start, '07:30');
  assert.equal(b.shifts[0].start, '09:00');
});

test('#3 and #21 a temporary department-wide change applies from its date; earlier dates stay pinned to the old version', () => {
  const v1 = sched({ definitionId:'dept-sched', versionId:'v1', versionNo:1 });
  const v2 = sched({ definitionId:'dept-sched', versionId:'v2', versionNo:2, effectiveFrom:'2026-10-19', shifts:[{ start:'08:30', end:'15:00' }] });
  const i = inputs({ schedules:[v1, v2] });
  assert.deepEqual([resolveSchedule(i, '2026-10-16').versionId, resolveSchedule(i, '2026-10-19').versionId], ['v1', 'v2']);
  assert.equal(day(i, '2026-10-16').policy.id, 'pol-1');
  assert.equal(day(i, '2026-10-16').schedule.versionId, 'v1');
});

test('#4 an individual override beats every lower level', () => {
  const ov = sched({ level:'override', departmentId:null, employeeId:E, effectiveFrom:MON, effectiveTo:MON, weekdays:null, shifts:[{ start:'10:00', end:'16:00' }] });
  const emp = sched({ level:'employee', departmentId:null, employeeId:E, shifts:[{ start:'11:00', end:'12:00' }] });
  const def = sched({ level:'default', departmentId:null, shifts:[{ start:'08:00', end:'15:00' }] });
  const i = inputs({ schedules:[sched({}), emp, def, ov] });
  assert.equal(resolveSchedule(i, MON).level, 'override');
  assert.equal(resolveSchedule(i, TUE).level, 'employee');
});

test('all five precedence levels resolve in order', () => {
  const mk = level => sched({ level, departmentId:level === 'department' ? D : null, employeeId:level === 'employee' || level === 'override' ? E : null, weekdays:null,
    effectiveFrom:'2026-10-12', effectiveTo:level === 'override' || level === 'event' ? '2026-10-12' : null });
  const all = LEVELS5.map(mk);
  const seen = [];
  for (let k = 0; k < 5; k++) { seen.push(resolveSchedule(inputs({ schedules:all.slice(k) }), MON).level); }
  assert.deepEqual(seen, ['override', 'event', 'employee', 'department', 'default']);
});
const LEVELS5 = ['override', 'event', 'employee', 'department', 'default'];

test('#18 a special event schedule overrides a normal weekly off for assigned staff', () => {
  const def = sched({ level:'default', departmentId:null, weekdays:[6], dayKind:'off', shifts:[] });
  const evt = sched({ level:'event', departmentId:null, effectiveFrom:SAT, effectiveTo:SAT, weekdays:null, shifts:[{ start:'09:00', end:'13:00' }] });
  const i = inputs({ schedules:[def, evt], events:[ev('a', 'clock_in', SAT + 'T08:55'), ev('b', 'clock_out', SAT + 'T13:10')] });
  const r = day(i, SAT);
  assert.equal(r.schedule.level, 'event');
  assert.equal(r.presenceState, 'present');
  assert.equal(r.durations.scheduledMinutes, 240);
  assert.equal(day(inputs({ schedules:[def] }), SAT).presenceState, 'scheduled_off');
});

test('#5 same-level overlap is a conflict naming both candidates; it is never silently resolved', () => {
  const a = sched({ definitionId:'dept-a', versionId:'va' }), b = sched({ definitionId:'dept-b', versionId:'vb', shifts:[{ start:'09:00', end:'17:00' }] });
  const i = inputs({ schedules:[a, b], events:[ev('a', 'clock_in', MON + 'T08:00')] });
  const res = resolveSchedule(i, MON);
  assert.equal(res.outcome, 'conflict');
  assert.deepEqual(res.conflicts.map(c => c.versionId), ['va', 'vb']);
  const r = day(i, MON);
  assert.equal(r.presenceState, 'unresolved');
  assert.ok(r.flags.exceptions.includes('schedule_conflict'));
  assert.equal(r.reviewRequired, true);
  assert.equal(r.durations.recordedMinutes, 0, 'no timing is computed against a guessed schedule');
});

test('effective-date boundaries: from is inclusive, to is inclusive, the day after falls back', () => {
  const ov = sched({ level:'override', departmentId:null, employeeId:E, effectiveFrom:'2026-10-13', effectiveTo:'2026-10-14', weekdays:null, shifts:[{ start:'10:00', end:'16:00' }] });
  const i = inputs({ schedules:[sched({}), ov] });
  assert.deepEqual(['2026-10-12', '2026-10-13', '2026-10-14', '2026-10-15'].map(d => resolveSchedule(i, d).level), ['department', 'override', 'override', 'department']);
});

test('assignment boundaries: no assignment means no schedule and no obligation', () => {
  const i = inputs({ assignments:[{ campusId:C, departmentId:D, effectiveFrom:'2026-10-13', effectiveTo:'2026-10-14' }] });
  assert.equal(resolveSchedule(i, MON).outcome, 'not_assigned');
  const r = day(i, MON);
  assert.equal(r.presenceState, 'scheduled_off');
  assert.equal(r.reviewRequired, false);
  assert.equal(day(i, '2026-10-14').schedule.outcome, 'resolved');
});

test('#6 and #7 late arrival: within grace is not late; beyond grace is', () => {
  const at = t => day(inputs({ events:[ev('a', 'clock_in', MON + 'T' + t), ev('b', 'clock_out', MON + 'T14:00')] }), MON);
  const within = at('07:40'), beyond = at('07:41');
  assert.ok(within.flags.timing.includes('within_grace') && !within.flags.timing.includes('late_arrival'));
  assert.ok(beyond.flags.timing.includes('late_arrival') && !beyond.flags.timing.includes('within_grace'));
  assert.equal(beyond.lateMinutes ?? beyond.durations.lateMinutes, 11);
  assert.equal(beyond.presenceState, 'present');
  assert.ok(!at('07:30').flags.timing.includes('within_grace'));
});

test('#8 early departure uses the configured allowance', () => {
  const out = t => day(inputs({ events:[ev('a', 'clock_in', MON + 'T07:30'), ev('b', 'clock_out', MON + 'T' + t)] }), MON);
  assert.ok(out('13:44').flags.timing.includes('early_departure'));
  assert.ok(!out('13:45').flags.timing.includes('early_departure'));
});

test('#9 missing clock-in: a lone clock-out is an exception, not an absence', () => {
  const r = day(inputs({ events:[ev('b', 'clock_out', MON + 'T14:00')] }), MON);
  assert.equal(r.presenceState, 'present');
  assert.ok(r.flags.exceptions.includes('missing_clock_in'));
  assert.equal(r.reviewRequired, true);
  assert.equal(r.durations.recordedMinutes, 0);
});

test('#10 missing clock-out waits for the shift end and the review window', () => {
  const i = inputs({ events:[ev('a', 'clock_in', MON + 'T07:30')] });
  const at = utc => day(i, MON, utc);
  assert.ok(at('2026-10-12T07:00:00Z').flags.timing.includes('open_shift'));            // 12:30 IST, before the shift ends
  assert.ok(at('2026-10-12T09:00:00Z').flags.timing.includes('open_shift'));            // 14:30 IST, inside the 120 minute window
  assert.ok(!at('2026-10-12T09:00:00Z').flags.exceptions.includes('missing_clock_out'));
  const late = at('2026-10-12T10:31:00Z');                                              // 16:01 IST
  assert.ok(late.flags.exceptions.includes('missing_clock_out'));
  assert.equal(late.state, 'provisional');
  assert.equal(late.presenceState, 'present');
});

test('#11 and #12 duplicate punches are ignored deterministically and flagged as information only', () => {
  const r = day(inputs({ events:[ev('a', 'clock_in', MON + 'T07:30'), ev('b', 'clock_in', MON + 'T07:31'), ev('c', 'clock_out', MON + 'T14:00'), ev('d', 'clock_out', MON + 'T14:01')] }), MON);
  assert.ok(r.flags.exceptions.includes('duplicate_events_ignored'));
  assert.equal(r.durations.recordedMinutes, 390);
  assert.equal(r.reviewRequired, false);
});

test('#13 approved full-day leave reconciles the day and is never an unexplained absence', () => {
  const q = { id:'l1', kind:'leave', state:'approved', fromDate:MON, toDate:MON, leaveType:'casual', part:'full' };
  const r = day(inputs({ requests:[q] }), MON);
  assert.equal(r.presenceState, 'on_leave');
  assert.ok(!r.flags.exceptions.includes('unexplained_absence'));
  assert.equal(r.durations.approvedAbsenceMinutes, 390);
  assert.equal(r.leave.leaveType, 'casual');
});

test('#14 partial-day leave: contract for a single shift; a split shift is explicitly unsupported', () => {
  const q = { id:'l2', kind:'leave', state:'approved', fromDate:MON, toDate:MON, leaveType:'casual', part:'first_half', partMinutes:120 };
  const r = day(inputs({ requests:[q], events:[ev('a', 'clock_in', MON + 'T09:35'), ev('b', 'clock_out', MON + 'T14:00')] }), MON);
  assert.deepEqual([r.durations.scheduledMinutes, r.durations.approvedAbsenceMinutes], [270, 120]);
  assert.ok(r.flags.timing.includes('partial_leave') && r.flags.timing.includes('within_grace'), 'lateness is measured from the adjusted start');
  const split = day(inputs({ requests:[q], schedules:[sched({ shifts:[{ start:'06:00', end:'09:00' }, { start:'13:00', end:'16:00' }] })] }), MON);
  assert.equal(split.presenceState, 'unresolved');
  assert.deepEqual(split.unsupported, ['partial_leave_on_split_shift']);
});

test('#15 approved off-campus duty is on_duty with its authority recorded, never absent', () => {
  const r = day(inputs({ requests:[{ id:'d1', kind:'on_duty', state:'approved', fromDate:MON, toDate:MON, dutyType:'training' }] }), MON);
  assert.equal(r.presenceState, 'on_duty');
  assert.equal(r.onDuty.dutyType, 'training');
});

test('#16 a holiday removes the obligation unless an override or event says otherwise', () => {
  const h = [{ campusId:C, date:MON, name:'SYNTHETIC holiday' }];
  assert.equal(day(inputs({ holidays:h }), MON).presenceState, 'scheduled_off');
  const worked = day(inputs({ holidays:h, events:[ev('a', 'clock_in', MON + 'T08:00'), ev('b', 'clock_out', MON + 'T10:00')] }), MON);
  assert.ok(worked.flags.timing.includes('work_on_off_day') && worked.flags.timing.includes('holiday'));
  assert.equal(worked.durations.additionalMinutes, 120);
  const ev1 = sched({ level:'event', departmentId:null, effectiveFrom:MON, effectiveTo:MON, weekdays:null });
  assert.equal(resolveSchedule(inputs({ holidays:h, schedules:[sched({}), ev1] }), MON).dayKind, 'work');
});

test('#17 weekly off sets no obligation; work on it records additional hours', () => {
  const off = sched({ level:'default', departmentId:null, weekdays:[7], dayKind:'off', shifts:[] });
  assert.equal(isoWeekday(SUN), 7);
  assert.equal(day(inputs({ schedules:[off] }), SUN).presenceState, 'scheduled_off');
  const r = day(inputs({ schedules:[off], events:[ev('a', 'clock_in', SUN + 'T09:00'), ev('b', 'clock_out', SUN + 'T12:00')] }), SUN);
  assert.deepEqual([r.presenceState, r.durations.additionalMinutes], ['present', 180]);
});

test('no schedule at all is an explicit outcome, not an invented default', () => {
  const r = day(inputs({ schedules:[] }), MON);
  assert.equal(r.schedule.outcome, 'no_schedule');
  assert.equal(r.presenceState, 'unresolved');
  assert.ok(r.flags.exceptions.includes('no_schedule') && r.reviewRequired);
});

test('#19 an overnight shift is anchored to its start date and is not closed at midnight', () => {
  const night = sched({ level:'employee', departmentId:null, employeeId:E, weekdays:null, shifts:[{ start:'22:00', end:'06:00' }] });
  const i = inputs({ schedules:[night], events:[ev('a', 'clock_in', MON + 'T22:01'), ev('b', 'clock_out', TUE + 'T06:03', { istDate:TUE })] });
  const [mon, tue] = calculateRange(i, { from:MON, to:TUE, referenceTime:REF });
  assert.equal(mon.presenceState, 'present');
  assert.equal(mon.durations.recordedMinutes, 482);
  assert.equal(mon.durations.scheduledMinutes, 480);
  assert.ok(mon.schedule.shiftWindows[0].overnight);
  assert.equal(mon.flags.exceptions.includes('missing_clock_out'), false);
  assert.equal(tue.events.length, 0, 'the morning punch belongs to the shift that started on Monday');
  assert.equal(tue.durations.recordedMinutes, 0);
});

test('split shifts pair punches per shift instead of first-in to last-out', () => {
  const split = sched({ shifts:[{ start:'06:00', end:'09:00' }, { start:'13:00', end:'16:00' }] });
  const i = inputs({ schedules:[split], events:[ev('a', 'clock_in', MON + 'T06:01'), ev('b', 'clock_out', MON + 'T09:00'), ev('c', 'clock_in', MON + 'T13:02'), ev('d', 'clock_out', MON + 'T16:00')] });
  const r = day(i, MON);
  assert.deepEqual([r.durations.scheduledMinutes, r.durations.recordedMinutes, r.intervals.length], [360, 357, 2]);
  assert.equal(r.reviewRequired, false);
  const gap = day(inputs({ schedules:[split], events:[ev('a', 'clock_in', MON + 'T06:01'), ev('d', 'clock_out', MON + 'T16:00')] }), MON);
  assert.ok(gap.flags.exceptions.includes('split_shift_unmatched'), 'a single long interval across two shifts is flagged for review');
});

test('an approved break is deducted once from a single punched interval', () => {
  const r = day(inputs({ schedules:[sched({ shifts:[{ start:'09:00', end:'17:00', breakMinutes:30 }] })], events:[ev('a', 'clock_in', MON + 'T09:00'), ev('b', 'clock_out', MON + 'T17:00')] }), MON);
  assert.deepEqual([r.durations.scheduledMinutes, r.durations.recordedMinutes, r.durations.additionalMinutes], [450, 450, 0]);
});

test('unsupported shift patterns are reported, never calculated misleadingly', () => {
  const three = sched({ shifts:[{ start:'06:00', end:'08:00' }, { start:'09:00', end:'11:00' }, { start:'12:00', end:'14:00' }] });
  const r = day(inputs({ schedules:[three], events:[ev('a', 'clock_in', MON + 'T06:00')] }), MON);
  assert.equal(r.presenceState, 'unresolved');
  assert.deepEqual(r.unsupported, ['more_than_two_shifts']);
  assert.equal(r.reviewRequired, true);
});

test('#20 additional working hours are minutes only: no overtime pay, entitlement or balance is invented', () => {
  const r = day(inputs({ events:[ev('a', 'clock_in', MON + 'T07:30'), ev('b', 'clock_out', MON + 'T16:00')] }), MON);
  assert.equal(r.durations.additionalMinutes, 120);
  assert.doesNotMatch(JSON.stringify(r), /overtime|compensat|salary|deduct|balance|penalt/i);
});

test('#21 a pending correction leaves the original events and marks the day provisional and reviewable', () => {
  const q = { id:'c1', kind:'correction', state:'pending', fromDate:MON, toDate:MON, correctionEventType:'clock_out', proposedAt:MON + 'T14:00+05:30' };
  const r = day(inputs({ requests:[q], events:[ev('a', 'clock_in', MON + 'T07:30')] }), '2026-10-12', '2026-10-12T10:00:00Z');
  assert.ok(r.flags.exceptions.includes('correction_pending'));
  assert.equal(r.state, 'provisional');
  assert.equal(r.reviewRequired, true);
  assert.equal(r.events.length, 1, 'a pending correction adds no event');
});

test('#22 an approved correction applies as a clearly marked virtual event and the original input is untouched', () => {
  const q = { id:'c2', kind:'correction', state:'approved', fromDate:MON, toDate:MON, correctionEventType:'clock_out', proposedAt:MON + 'T14:00+05:30' };
  const i = inputs({ requests:[q], events:[ev('a', 'clock_in', MON + 'T07:30')] });
  const before = JSON.stringify(i);
  const r = day(i, MON);
  assert.equal(JSON.stringify(i), before, 'inputs are never mutated');
  assert.deepEqual([r.durations.recordedMinutes, r.flags.exceptions.includes('missing_clock_out')], [390, false]);
  assert.ok(r.flags.exceptions.includes('correction_applied'));
  assert.equal(r.events.find(e => e.correction).id, 'correction:c2');
  assert.equal(r.reviewRequired, false, 'an applied correction is information, not an open item');
});

test('#23 a rejected correction changes nothing', () => {
  const q = { id:'c3', kind:'correction', state:'rejected', fromDate:MON, toDate:MON, correctionEventType:'clock_out', proposedAt:MON + 'T14:00+05:30' };
  const shared = [sched({})];
  const withQ = day(inputs({ schedules:shared, requests:[q], events:[ev('a', 'clock_in', MON + 'T07:30')] }), MON);
  const without = day(inputs({ schedules:shared, events:[ev('a', 'clock_in', MON + 'T07:30')] }), MON);
  assert.deepEqual(withQ, without);
});

test('an approved request never changes a different day, and a pending leave does not grant leave', () => {
  const q = { id:'l3', kind:'leave', state:'pending', fromDate:MON, toDate:MON, leaveType:'sick', part:'full' };
  const r = day(inputs({ requests:[q] }), MON);
  assert.equal(r.presenceState, 'pending', 'absence is deferred while a request awaits a decision');
  assert.ok(r.flags.exceptions.includes('request_pending'));
  assert.equal(r.leave, null);
  assert.equal(day(inputs({ requests:[{ ...q, state:'approved' }] }), TUE).presenceState, 'absent');
});

test('absence is only declared after the configured evaluation threshold', () => {
  const at = utc => day(inputs(), MON, utc);
  assert.equal(at('2026-10-12T02:00:00Z').presenceState, 'pending');   // 07:30 IST, the shift has just begun
  assert.equal(at('2026-10-12T03:59:00Z').presenceState, 'pending');   // 09:29 IST, inside the 120 minute threshold
  const gone = at('2026-10-12T04:00:00Z');                             // 09:30 IST
  assert.equal(gone.presenceState, 'absent');
  assert.ok(gone.flags.exceptions.includes('unexplained_absence') && gone.reviewRequired);
});

test('unknown policy values are reported as configuration required and never guessed', () => {
  const blank = { ...POL, params:{} };
  const late = day(inputs({ policies:[blank], events:[ev('a', 'clock_in', MON + 'T09:00'), ev('b', 'clock_out', MON + 'T14:00')] }), MON);
  assert.equal(late.durations.lateMinutes, 90, 'the fact is still reported');
  assert.ok(!late.flags.timing.includes('late_arrival') && !late.flags.timing.includes('within_grace'), 'but no judgement is invented');
  assert.ok(late.configurationRequired.includes('graceLateMinutes'));
  assert.equal(late.reviewRequired, true);
  const none = day(inputs({ policies:[] }), MON, '2026-10-12T20:00:00Z');
  assert.equal(none.presenceState, 'pending', 'no absence threshold means no absence is ever declared');
  assert.deepEqual(none.configurationRequired, ['absenceEvaluationMinutes']);
  const clean = day(inputs({ events:[ev('a', 'clock_in', MON + 'T07:30'), ev('b', 'clock_out', MON + 'T14:00')] }), MON);
  assert.deepEqual(clean.configurationRequired, [], 'a threshold is requested only when its check runs');
});

test('a schedule version parameter overrides the campus policy', () => {
  const strict = sched({ params:{ graceLateMinutes:0 } });
  const r = day(inputs({ schedules:[strict], events:[ev('a', 'clock_in', MON + 'T07:35'), ev('b', 'clock_out', MON + 'T14:00')] }), MON);
  assert.ok(r.flags.timing.includes('late_arrival'));
});

test('#25 and #26 IST decides the date and the month, not UTC', () => {
  assert.equal(istDate(Date.parse('2026-10-31T18:29:59Z')), '2026-10-31');
  assert.equal(istDate(Date.parse('2026-10-31T18:30:00Z')), '2026-11-01');
  assert.equal(istInstant('2026-11-01', '00:00'), Date.parse('2026-10-31T18:30:00Z'));
  assert.equal(monthOf('2026-11-01'), '2026-11-01');
  const i = inputs({ schedules:[sched({ weekdays:null })], events:[ev('a', 'clock_in', '2026-11-01T00:10', { istDate:'2026-11-01' }), ev('b', 'clock_out', '2026-11-01T01:00', { istDate:'2026-11-01' })] });
  const r = day(i, '2026-11-01');
  assert.equal(r.month, '2026-11-01');
  assert.equal(r.events.length, 2);
  assert.equal(day(i, '2026-10-31').events.length, 0);
  assert.equal(addDays('2026-10-31', 1), '2026-11-01');
  assert.equal(addDays('2028-02-28', 1), '2028-02-29');
  assert.throws(() => addDays('2026-02-30', 1), /not a calendar date/);
});

test('#27 and #28 missing synthetic evidence is its own exception and never changes presence', () => {
  for (const [evidence, flag] of [['simulated_location_unavailable', 'evidence_location_unavailable'], ['simulated_photo_unavailable', 'evidence_photo_unavailable'], ['simulated_needs_review', 'evidence_needs_review']]) {
    const r = day(inputs({ events:[ev('a', 'clock_in', MON + 'T07:30', { evidence }), ev('b', 'clock_out', MON + 'T14:00')] }), MON);
    assert.equal(r.presenceState, 'present');
    assert.ok(r.flags.exceptions.includes(flag));
    assert.equal(r.reviewRequired, true);
    assert.equal(r.durations.recordedMinutes, 390);
  }
});

test('assisted entry is recorded as information', () => {
  const r = day(inputs({ events:[ev('a', 'clock_in', MON + 'T07:30', { source:'assisted' }), ev('b', 'clock_out', MON + 'T14:00', { source:'assisted' })] }), MON);
  assert.ok(r.flags.exceptions.includes('assisted_entry'));
  assert.equal(r.reviewRequired, false);
});

test('determinism: identical inputs give identical output, and recalculation is a plain re-run', () => {
  const i = inputs({ events:[ev('a', 'clock_in', MON + 'T07:52'), ev('b', 'clock_out', MON + 'T14:00')] });
  const a = JSON.stringify(calculateRange(i, { from:MON, to:SAT, referenceTime:REF }));
  const b = JSON.stringify(calculateRange(structuredClone(i), { from:MON, to:SAT, referenceTime:REF }));
  assert.equal(a, b);
  const frozen = structuredClone(i);
  const deep = o => { Object.values(o).forEach(v => v && typeof v === 'object' && deep(v)); return Object.freeze(o); };
  assert.doesNotThrow(() => calculateRange(deep(frozen), { from:MON, to:SAT, referenceTime:REF }));
  const events = assignEvents(i, MON, SAT);
  assert.equal(events.byDate.get(MON).length, 2);
});

test('the persisted record carries the schedule version, policy version and a stable digest', () => {
  const i = inputs({ events:[ev('a', 'clock_in', MON + 'T07:30'), ev('b', 'clock_out', MON + 'T14:00')] });
  const r = day(i, MON);
  const d = inputDigest(i, MON);
  assert.match(d, /^[0-9a-f]{64}$/);
  const rec = toRecord(r, { inputDigest:d });
  assert.deepEqual([rec.scheduleVersionId, rec.policyVersionId, rec.engineVersion], [i.schedules[0].versionId, 'pol-1', ENGINE_VERSION]);
  assert.equal(inputDigest(structuredClone(i), MON), d);
  i.events.push(ev('c', 'clock_in', MON + 'T15:00'));
  assert.notEqual(inputDigest(i, MON), d, 'a new punch makes a stored calculation detectably stale');
});
