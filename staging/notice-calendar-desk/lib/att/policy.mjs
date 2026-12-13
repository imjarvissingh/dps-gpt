// Deterministic attendance policy engine (F6-B). FROZEN after F6-B: F6-C calls it, never edits it.
//
// Pure functions only: no I/O, no clock, no database, no HTTP, no UI. The caller passes the explicit
// calculation reference time, so the same inputs always give the same result (recalculation after a
// correction or schedule amendment is just a second call).
//
// Input contract: the JSON built by SQL function dps_att.engine_inputs (see contracts/att-api.schema.json).
// Time: Asia/Kolkata has no daylight saving, so fixed +05:30 arithmetic is exact. A "work date" is the IST
// date on which the shift STARTS, so an overnight shift belongs to the day it begins.
// Unknown institutional values are never replaced by invented defaults: a missing threshold yields a
// `configurationRequired` entry and the dependent check is skipped, not guessed.

export const ENGINE_VERSION = 'att-policy-1';
// Highest precedence first (docs/f6/ATTENDANCE-POLICY.md section 2).
export const LEVELS = ['override', 'event', 'employee', 'department', 'default'];
// Technical (not institutional) bound used only to associate a punch with the nearest shift window.
export const PUNCH_ASSOCIATION_HOURS = 12;

const MIN = 60000, DAY = 86400000, IST = 330 * MIN;
const DATE = /^\d{4}-\d{2}-\d{2}$/;

// ---- calendar and time helpers (IST) ----
const dayNum = d => {
  if (!DATE.test(d)) throw new RangeError('date must be YYYY-MM-DD');
  const [y, m, dd] = d.split('-').map(Number);
  const n = Date.UTC(y, m - 1, dd) / DAY;
  if (fmt(n) !== d) throw new RangeError('not a calendar date: ' + d);
  return n;
};
const fmt = n => new Date(n * DAY).toISOString().slice(0, 10);
export const addDays = (d, n) => fmt(dayNum(d) + n);
export const isoWeekday = d => (((dayNum(d) + 3) % 7) + 7) % 7 + 1;   // 1 = Monday ... 7 = Sunday
export const monthOf = d => (dayNum(d), d.slice(0, 7) + '-01');
export const istDate = ms => fmt(Math.floor((ms + IST) / DAY));
export const istInstant = (d, hhmm) => { const [h, m] = hhmm.split(':').map(Number); return dayNum(d) * DAY + (h * 60 + m) * MIN - IST; };
const iso = ms => new Date(ms).toISOString();
export function toMs(t) {
  if (typeof t === 'number' && Number.isFinite(t)) return t;
  const ms = typeof t === 'string' && /(Z|[+-]\d\d(:?\d\d)?)$/.test(t) ? Date.parse(t) : NaN;
  if (Number.isNaN(ms)) throw new RangeError('an instant needs an explicit UTC offset');
  return ms;
}
const range = (from, to) => { const out = []; for (let n = dayNum(from); n <= dayNum(to); n++) out.push(fmt(n)); return out; };

// ---- shift windows ----
export function shiftWindows(workDate, shifts) {
  return (shifts ?? []).map(s => {
    const start = istInstant(workDate, s.start);
    let end = istInstant(workDate, s.end);
    const overnight = end <= start;
    if (overnight) end += DAY;
    const breakMinutes = s.breakMinutes ?? 0;
    return { start, end, overnight, breakMinutes, minutes: Math.floor((end - start) / MIN) - breakMinutes };
  }).sort((a, b) => a.start - b.start);
}
const unsupportedPattern = ws => {
  if (ws.length > 2) return 'more_than_two_shifts';
  if (ws.some(w => w.minutes <= 0)) return 'break_longer_than_shift';
  if (ws.length === 2 && ws[1].start < ws[0].end) return 'overlapping_shifts';
  return null;
};

