// The one place actions execute: validate, resolve scope, then call the matching SQL function.
import { OpsError, check, limit, readSessionCookie } from './http.mjs';
import { rpc } from './backend.mjs';
import { actions } from './schema.mjs';

export function indiaToday(now = new Date()) {
  return new Intl.DateTimeFormat('en-CA', { timeZone:'Asia/Kolkata' }).format(now);
}

// Authenticates from the cookie only, before any inference or data access.
export async function signedIn(req) {
  const session = readSessionCookie(req);
  if (!session) throw new OpsError('unauthenticated', 'Sign in to continue.');
  const user = await rpc(req, 'dps_ops_session', session.token, { p_op:'me', p_session:session.secret });
  // F6-INT-001: a valid session whose account holds only attendance/visitor/tenant roles has no operations
  // access. That is `forbidden`, not `unauthenticated`: the latter clears the cookie and would sign the user out
  // of their other modules. Truly invalid or revoked sessions still fail in the `me` call above.
  if (!user.departments?.length) throw new OpsError('forbidden', 'This account has no Operations access.');
  limit('ops:'+user.userId, 60, 60_000);
  return { ...session, user };
}

function chooseDepartment(user, departmentId) {
  if (departmentId) return departmentId; // membership is enforced by the database
  const ids = [...new Set(user.departments.map(d => d.id))];
  return ids.length === 1 ? ids[0] : null;
}

function summaryText(r) {
  const c = r.counts;
  const period = r.from === r.to ? r.from : r.from+' to '+r.to;
  const missing = r.missing.length ? ' Missing: '+r.missing.slice(0,10).map(m => m.name+' ('+m.date+')').join(', ')+(r.missing.length > 10 ? ', and more.' : '.') : '';
  if (!c.reports) return 'No reports are stored for '+period+'. Open tasks now: '+c.openTasks+'.'+missing;
  return period+': '+c.reports+' report(s) from '+c.departments+' department(s) in scope, '+c.completedItems+' completed and '+c.pendingItems+' pending activities. Open tasks now: '+c.openTasks+'.'+missing;
}

function sources(action, r) {
  const seen = new Map();
  const add = (recordType, id, at) => { if (id && !seen.has(id)) seen.set(id, { recordType, id, at }); };
  if (action === 'list_daily_reports') for (const x of r.reports) add('report', x.id, x.submittedAt);
  if (action === 'get_daily_report') add('report', r.report.id, r.report.submittedAt);
  if (action === 'list_pending_tasks') for (const x of r.tasks) add('task', x.id, x.updatedAt);
  if (action === 'get_department_submission_status') for (const d of r.departments) for (const x of d.reports) add('report', x.id, x.submittedAt);
  if (action === 'get_operations_summary') {
    for (const x of r.completed) add('report', x.reportId, x.submittedAt);
    for (const x of r.openTasks) add('task', x.taskId, x.updatedAt);
  }
  return [...seen.values()];
}

const said = {
  list_daily_reports:r => r.reports.length ? 'Found '+r.reports.length+' report(s).' : 'No reports are stored for those dates.',
  get_daily_report:() => 'Here is the report.',
  list_pending_tasks:r => r.totalCount ? r.totalCount+' pending task(s).' : 'There are no pending tasks in your scope.',
  get_department_submission_status:r => {
    const missing = r.departments.filter(d => !d.submitted).map(d => d.name);
    return missing.length ? 'No report yet for '+r.reportDate+' from: '+missing.join(', ')+'.' : 'Every department in your scope has submitted for '+r.reportDate+'.';
  },
  get_operations_summary:r => r.summaryText
};

const reply = (fields) => ({ assistantMessage:'', actionProposal:null, confirmation:null, result:null, sources:[], error:null, ...fields });

function fromConfirmation(confirmation, extra) {
  const status = confirmation.state === 'executed' ? 'completed'
    : confirmation.state !== 'pending' ? 'failed'
    : confirmation.action === 'submit_daily_report' ? 'draft_ready' : 'awaiting_confirmation';
  const message = { completed:'This was already saved.', failed:'That draft was replaced or discarded.',
    draft_ready:'Please review this draft. Nothing is saved until you submit it.',
    awaiting_confirmation:'Please confirm. Nothing changes until you approve.' }[status];
  return reply({ ...extra, status, assistantMessage:message, confirmation, result:confirmation.result ?? null,
    error:status === 'failed' ? { code:'conflict', message } : null });
}

export async function perform(req, ctx, action, input, { requestId, source, inference } = {}) {
  const spec = actions[action];
  check({ type:'object' }, input);
  if (spec.via) throw new OpsError('invalid_request', 'Approve the draft through '+spec.via+'.');
  check(spec.input, input);
  if (spec.kind === 'read') {
    const result = await rpc(req, 'dps_ops_read', ctx.token, { p_session:ctx.secret, p_action:action, p:input });
    if (action === 'get_operations_summary') result.summaryText = summaryText(result);
    return reply({ status:'completed', assistantMessage:said[action](result), actionProposal:{ action, input }, result, sources:sources(action, result) });
  }
  const target = spec.executes ?? action;
  const payload = { ...input };
  if (target !== 'update_task_status') {
    payload.departmentId = chooseDepartment(ctx.user, input.departmentId);
    if (!payload.departmentId) {
      throw new OpsError('validation_failed', 'Which department is this for? '+ctx.user.departments.map(d => d.name).join(', '), ['$.departmentId is required']);
    }
  }
  const out = await rpc(req, 'dps_ops_prepare', ctx.token, {
    p_session:ctx.secret, p_action:target, p:payload, p_request:requestId, p_source:source ?? input,
    p_inference:inference ? inference.mode+(inference.modelId ? ':'+inference.modelId : '') : 'form'
  });
  return fromConfirmation(out.confirmation, { actionProposal:{ action, input:payload } });
}
