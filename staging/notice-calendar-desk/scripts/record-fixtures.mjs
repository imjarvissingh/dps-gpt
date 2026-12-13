// Records real route responses from the test database into contracts/fixtures.json for frontend work.
//   scripts/testdb.sh reset && node scripts/record-fixtures.mjs
import { writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';

const database = process.env.DPS_OPS_TEST_DATABASE ||= 'dps_f2a_qa';
const password = randomBytes(18).toString('base64url');
Object.assign(process.env, { DPS_OPS_TEST_ADAPTER:'1', DPS_OPS_TEST_PASSWORD:password });
delete process.env.DPS_AI_URL;

const { default:session } = await import('../pages/api/ops/session.js');
const { default:chat } = await import('../pages/api/ops/chat.js');
const { default:action } = await import('../pages/api/ops/action.js');
const { default:confirm } = await import('../pages/api/ops/confirm.js');
const { call } = await import('../tests/ops_helpers.mjs');
const sql = q => execFileSync('psql', ['-X','-q','-v','ON_ERROR_STOP=1','-h','127.0.0.1','-p',process.env.DPS_TESTDB_PORT || '55471','-d',database,'-c',q]);

const fixtures = {};
async function record(name, handler, options) {
  const out = await call(handler, options);
  const request = options.body && { ...options.body, ...(options.body.password && { password:'<password>' }) };
  fixtures[name] = { method:options.method ?? 'POST', httpStatus:out.code, ...(request && { request }), response:out.data };
  return out;
}
const login = async (name, key) => (await record(key ?? 'session.login.'+name, session, { body:{ action:'login', email:name+'@example.test', password } })).cookie;
const ask = (key, cookie, message) => record(key, chat, { cookie, body:{ message, clientRequestId:randomUUID() } });
const act = (key, cookie, name, input) => record(key, action, { cookie, body:{ action:name, input, clientRequestId:randomUUID() } });
const decide = (key, cookie, confirmationId, decision = 'approve') => record(key, confirm, { cookie, body:{ confirmationId, decision } });

await record('session.anonymous', session, { method:'GET' });
const staff = await login('maintenance');
await ask('chat.clarification_required', staff, 'Aaj ka maintenance report bana do.');
await ask('chat.inference_unavailable', staff, 'hello there');
const draft = await ask('chat.draft_ready', staff, 'Aaj lab ka nal theek kar diya. Generator check kiya. Bulb order karna hai.');
await record('confirm.pending_list', confirm, { method:'GET', cookie:staff });
const id = draft.data.confirmation.confirmationId;
const saved = await decide('confirm.approve_report', staff, id);
await decide('confirm.replay', staff, id);
const taskId = saved.data.result.taskIds[0];
const task = await act('action.awaiting_confirmation', staff, 'create_task', { title:'Check fire extinguishers' });
await decide('confirm.cancel', staff, task.data.confirmation.confirmationId, 'cancel');
await decide('error.409.conflict', staff, task.data.confirmation.confirmationId);
const old = await act('action.update_task_status', staff, 'update_task_status', { taskId, status:'in_progress', expectedVersion:1 });
sql("update dps_ops.confirmations set expires_at = now() - interval '1 second' where id = '"+old.data.confirmation.confirmationId+"'");
await decide('error.410.confirmation_expired', staff, old.data.confirmation.confirmationId);
await ask('chat.completed.pending_tasks', staff, "Show today's incomplete tasks.");
await act('action.list_daily_reports', staff, 'list_daily_reports', {});
await act('action.get_daily_report', staff, 'get_daily_report', { reportId:saved.data.result.reportId });
await ask('error.403.forbidden', staff, "Prepare today's operations summary.");
await act('error.404.not_found', staff, 'get_daily_report', { reportId:randomUUID() });
await act('error.422.validation_failed', staff, 'create_task', { title:'x', role:'principal' });
await record('error.400.invalid_request', confirm, { cookie:staff, body:{ confirmationId:id, decision:'approve', confirmed:true } });
const principal = await login('principal');
await ask('chat.completed.summary', principal, "Prepare today's operations summary for the principal.");
await ask('chat.completed.missing_reports', principal, "Which departments haven't submitted their reports?");
await record('session.logout', session, { cookie:staff, body:{ action:'logout' } });
await record('error.401.unauthenticated', action, { cookie:staff, body:{ action:'list_pending_tasks', input:{} } });

writeFileSync(new URL('../contracts/fixtures.json', import.meta.url), JSON.stringify(fixtures,null,2)+'\n');
console.log(Object.entries(fixtures).map(([k,v]) => v.httpStatus+' '+(v.response.status ?? '-')+' '+k).join('\n'));