// ---- schedule resolution: five-level precedence, explicit outcomes ----
export function resolveSchedule(inputs, workDate) {
  const asg = (inputs.assignments ?? []).find(a => a.effectiveFrom <= workDate && (!a.effectiveTo || a.effectiveTo >= workDate));
  if (!asg) return { outcome: 'not_assigned', workDate, dayKind: null, conflicts: [] };
  const holiday = (inputs.holidays ?? []).find(h => h.campusId === asg.campusId && h.date === workDate) ?? null;
  const weekday = isoWeekday(workDate);
  // History pinning: each definition contributes the latest version that started on or before the date.
  const latest = new Map();
  for (const s of inputs.schedules ?? []) {
    if (s.campusId !== asg.campusId || s.effectiveFrom > workDate) continue;
    if (s.level === 'department' && s.departmentId !== asg.departmentId) continue;
    if ((s.level === 'employee' || s.level === 'override') && s.employeeId !== inputs.employee.id) continue;
    const cur = latest.get(s.definitionId);
    if (!cur || s.effectiveFrom > cur.effectiveFrom) latest.set(s.definitionId, s);
  }
  const live = [...latest.values()].filter(s => (!s.effectiveTo || s.effectiveTo >= workDate) && (!s.weekdays || s.weekdays.includes(weekday)));
  const base = { workDate, campusId: asg.campusId, departmentId: asg.departmentId, holiday: holiday && { name: holiday.name } };
  for (const level of LEVELS) {
    const at = live.filter(s => s.level === level);
    if (at.length === 0) continue;
    if (at.length > 1) {
      // Same-level overlap is never resolved by guessing.
      return { ...base, outcome: 'conflict', level, dayKind: null,
        conflicts: at.map(s => ({ definitionId: s.definitionId, versionId: s.versionId, versionNo: s.versionNo, level })).sort((a, b) => a.definitionId < b.definitionId ? -1 : 1) };
    }
    const s = at[0];
    // A calendar holiday means no obligation unless an individual override or event duty says otherwise.
    const dayKind = holiday && level !== 'override' && level !== 'event' ? 'off' : s.dayKind;
    return { ...base, outcome: 'resolved', level, definitionId: s.definitionId, versionId: s.versionId, versionNo: s.versionNo,
      dayKind, shifts: s.shifts ?? [], params: s.params ?? {}, conflicts: [] };
  }
  return { ...base, outcome: 'no_schedule', dayKind: holiday ? 'off' : null, level: null, shifts: [], params: {}, conflicts: [] };
}

const policyFor = (inputs, campusId, workDate) =>
  (inputs.policies ?? []).filter(p => p.campusId === campusId && p.effectiveFrom <= workDate)
    .sort((a, b) => (a.effectiveFrom < b.effectiveFrom ? 1 : -1))[0] ?? null;

// version-level value wins, then the campus policy, else null (= configuration required)
const param = (res, pol, k) => res.params?.[k] ?? pol?.params?.[k] ?? null;

// ---- punch association: each event goes to the nearest shift window, so an overnight shift is not cut at midnight ----
export function assignEvents(inputs, from, to) {
  const resolutions = new Map(range(addDays(from, -1), addDays(to, 1)).map(d => [d, resolveSchedule(inputs, d)]));
  const windows = [];
  for (const [d, r] of resolutions) {
    if (r.outcome === 'resolved' && r.dayKind === 'work') for (const w of shiftWindows(d, r.shifts)) windows.push({ ...w, workDate: d });
  }
  const events = (inputs.events ?? []).map(e => ({ id: e.id, type: e.type, atMs: toMs(e.at), source: e.source ?? 'self', evidence: e.evidence ?? null, correction: false }));
  for (const q of inputs.requests ?? []) {
    if (q.kind === 'correction' && q.state === 'approved') {
      events.push({ id: 'correction:' + q.id, type: q.correctionEventType, atMs: toMs(q.proposedAt), source: 'correction', evidence: null, correction: true, forced: q.fromDate });
    }
  }
  const byDate = new Map();
  const limit = PUNCH_ASSOCIATION_HOURS * 60 * MIN;
  for (const e of events.sort((a, b) => a.atMs - b.atMs || (a.id < b.id ? -1 : 1))) {
    let date = e.forced ?? istDate(e.atMs);
    if (!e.forced) {
      let best = null;
      for (const w of windows) {
        const dist = e.atMs >= w.start && e.atMs <= w.end ? 0 : Math.min(Math.abs(e.atMs - w.start), Math.abs(e.atMs - w.end));
        if (dist <= limit && (!best || dist < best.dist || (dist === best.dist && w.start < best.w.start))) best = { dist, w };
      }
      if (best) date = best.w.workDate;
    }
    if (!byDate.has(date)) byDate.set(date, []);
    byDate.get(date).push(e);
  }
  return { byDate, resolutions };
}

