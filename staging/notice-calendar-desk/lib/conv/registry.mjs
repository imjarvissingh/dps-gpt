// Server-only, closed registry of the five conversational actions. An action not listed here cannot run.
// The capability here chooses a plain refusal and which departments may be named; SQL (dps_att.can) is the authority.
import { OpsError } from '../ops/http.mjs';
import { rpc } from '../ops/backend.mjs';
import { check, object, uuid, date } from '../modules/validate.mjs';
import { destinations } from '../app/workspaces.mjs';
import { resolveSchedule } from '../att/policy.mjs';
import { definitions } from './schema.mjs';
import { shortName, workspaceTarget } from './parse.mjs';

const hour = definitions.shift.properties.start;
const dmy = d => new Intl.DateTimeFormat('en-GB', { weekday:'long', day:'numeric', month:'long', year:'numeric', timeZone:'UTC' }).format(new Date(d + 'T00:00:00Z'));
const hours = shifts => shifts.map(s => s.start + '–' + s.end).join(' and ');
const clip = text => text.length > 1200 ? text.slice(0, 1199) + '…' : text;
// Database rows may carry more keys than the contract allows out.
const shifts = list => (list ?? []).map(s => ({ start:s.start, end:s.end, ...(Number.isInteger(s.breakMinutes) && { breakMinutes:s.breakMinutes }) }));
const version = (v, more = []) => v && Object.fromEntries(['versionId', 'versionNo', 'effectiveFrom', 'effectiveTo', 'weekdays', 'dayKind', ...more]
  .filter(k => v[k] !== undefined).map(k => [k, v[k]]).concat([['shifts', shifts(v.shifts)]]));
const source = (id, at) => ({ recordType:'schedule_version', id, ...(at && { at }) });

// ---- the caller's scope, from dps_core_read('workspaces'); nothing comes from the request ----
const campuses = ws => ws.tenants.length === 1 ? ws.tenants[0].campuses ?? [] : [];
const has = (campus, caps) => (campus.grants ?? []).some(g => (g.capabilities ?? []).some(c => caps.includes(c)));
export const READ = ['schedule.read', 'campus.read'];

export function link(ws, href) { return destinations(ws).filter(d => d.href === href); }

export function read(ctx, fn, p_action, p) {
  return rpc(ctx.req, fn, ctx.token, { p_session:ctx.secret, p_action, p });
}

// One overview per campus the caller can read or edit schedules in. Loaded at most once per request.
export function overviews(ctx) {
  return ctx.loaded ??= Promise.all(campuses(ctx.ws).filter(c => has(c, [...READ, 'schedule.write']))
    .map(async c => ({ campus:c, data:await read(ctx, 'dps_attm_read', 'overview', { campusId:c.campusId }) })));
}
export async function visibleDepartments(ctx) {
  const seen = new Map();
  for (const { data } of await overviews(ctx)) for (const d of data.departments) seen.set(d.id, { id:d.id, name:d.name });
  return [...seen.values()];
}

// A clarification with a way forward; the route turns it into the frozen response.
export class Ask extends Error {
  constructor(message, links = []) { super(message); this.links = links; }
}
const form = ctx => link(ctx.ws, '/hr-attendance');

// The one campus this request is about, among those granting `caps`. Never chosen for the caller.
async function campusFor(ctx, caps, departmentId) {
  const allowed = (await overviews(ctx)).filter(o => has(o.campus, caps));
  const matching = departmentId ? allowed.filter(o => o.data.departments.some(d => d.id === departmentId)) : allowed;
  if (matching.length !== 1) {
    throw new Ask(matching.length ? 'That applies to more than one campus. Choose the campus in HR Attendance.' : 'Which department?', form(ctx));
  }
  return matching[0].data;
}

const myScheduleSlots = object({ date }, ['date']);
const departmentSlots = object({ departmentId:uuid });
const historySlots = object({ departmentId:uuid }, ['departmentId']);
const publishSlots = object({ departmentId:uuid, start:hour, end:hour, effectiveFrom:date, effectiveTo:date }, ['departmentId', 'start', 'end', 'effectiveFrom']);

