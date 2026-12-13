// Browser-side client for the attendance routes. No state is persisted (no localStorage / sessionStorage / IndexedDB, no service worker).
let onExpired = () => {};
export const setExpired = f => { onExpired = f; };
async function parse(res) {
  const body = await res.json().catch(() => null);
  if (!res.ok) {
    if (res.status === 401) onExpired();
    const e = new Error(body?.error?.message ?? 'The request failed. Please try again.');
    e.status = res.status; e.code = body?.error?.code; e.fields = body?.error?.fields;
    throw e;
  }
  return body;
}
const post = (path, body) => fetch(path, { method:'POST', headers:{ 'content-type':'application/json' }, credentials:'same-origin', cache:'no-store', body:JSON.stringify(body) }).then(parse);
const withId = (action, input, clientRequestId) => ({ action, input, ...(clientRequestId && { clientRequestId }) });
export const read = (action, input = {}) => post('/api/att/read', { action, input });
export const write = (action, input = {}, id) => post('/api/att/write', withId(action, input, id));
export const x = (action, input = {}, id) => post('/api/att/x', withId(action, input, id));
export const calculate = body => post('/api/att/calculate', body);
export const amend = body => post('/api/att/amend', body);
export const workspace = () => fetch('/api/core/workspace', { credentials:'same-origin', cache:'no-store' }).then(parse);
export const auth = {
  me: () => fetch('/api/ops/session', { credentials:'same-origin', cache:'no-store' }).then(parse),
  login: (email, password) => post('/api/ops/session', { action:'login', email, password }),
  logout: () => post('/api/ops/session', { action:'logout' })
};
export const newId = () => crypto.randomUUID();
export const reportUrl = (campusId, month, format = 'csv') => '/api/att/report?' + new URLSearchParams({ campusId, month, format });

// ---- formatting (all times shown in IST, the campus time zone) ----
export const today = () => new Intl.DateTimeFormat('en-CA', { timeZone:'Asia/Kolkata' }).format(new Date());
export const addDays = (d, n) => new Date(Date.parse(d + 'T00:00:00Z') + n * 86400000).toISOString().slice(0, 10);
export const hhmm = iso => new Intl.DateTimeFormat('en-GB', { timeZone:'Asia/Kolkata', hour:'2-digit', minute:'2-digit', hour12:false }).format(new Date(iso));
export const longDate = d => new Intl.DateTimeFormat('en-IN', { timeZone:'UTC', weekday:'short', day:'numeric', month:'short', year:'numeric' }).format(new Date(d + 'T00:00:00Z'));
export const WEEKDAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
export const dayList = w => !w ? 'Every day' : w.length === 6 && !w.includes(7) ? 'Mon–Sat' : w.map(n => WEEKDAYS[n - 1]).join(', ');
export const hoursText = v => !v ? 'Not set' : v.dayKind === 'off' ? 'Day off' : v.shifts.map(s => s.start + '–' + s.end + (s.breakMinutes ? ' (break ' + s.breakMinutes + ' min)' : '')).join(' and ');

export const FLAG_LABELS = {
  late_arrival:'Late arrival', within_grace:'Within grace period', early_departure:'Early departure', half_day:'Half day', below_minimum_working:'Below minimum hours',
  additional_hours:'Additional hours', open_shift:'Shift still open', holiday:'Holiday', work_on_off_day:'Worked on a day off', partial_leave:'Partial leave', not_assigned:'Not assigned',
  missing_clock_in:'Missing clock-in', missing_clock_out:'Missing clock-out', unexplained_absence:'Unexplained absence', schedule_conflict:'Schedule conflict',
  no_schedule:'No schedule', correction_pending:'Correction pending', request_pending:'Request pending', assisted_entry:'Entered with assistance', correction_applied:'Correction applied',
  duplicate_events_ignored:'Duplicate punches ignored', worked_on_leave_day:'Worked on a leave day', unsupported_shift_pattern:'Unsupported shift pattern', split_shift_unmatched:'Split-shift punches unmatched',
  evidence_location_unavailable:'Location evidence unavailable (simulated)', evidence_photo_unavailable:'Photo evidence unavailable (simulated)', evidence_needs_review:'Evidence needs review (simulated)'
};
export const flagLabel = f => FLAG_LABELS[f] ?? f.replaceAll('_', ' ');
export const STATE_LABELS = { present:'Present', absent:'Absent', on_leave:'On leave', on_duty:'On duty', scheduled_off:'Day off', pending:'Pending', unresolved:'Needs review' };
// Highest priority first: what a reviewer should look at before anything else.
export const PRIORITY = ['missing_clock_in', 'missing_clock_out', 'unexplained_absence', 'schedule_conflict', 'no_schedule', 'unsupported_shift_pattern', 'correction_pending', 'request_pending',
  'late_arrival', 'early_departure', 'half_day', 'below_minimum_working', 'worked_on_leave_day', 'evidence_needs_review', 'evidence_location_unavailable', 'evidence_photo_unavailable'];
export const rank = flags => { const i = PRIORITY.findIndex(p => flags.includes(p)); return i < 0 ? 99 : i; };
