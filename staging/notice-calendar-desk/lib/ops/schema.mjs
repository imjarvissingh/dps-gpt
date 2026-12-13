// Single source of truth for action input shapes. contracts/ops-api.schema.json is generated from this
// file (scripts/gen-contract.mjs) and tests/ops.test.mjs fails if the two drift.
const uuid = { type:'string', format:'uuid' };
const date = { type:'string', format:'date' };
const line = max => ({ type:'string', minLength:1, maxLength:max });
const object = (properties, required = []) => ({ type:'object', additionalProperties:false, properties, required });
const list = (items, maxItems) => ({ type:'array', items, maxItems });
const limit = { type:'integer', minimum:1, maximum:50 };
const followUp = object({ title:line(200), dueDate:date }, ['title']);

const report = {
  reportDate:date, completed:list(line(500),30), pending:list(line(500),30),
  notes:{ type:'string', maxLength:1000 }, followUps:list(followUp,20)
};

export const actions = {
  draft_daily_report: { kind:'draft', confirm:true, executes:'submit_daily_report', input:object({ departmentId:uuid, ...report }, ['completed','pending']) },
  submit_daily_report: { kind:'write', confirm:true, via:'/api/ops/confirm', input:object({ confirmationId:uuid }, ['confirmationId']) },
  create_task: { kind:'write', confirm:true, input:object({ departmentId:uuid, title:line(200), dueDate:date, reportId:uuid }, ['title']) },
  update_task_status: { kind:'write', confirm:true, input:object({ taskId:uuid, status:{ type:'string', enum:['pending','in_progress','blocked','completed'] }, expectedVersion:{ type:'integer', minimum:1 } }, ['taskId','status','expectedVersion']) },
  list_daily_reports: { kind:'read', input:object({ departmentId:uuid, from:date, to:date, limit }) },
  get_daily_report: { kind:'read', input:object({ reportId:uuid }, ['reportId']) },
  list_pending_tasks: { kind:'read', input:object({ departmentId:uuid, dueBefore:date, limit }) },
  get_department_submission_status: { kind:'read', input:object({ departmentId:uuid, reportDate:date }) },
  get_operations_summary: { kind:'read', input:object({ departmentId:uuid, from:date, to:date }) }
};

export const requests = {
  login: object({ action:{ type:'string', enum:['login'] }, email:line(254), password:line(512) }, ['action','email','password']),
  logout: object({ action:{ type:'string', enum:['logout'] } }, ['action']),
  chat: object({ message:line(2000), clientRequestId:uuid, conversationId:uuid, departmentId:uuid }, ['message','clientRequestId']),
  action: object({ action:{ type:'string', enum:Object.keys(actions) }, input:{ type:'object' }, clientRequestId:uuid }, ['action','input']),
  confirm: object({ confirmationId:uuid, decision:{ type:'string', enum:['approve','cancel'] } }, ['confirmationId','decision'])
};

// What a model may return. No departmentId, role or actor: the server alone decides scope.
const { departmentId:_d1, ...draftInput } = actions.draft_daily_report.input.properties;
export const modelActions = {
  draft_daily_report: object(draftInput, ['completed','pending']),
  create_task: object({ title:line(200), dueDate:date }, ['title']),
  list_pending_tasks: object({}),
  list_daily_reports: object({ from:date, to:date }),
  get_department_submission_status: object({ reportDate:date }),
  get_operations_summary: object({ from:date, to:date })
};
export const modelOutput = object({
  kind:{ type:'string', enum:['proposed_action','clarification'] },
  action:{ type:'string', enum:Object.keys(modelActions) },
  input:{ type:'object' },
  question:line(300)
}, ['kind']);

const UUID = /^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/i;
const isDate = v => /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(Date.parse(v)) && new Date(v+'T00:00:00Z').toISOString().startsWith(v);

// Subset of JSON Schema used above. Returns a list of offending paths; empty means valid.
export function validate(schema, value, path = '$') {
  const bad = why => [path+' '+why];
  if (schema.type === 'object') {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return bad('must be an object');
    if (!schema.properties) return [];
    const missing = (schema.required ?? []).filter(k => !Object.hasOwn(value,k)).map(k => path+'.'+k+' is required');
    return [...missing, ...Object.entries(value).flatMap(([k,v]) =>
      Object.hasOwn(schema.properties,k) ? validate(schema.properties[k], v, path+'.'+k) : [path+'.'+k+' is not allowed'])];
  }
  if (schema.type === 'array') {
    if (!Array.isArray(value)) return bad('must be an array');
    if (value.length > schema.maxItems) return bad('has too many items');
    return value.flatMap((v,i) => validate(schema.items, v, path+'['+i+']'));
  }
  if (schema.type === 'integer') {
    return Number.isInteger(value) && value >= (schema.minimum ?? -Infinity) && value <= (schema.maximum ?? 2147483647) ? [] : bad('is not an allowed integer');
  }
  if (typeof value !== 'string') return bad('must be a string');
  if (schema.enum && !schema.enum.includes(value)) return bad('is not an allowed value');
  if (schema.format === 'uuid' && !UUID.test(value)) return bad('must be a UUID');
  if (schema.format === 'date' && !isDate(value)) return bad('must be a YYYY-MM-DD date');
  if (schema.minLength && value.trim().length < schema.minLength) return bad('is empty');
  if (schema.maxLength !== undefined && value.length > schema.maxLength) return bad('is too long');
  if (value.includes('\u0000')) return bad('contains a NUL character');
  return [];
}
