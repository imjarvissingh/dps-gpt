// F6-C server helpers shared by pages/api/att/*. Thin by design: sessions, validation and error mapping come from the existing
// lib/ops/http.mjs; authorization is the database's (dps_att.can). Nothing here accepts an actor, role, campus grant or tenant.
import { OpsError, limit, readSessionCookie, setSessionCookie } from '../ops/http.mjs';
import { rpc } from '../ops/backend.mjs';
import { check, object, uuid } from '../modules/validate.mjs';
import { calculateRange, toRecord, resolveSchedule, monthOf, ENGINE_VERSION } from './policy.mjs';
import { inputDigest } from './digest.mjs';
import { readActions, writeActions } from './schema.mjs';
import { xRead, xWrite, calculateInput, amendInput, SERVER_ONLY } from './x-schema.mjs';

export { rpc };

export const envelope = object({ action:{ type:'string', minLength:1, maxLength:40 }, input:{ type:'object' }, clientRequestId:uuid }, ['action']);

export function session(req, bucket = 'att', max = 120) {
  const s = readSessionCookie(req);
  if (!s) throw new OpsError('unauthenticated', 'Sign in to continue.');
  limit(bucket + ':' + s.secret.slice(0, 24), max, 60_000);
  return s;
}

// ---- generic dispatch: an allow-listed action name, a validated input, a server-held session. Never an arbitrary RPC. ----
const TABLES = {
  read:   { fn:'dps_att_read',  specs:Object.fromEntries(Object.entries(readActions).map(([k, v]) => [k, v.input])) },
  write:  { fn:'dps_att_write', specs:Object.fromEntries(Object.entries(writeActions).filter(([k]) => !SERVER_ONLY.includes(k)).map(([k, v]) => [k, v.input])) },
  xread:  { fn:'dps_attm_read', specs:xRead },
  xwrite: { fn:'dps_attm_write', specs:xWrite }
};
export async function dispatch(req, kind) {
  check(envelope, req.body, 'invalid_request');
  const { action, input = {}, clientRequestId } = req.body;
  const table = TABLES[kind];
  if (!Object.hasOwn(table.specs, action)) throw new OpsError('invalid_request', 'Unknown operation.');
  check(table.specs[action], input);
  const s = session(req);
  const args = { p_session:s.secret, p_action:action, p:input };
  if (kind.endsWith('write')) args.p_request = clientRequestId ?? null;
  return rpc(req, table.fn, s.token, args);
}

// ---- server-side calculation: the frozen engine, the authorized inputs, the existing record_calculation RPC ----
const BATCH = 20, MAX_DAYS = 31;
const sameFlags = (a, b) => a.length === b.length && [...a].sort().every((x, i) => x === [...b].sort()[i]);
export const indiaToday = (now = new Date()) => new Intl.DateTimeFormat('en-CA', { timeZone:'Asia/Kolkata' }).format(now);
const spanDays = (a, b) => Math.round((Date.parse(b) - Date.parse(a)) / 86400000) + 1;

// Reviewer-triggered and on-demand: nothing here runs unattended. Returns one bounded batch of employees and where to continue.
export async function calculate(req, now = new Date()) {
  check(calculateInput, req.body);
  const s = session(req, 'attcalc', 12);
  const { campusId, departmentId, from, offset = 0 } = req.body;
  const today = indiaToday(now), to = req.body.to > today ? today : req.body.to;
  if (to < from) throw new OpsError('validation_failed', 'Those dates have not happened yet, so nothing can be calculated.');
  if (spanDays(from, to) > MAX_DAYS) throw new OpsError('validation_failed', 'Choose a period of ' + MAX_DAYS + ' days or less.');
  const read = (fn, p_action, p) => rpc(req, fn, s.token, { p_session:s.secret, p_action, p });
  const scope = await read('dps_attm_read', 'scope_employees', { campusId, ...(departmentId && { departmentId }), from, to, limit:BATCH, offset });
  const tally = { employees:0, recorded:0, unchanged:0, notAssigned:0, finalizedMonth:0, ownRecord:0, notPermitted:0, failed:0 };
  const referenceTime = now.toISOString();
  const lo = new Date(Date.parse(from) - 86400000).toISOString().slice(0, 10), hi = new Date(Date.parse(to) + 86400000).toISOString().slice(0, 10);
  for (const emp of scope.employees) {
    tally.employees++;
    if (emp.self) { tally.ownRecord += spanDays(from, to); continue; }
    const { inputs } = await read('dps_att_read', 'calc_inputs', { employeeId:emp.id, from:lo, to:hi });
    const stored = new Map((await read('dps_attm_read', 'calc_state', { employeeId:emp.id, from, to })).calculations.map(c => [c.workDate, c]));
    for (const day of calculateRange(inputs, { from, to, referenceTime })) {
      if (resolveSchedule(inputs, day.workDate).outcome === 'not_assigned') { tally.notAssigned++; continue; }
      if ((inputs.finalizedMonths ?? []).includes(monthOf(day.workDate))) { tally.finalizedMonth++; continue; }
      const digest = inputDigest(inputs, day.workDate), prev = stored.get(day.workDate);
      const flags = [...day.flags.timing, ...day.flags.exceptions];
      if (prev && prev.inputDigest === digest && prev.engineVersion === ENGINE_VERSION && prev.presenceState === day.presenceState
          && prev.reviewRequired === day.reviewRequired && sameFlags(prev.flags, flags)) { tally.unchanged++; continue; }
      const payload = toRecord(day, { inputDigest:digest });
      check(writeActions.record_calculation.input, payload);
      try { await read('dps_att_write', 'record_calculation', payload); tally.recorded++; }
      catch (e) {
        if (!(e instanceof OpsError) || e.code === 'unauthenticated' || e.code === 'service_unavailable') throw e;
        if (e.code === 'forbidden') { tally.notPermitted++; break; }
        if (e.code === 'conflict') tally.finalizedMonth++; else tally.failed++;
      }
    }
  }
  const next = offset + scope.employees.length;
  return { from, to, referenceTime, mode:'on-demand (reviewer-triggered); no scheduled background job exists', engine:ENGINE_VERSION,
    employeesInScope:scope.total, nextOffset:next < scope.total ? next : null, tally };
}

// An attributable amendment of one day in a FINALIZED month: the engine recomputes the day, the database refuses unless the month is locked,
// and the original calculation and finalized summary are kept (a new calc_no and a new summary revision are appended).
export async function amend(req, now = new Date()) {
  check(amendInput, req.body);
  const s = session(req, 'attcalc', 12);
  const { employeeId, workDate, reason } = req.body;
  if (workDate > indiaToday(now)) throw new OpsError('validation_failed', 'That date has not happened yet.');
  const lo = new Date(Date.parse(workDate) - 86400000).toISOString().slice(0, 10), hi = new Date(Date.parse(workDate) + 86400000).toISOString().slice(0, 10);
  const { inputs } = await rpc(req, 'dps_att_read', s.token, { p_session:s.secret, p_action:'calc_inputs', p:{ employeeId, from:lo, to:hi } });
  if (resolveSchedule(inputs, workDate).outcome === 'not_assigned') throw new OpsError('validation_failed', 'That person was not assigned on that date.');
  const [day] = calculateRange(inputs, { from:workDate, to:workDate, referenceTime:now.toISOString() });
  const payload = toRecord(day, { inputDigest:inputDigest(inputs, workDate), reason });
  check(writeActions.amend_calculation.input, payload);
  return rpc(req, 'dps_att_write', s.token, { p_session:s.secret, p_action:'amend_calculation', p:payload });
}

export { setSessionCookie, OpsError };
