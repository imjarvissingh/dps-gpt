// Monthly summary CSV. Pure. Explicit column list (nothing is exported by "all fields"), RFC 4180 quoting, and
// spreadsheet formula-injection protection: a text cell that starts with = + - @ tab or CR is prefixed with an apostrophe.
export const COLUMNS = [
  ['data_mode', () => 'SYNTHETIC-DEMO'], ['month', (r, m) => m], ['employee', r => r.employee], ['status', r => r.status], ['revision', r => r.revision],
  ['days_assigned', r => r.counts.daysAssigned], ['days_calculated', r => r.counts.daysCalculated], ['days_not_calculated', r => r.counts.uncalculatedDays],
  ['present', r => r.counts.present], ['absent', r => r.counts.absent], ['on_leave', r => r.counts.onLeave], ['on_duty', r => r.counts.onDuty],
  ['scheduled_off', r => r.counts.scheduledOff], ['pending', r => r.counts.pending], ['late_arrivals', r => r.counts.lateArrivals],
  ['early_departures', r => r.counts.earlyDepartures], ['half_days', r => r.counts.halfDays], ['missing_clock_in', r => r.counts.missingClockIn],
  ['missing_clock_out', r => r.counts.missingClockOut], ['review_required_days', r => r.counts.reviewRequired], ['pending_requests', r => r.counts.pendingRequests],
  ['recorded_minutes', r => r.counts.recordedMinutes], ['scheduled_minutes', r => r.counts.scheduledMinutes], ['additional_minutes', r => r.counts.additionalMinutes],
  ['unresolved_items', r => r.unresolved]
];
export function cell(v) {
  if (v === null || v === undefined) return '';
  let s = typeof v === 'number' ? String(v) : String(v);
  if (typeof v !== 'number' && /^[=+\-@\t\r]/.test(s)) s = "'" + s;
  return /[",\r\n]/.test(s) ? '"' + s.replaceAll('"', '""') + '"' : s;
}
// One row per employee: the latest finalized/amended revision when the month is finalized, otherwise the live provisional counts.
export function monthRows(month) {
  if (month.finalized) {
    const latest = new Map();
    for (const s of month.summaries) if (!latest.has(s.employeeId) || s.revision > latest.get(s.employeeId).revision) latest.set(s.employeeId, s);
    return [...latest.values()].map(s => ({ employeeId:s.employeeId, employee:s.employee, status:s.kind, revision:s.revision, counts:s.counts, unresolved:s.unresolvedCount }));
  }
  const unresolved = c => c.reviewRequired + c.pending + c.uncalculatedDays + c.pendingRequests;
  return (month.live ?? []).map(s => ({ employee:s.employee, status:'provisional', revision:0, counts:s.counts, unresolved:unresolved(s.counts) }));
}
export function monthCsv(month) {
  const m = String(month.month).slice(0, 7);
  const lines = [COLUMNS.map(c => c[0]).join(',')];
  for (const r of monthRows(month)) lines.push(COLUMNS.map(([, f]) => cell(f(r, m))).join(','));
  return '﻿' + lines.join('\r\n') + '\r\n';
}