// ---- pairing ----
function pair(events) {
  const intervals = []; let open = null, orphanOut = null, duplicates = 0;
  for (const e of events) {
    if (e.type === 'clock_in') { if (open) duplicates++; else open = e; }
    else if (open) { intervals.push({ in: open, out: e }); open = null; }
    else if (!orphanOut && intervals.length === 0) orphanOut = e;
    else duplicates++;
  }
  return { intervals, open, orphanOut, duplicates };
}

const covers = (q, d) => q.fromDate <= d && q.toDate >= d;
const INFO = new Set(['assisted_entry', 'correction_applied', 'duplicate_events_ignored', 'request_pending_info']);

// ---- one day ----
export function calculateDay(inputs, workDate, { resolution, events = [], referenceTime }) {
  const ref = toMs(referenceTime);
  const res = resolution ?? resolveSchedule(inputs, workDate);
  const pol = res.campusId ? policyFor(inputs, res.campusId, workDate) : null;
  const timing = new Set(), exc = new Set(), config = new Set(), unsupported = [], assumptions = [];
  const need = (name, value) => { if (value === null || value === undefined) config.add(name); return value ?? null; };
  const reqs = (inputs.requests ?? []).filter(q => covers(q, workDate));
  const leave = reqs.find(q => q.kind === 'leave' && q.state === 'approved') ?? null;
  const duty = reqs.find(q => q.kind === 'on_duty' && q.state === 'approved') ?? null;
  const pending = reqs.filter(q => q.state === 'pending');
  const out = {
    engineVersion: ENGINE_VERSION, workDate, month: monthOf(workDate), employeeId: inputs.employee?.id ?? null,
    campusId: res.campusId ?? null, departmentId: res.departmentId ?? null,
    schedule: { outcome: res.outcome, level: res.level ?? null, definitionId: res.definitionId ?? null, versionId: res.versionId ?? null,
      versionNo: res.versionNo ?? null, dayKind: res.dayKind ?? null, holiday: res.holiday ?? null, conflicts: res.conflicts ?? [], shiftWindows: [] },
    policy: pol ? { id: pol.id, versionNo: pol.versionNo, synthetic: pol.synthetic } : null,
    referenceTime: iso(ref)
  };
  const finish = (presenceState, extra = {}) => {
    for (const q of pending) { if (q.kind === 'correction') exc.add('correction_pending'); else exc.add('request_pending'); }
    const reviewRequired = [...exc].some(f => !INFO.has(f)) || config.size > 0;
    if (config.size) exc.add('configuration_required');
    return { ...out, presenceState, state: extra.complete === false || presenceState === 'pending' || exc.has('correction_pending') || exc.has('request_pending') ? 'provisional' : 'complete',
      reviewRequired: reviewRequired || exc.has('configuration_required'),
      flags: { timing: [...timing].sort(), exceptions: [...exc].sort() }, configurationRequired: [...config].sort(),
      durations: { scheduledMinutes: 0, recordedMinutes: 0, approvedAbsenceMinutes: 0, additionalMinutes: 0, lateMinutes: 0, earlyDepartureMinutes: 0, ...extra.durations },
      events: events.map(e => ({ id: e.id, type: e.type, at: iso(e.atMs), source: e.source, evidence: e.evidence, correction: e.correction })),
      intervals: extra.intervals ?? [], leave: leave && { requestId: leave.id, leaveType: leave.leaveType, part: leave.part },
      onDuty: duty && { requestId: duty.id, dutyType: duty.dutyType }, unsupported, assumptions };
  };
  for (const e of events) {
    if (e.source === 'assisted') exc.add('assisted_entry');
    if (e.correction) exc.add('correction_applied');
    if (e.evidence === 'simulated_location_unavailable') exc.add('evidence_location_unavailable');
    if (e.evidence === 'simulated_photo_unavailable') exc.add('evidence_photo_unavailable');
    if (e.evidence === 'simulated_needs_review') exc.add('evidence_needs_review');
  }

  if (res.outcome === 'not_assigned') { exc.clear(); config.clear(); timing.add('not_assigned'); return { ...finish('scheduled_off'), reviewRequired: false }; }
  if (res.outcome === 'conflict') { exc.add('schedule_conflict'); return finish('unresolved', { complete: false }); }
  if (res.outcome === 'no_schedule' && !res.holiday) { exc.add('no_schedule'); return finish('unresolved', { complete: false }); }

  const { intervals, open, orphanOut, duplicates } = pair(events);
  if (duplicates) exc.add('duplicate_events_ignored');
  if (res.holiday) timing.add('holiday');
  const recordedRaw = intervals.reduce((n, i) => n + Math.floor((i.out.atMs - i.in.atMs) / MIN), 0);
  const ivOut = intervals.map(i => ({ in: iso(i.in.atMs), out: iso(i.out.atMs) }));

  // ---- days without an obligation ----
  if (res.dayKind === 'off') {
    if (events.length === 0) return finish('scheduled_off');
    timing.add('work_on_off_day');
    if (open || orphanOut) exc.add(open ? 'missing_clock_out' : 'missing_clock_in');
    if (recordedRaw > 0) timing.add('additional_hours');
    return finish('present', { complete: !(open || orphanOut), durations: { recordedMinutes: recordedRaw, additionalMinutes: recordedRaw }, intervals: ivOut });
  }

  // ---- working day ----
  let ws = shiftWindows(workDate, res.shifts);
  out.schedule.shiftWindows = ws.map(w => ({ start: iso(w.start), end: iso(w.end), overnight: w.overnight }));
  const bad = unsupportedPattern(ws);
  if (bad) { unsupported.push(bad); exc.add('unsupported_shift_pattern'); return finish('unresolved', { complete: false }); }
  const scheduled0 = ws.reduce((n, w) => n + w.minutes, 0);

  if (leave && (leave.part ?? 'full') === 'full') {
    if (events.length) exc.add('worked_on_leave_day');
    return finish('on_leave', { durations: { scheduledMinutes: scheduled0, approvedAbsenceMinutes: scheduled0, recordedMinutes: recordedRaw }, intervals: ivOut });
  }
  if (duty) {
    return finish('on_duty', { durations: { scheduledMinutes: scheduled0, approvedAbsenceMinutes: scheduled0, recordedMinutes: recordedRaw }, intervals: ivOut });
  }
  let absence = 0;
  if (leave) {   // partial-day leave: supported for a single shift only; otherwise it is explicit pending review
    if (ws.length !== 1 || !leave.partMinutes) { unsupported.push('partial_leave_on_split_shift'); exc.add('unsupported_shift_pattern'); return finish('unresolved', { complete: false }); }
    absence = leave.partMinutes; timing.add('partial_leave');
    ws = [leave.part === 'first_half' ? { ...ws[0], start: ws[0].start + absence * MIN } : { ...ws[0], end: ws[0].end - absence * MIN }];
  }
  const scheduled = scheduled0 - absence;
  const first = ws[0], last = ws[ws.length - 1];
  // A threshold is only demanded when the check that needs it actually runs.
  const get = (name, fromVersion = true) => need(name, fromVersion ? param(res, pol, name) : pol?.params?.[name]);

  if (events.length === 0) {
    const absenceAfter = get('absenceEvaluationMinutes', false);
    if (absenceAfter === null) return finish('pending', { durations: { scheduledMinutes: scheduled, approvedAbsenceMinutes: absence } });
    if (ref < first.start + absenceAfter * MIN) return finish('pending', { durations: { scheduledMinutes: scheduled, approvedAbsenceMinutes: absence } });
    // A pending request defers the decision instead of declaring an absence.
    if (pending.length) return finish('pending', { durations: { scheduledMinutes: scheduled, approvedAbsenceMinutes: absence } });
    exc.add('unexplained_absence');
    return finish('absent', { durations: { scheduledMinutes: scheduled, approvedAbsenceMinutes: absence } });
  }

  // breaks are deducted once, and only when a single punched interval spans the whole shift
  const breakMin = intervals.length === 1 && ws.length === 1 ? ws[0].breakMinutes : 0;
  const recorded = Math.max(0, recordedRaw - breakMin);
  let complete = true;
  if (orphanOut) { exc.add('missing_clock_in'); complete = false; }
  if (open) {
    if (ref < last.end) { timing.add('open_shift'); complete = false; }
    else {
      const reviewWindow = get('missingClockoutReviewMinutes', false);
      // Without a configured window the gap is reported, not guessed: configuration required plus review.
      if (reviewWindow === null || ref >= last.end + reviewWindow * MIN) exc.add('missing_clock_out'); else timing.add('open_shift');
      complete = false;
    }
  }
  let late = 0, early = 0;
  const firstIn = intervals[0]?.in ?? open;
  if (firstIn && !orphanOut) {
    late = Math.max(0, Math.floor((firstIn.atMs - first.start) / MIN));
    const grace = late > 0 ? get('graceLateMinutes') : null;
    if (late > 0 && grace !== null) timing.add(late > grace ? 'late_arrival' : 'within_grace');
  }
  const lastOut = intervals.length ? intervals[intervals.length - 1].out : null;
  if (lastOut && !open) {
    early = Math.max(0, Math.floor((last.end - lastOut.atMs) / MIN));
    const allow = early > 0 ? get('earlyDepartureMinutes') : null;
    if (early > 0 && allow !== null && early > allow) timing.add('early_departure');
  }
  if (complete && intervals.length) {
    const halfDay = get('halfDayThresholdMinutes'), minWork = get('minWorkingMinutes');
    if (halfDay !== null && recorded < halfDay) timing.add('half_day');
    if (minWork !== null && recorded < minWork) timing.add('below_minimum_working');
  }
  const additional = recorded > scheduled ? recorded - scheduled : 0;
  if (additional > 0) timing.add('additional_hours');
  if (ws.length > 1 && complete && intervals.length !== ws.length) exc.add('split_shift_unmatched');
  return finish('present', { complete, intervals: ivOut,
    durations: { scheduledMinutes: scheduled, recordedMinutes: recorded, approvedAbsenceMinutes: absence, additionalMinutes: additional, lateMinutes: late, earlyDepartureMinutes: early } });
}

// ---- a date range: resolves, associates punches, calculates every assigned day ----
export function calculateRange(inputs, { from, to, referenceTime }) {
  if (!inputs?.employee?.id) throw new RangeError('inputs.employee is required');
  toMs(referenceTime);
  const { byDate, resolutions } = assignEvents(inputs, from, to);
  return range(from, to).map(d => calculateDay(inputs, d, { resolution: resolutions.get(d), events: byDate.get(d) ?? [], referenceTime }));
}

// Payload for the dps_att_write record_calculation / amend_calculation action. The digest comes from
// lib/att/digest.mjs (kept apart so this file stays free of node: imports).
export const toRecord = (result, { inputDigest, reason } = {}) => ({
  employeeId: result.employeeId, workDate: result.workDate, presenceState: result.presenceState, reviewRequired: result.reviewRequired,
  flags: [...result.flags.timing, ...result.flags.exceptions], result,
  scheduleVersionId: result.schedule.versionId, policyVersionId: result.policy?.id ?? null,
  engineVersion: result.engineVersion, inputDigest, referenceTime: result.referenceTime, ...(reason && { reason })
});