export const actions = {
  'nav.open_workspace':{
    slots:object({}),
    allowed:() => true,
    async run(ctx) {
      const target = link(ctx.ws, workspaceTarget(ctx.message ?? ''))[0];
      if (!target) throw new OpsError('forbidden', 'This account cannot open that workspace.');
      return { assistantMessage:'Open ' + target.label + '.', result:target, links:[target] };
    }
  },

  'att.my_schedule':{
    slots:myScheduleSlots,
    refusal:'This account has no attendance record, so it has no schedule of its own.',
    allowed:ws => campuses(ws).some(c => c.employee),
    async run(ctx, { date:day }) {
      const { inputs } = await read(ctx, 'dps_att_read', 'my_history', { from:day, to:day });
      const r = resolveSchedule(inputs, day);
      const off = r.dayKind === 'off';
      const result = { date:day, outcome:r.outcome, level:r.level ?? null, dayKind:r.dayKind ?? null,
        shifts:off ? [] : shifts(r.shifts), holiday:r.holiday ? { name:r.holiday.name } : null };
      const text = r.outcome === 'not_assigned' ? 'You have no assignment on ' + dmy(day) + '.'
        : r.outcome === 'conflict' ? 'Two schedules overlap on ' + dmy(day) + ', so I can’t say which applies. Ask HR to resolve it.'
        : off ? dmy(day) + ' is a day off for you' + (r.holiday ? ' (' + r.holiday.name + ')' : '') + '.'
        : r.outcome === 'no_schedule' ? 'No schedule is configured for you on ' + dmy(day) + '.'
        : 'Your working hours on ' + dmy(day) + ' are ' + hours(result.shifts) + '.';
      return { assistantMessage:text, result, sources:r.versionId ? [source(r.versionId)] : [] };
    }
  },

  'att.department_schedule':{
    slots:departmentSlots,
    refusal:'This account cannot view department schedules.',
    allowed:ws => campuses(ws).some(c => has(c, READ)),
    async run(ctx, { departmentId }) {
      const data = await campusFor(ctx, READ, departmentId);
      const departments = data.departments.filter(d => !departmentId || d.id === departmentId).slice(0, 50).map(d => ({
        id:d.id, name:d.name, employeeCount:d.employeeCount, current:version(d.current) ?? null, upcoming:(d.upcoming ?? []).slice(0, 20).map(v => version(v))
      }));
      const line = d => shortName(d.name) + ': ' + (d.current ? (d.current.shifts.length ? hours(d.current.shifts) : 'off') : 'no hours of its own')
        + d.upcoming.map(v => '; from ' + dmy(v.effectiveFrom) + ' ' + (v.shifts.length ? hours(v.shifts) : 'off')).join('') + '.';
      return { assistantMessage:clip(departments.length ? departments.map(line).join(' ') : 'No departments have schedules on this campus.'),
        result:{ campus:{ id:data.campus.id, name:data.campus.name }, today:data.today, departments },
        sources:departments.filter(d => d.current).map(d => source(d.current.versionId)).slice(0, 50), links:form(ctx) };
    }
  },

  'att.schedule_history':{
    slots:historySlots,
    refusal:'This account cannot view schedule history.',
    allowed:ws => campuses(ws).some(c => has(c, ['schedule.read'])),
    async run(ctx, { departmentId }) {
      const data = await campusFor(ctx, ['schedule.read'], departmentId);
      const d = data.departments.find(x => x.id === departmentId);
      if (!d.definitionId) throw new Ask(shortName(d.name) + ' has no working hours of its own, so there is no history.', form(ctx));
      const out = await read(ctx, 'dps_core_read', 'config_history', { kind:'schedule', definitionId:d.definitionId });
      const versions = out.versions.slice(0, 50).map(v => version(v, ['createdAt']));
      return { assistantMessage:versions.length + ' saved version' + (versions.length === 1 ? '' : 's') + ' of ' + shortName(d.name) + ' working hours, newest first.',
        result:{ department:{ id:d.id, name:d.name }, versions }, sources:versions.map(v => source(v.versionId, v.createdAt)), links:form(ctx) };
    }
  },

  'att.publish_schedule_change':{
    slots:publishSlots,
    refusal:'Only a schedule administrator can change working hours.',
    allowed:ws => campuses(ws).some(c => has(c, ['schedule.write'])),
    // Prepares only. Publication happens in /api/conv/confirm from the stored proposal.
    async run(ctx, slots) {
      const { campus } = await campusFor(ctx, ['schedule.write'], slots.departmentId);
      let out;
      try {
        out = await rpc(ctx.req, 'dps_conv_prepare', ctx.token,
          { p_session:ctx.secret, p:{ campusId:campus.id, ...slots }, p_request:ctx.requestId });
      } catch (e) {
        if (e.code === 'validation_failed') throw new Ask(e.message, form(ctx));
        throw e;
      }
      const c = out.confirmation, v = c.payload.version;
      return { confirmation:c, sources:[source(c.preview.before.versionId)],
        assistantMessage:clip('Review before confirming: ' + shortName(c.department.name) + ' would work ' + hours(v.shifts) + ' from ' + dmy(v.effectiveFrom)
          + (v.effectiveTo ? ' until ' + dmy(v.effectiveTo) + ', then return to ' + hours(c.preview.before.shifts) : '')
          + ' (currently ' + hours(c.preview.before.shifts) + '). Nothing has changed yet.') };
    }
  }
};

export function lookup(id) {
  if (!Object.hasOwn(actions, id)) throw new OpsError('invalid_request', 'Unknown operation.');
  return actions[id];
}

export async function run(ctx, id, slots) {
  const action = lookup(id);
  check(action.slots, slots);
  return action.run(ctx, slots);
}
