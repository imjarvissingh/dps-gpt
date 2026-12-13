// conv-api-1 is the source for contracts/conv-api.schema.json. HTTP routes validate
// requests against these definitions; cards consume the same response shapes.
import { uuid, date, instant, line, int, bool, oneOf, object, list, validate as baseValidate } from "../modules/validate.mjs";
import { errorCodes } from "../ops/contract.mjs";

const ref = name => ({ $ref:`#/$defs/${name}` });
const nullable = schema => ({ anyOf:[schema, { type:"null" }] });
const hour = { type:"string", pattern:"^([01]\\d|2[0-3]):[0-5]\\d$" };
const timestamp = { ...instant, format:"date-time" };
const weekdays = list(int(1, 7), 7);
const count = int(0, 100000);
const actionId = oneOf("nav.open_workspace", "att.my_schedule", "att.department_schedule", "att.schedule_history", "att.publish_schedule_change");
const slots = object({ departmentId:uuid, campusId:uuid, start:hour, end:hour, effectiveFrom:date, effectiveTo:date, date });
// A campus ID in a response is descriptive. Request context never supplies authority.
const contextSlots = object({ departmentId:uuid, start:hour, end:hour, effectiveFrom:date, effectiveTo:date, date });
const context = object({ action:ref("actionId"), slots:ref("contextSlots") }, ["action", "slots"]);
const named = object({ id:uuid, name:line(80) }, ["id", "name"]);
const shift = object({ start:hour, end:hour, breakMinutes:int(0, 240) }, ["start", "end"]);
const version = object({ effectiveFrom:date, effectiveTo:date, weekdays, dayKind:oneOf("work", "off"), shifts:list(ref("shift"), 3),
  graceLateMinutes:int(0, 600), earlyDepartureMinutes:int(0, 600), halfDayThresholdMinutes:int(0, 1440), minWorkingMinutes:int(0, 1440) }, ["effectiveFrom", "dayKind"]);
const before = object({ versionId:uuid, versionNo:int(1, 100000), effectiveFrom:date, effectiveTo:nullable(date), weekdays:nullable(weekdays),
  dayKind:oneOf("work", "off"), shifts:list(ref("shift"), 3) }, ["versionId", "versionNo", "effectiveFrom", "dayKind", "shifts"]);
const impact = object({ department:line(80), currentVersion:int(1, 100000), currentFrom:date,
  employeesAffected:{ ...count, description:"Informative count; employee assignments may change before publication." },
  individualOverrides:count, eventSchedules:count, holidaysInRange:count, recordedCalculations:int(0, 10000000),
  sameLevelConflict:bool, reachesFinalizedMonth:bool, startsAfterCurrent:bool },
["department", "currentVersion", "employeesAffected", "sameLevelConflict", "reachesFinalizedMonth", "startsAfterCurrent"]);
const payload = object({ campusId:uuid, departmentId:uuid, expectedVersion:int(1), version:ref("version") },
  ["campusId", "departmentId", "expectedVersion", "version"]);
const preview = object({ before:ref("before"), impact:ref("impact") }, ["before", "impact"]);
const schedule = object({ id:uuid, version:int(1), versionId:uuid, versionNo:int(1, 100000) }, ["id", "version", "versionId", "versionNo"]);
const publishResult = { anyOf:[
  object({ proposalId:uuid, schedule, recalculateFrom:date, returnsToPrevious:bool, replayed:bool },
    ["proposalId", "schedule", "recalculateFrom", "returnsToPrevious"]),
  object({ cancelled:{ const:true } }, ["cancelled"])
] };
const confirmation = object({ confirmationId:uuid, action:{ const:"att.publish_schedule_change" },
  state:oneOf("pending", "executed", "cancelled", "superseded", "conflict", "failed"), department:ref("named"),
  payload:ref("payload"), preview:ref("preview"), expiresAt:timestamp, executedAt:nullable(timestamp), result:nullable(ref("publishResult")) },
["confirmationId", "action", "state", "department", "payload", "preview", "expiresAt"]);
const myScheduleResult = object({ date, outcome:oneOf("resolved", "no_schedule", "conflict", "not_assigned"),
  level:nullable(oneOf("override", "event", "employee", "department", "default")), dayKind:nullable(oneOf("work", "off")),
  shifts:list(ref("shift"), 3), holiday:nullable(object({ name:line(120) }, ["name"])) },
["date", "outcome", "level", "dayKind", "shifts", "holiday"]);
const department = object({ id:uuid, name:line(80), employeeCount:count, current:nullable(ref("before")), upcoming:list(ref("before"), 20) },
  ["id", "name", "current", "upcoming"]);
const departmentScheduleResult = object({ campus:ref("named"), today:date, departments:list(department, 50) }, ["campus", "today", "departments"]);
const historyVersion = object({ versionId:uuid, versionNo:int(1, 100000), effectiveFrom:date, effectiveTo:nullable(date), weekdays:nullable(weekdays),
  dayKind:oneOf("work", "off"), shifts:list(ref("shift"), 3), createdAt:timestamp },
["versionId", "versionNo", "effectiveFrom", "dayKind", "shifts", "createdAt"]);
const historyResult = object({ department:ref("named"), versions:list(historyVersion, 50) }, ["department", "versions"]);
const navResult = object({ href:oneOf("/chat", "/attendance", "/hr-attendance", "/admin", "/leadership"), label:line(40) }, ["href", "label"]);
const link = object({ href:{ type:"string", pattern:"^/[a-z-]+$" }, label:line(60) }, ["href", "label"]);
const source = object({ recordType:oneOf("schedule_version"), id:uuid, at:nullable(timestamp) }, ["recordType", "id"]);
const inference = object({ mode:oneOf("deterministic", "model", "test"), modelId:nullable(line(120)) }, ["mode", "modelId"]);
const errorBody = object({ code:oneOf("invalid_request", "unauthenticated", "forbidden", "origin_rejected", "not_found", "method_not_allowed",
  "conflict", "confirmation_expired", "validation_failed", "rate_limited", "inference_unavailable", "service_unavailable"),
  message:line(600), fields:list(line(120), 20) }, ["code", "message"]);
const actionProposal = object({ action:ref("actionId"), input:ref("slots") }, ["action", "input"]);
const readResult = { anyOf:[ref("myScheduleResult"), ref("departmentScheduleResult"), ref("historyResult"), ref("navResult")] };
const responseFields = { conversationId:uuid, messageId:uuid, status:oneOf("clarification_required", "awaiting_confirmation", "completed"),
  assistantMessage:line(1200), actionProposal:nullable(actionProposal), confirmation:nullable(ref("confirmation")),
  result:nullable(readResult), links:list(ref("link"), 4), sources:list(ref("source"), 50), context:nullable(ref("context")),
  inference:ref("inference"), error:nullable(ref("errorBody")) };
const responseRequired = Object.keys(responseFields);

export const definitions = {
  actionId, slots, contextSlots, context, named, shift, version, before, impact, payload, preview, publishResult, confirmation,
  myScheduleResult, departmentScheduleResult, historyResult, navResult, link, source, inference, errorBody,
  "conversation-request":{ ...object({ message:{ ...line(500), pattern:"\\S" }, clientRequestId:uuid, conversationId:uuid, context:ref("context") }, ["clientRequestId"]),
    anyOf:[{ required:["message"] }, { required:["context"] }] },
  "intent-proposal":object({ kind:oneOf("proposed_action", "clarification", "unsupported", "refused"), action:ref("actionId"),
    slots:ref("slots"), question:line(300), missing:list(line(60), 8) }, ["kind"]),
  "conversation-response":object(responseFields, responseRequired),
  "clarification-response":object({ ...responseFields, status:{ const:"clarification_required" }, confirmation:{ type:"null" }, result:{ type:"null" } }, responseRequired),
  "readonly-result":object({ ...responseFields, status:{ const:"completed" }, confirmation:{ type:"null" } }, responseRequired),
  "configuration-preview":ref("confirmation"),
  "confirmation-request":object({ confirmationId:uuid, decision:oneOf("approve", "cancel") }, ["confirmationId", "decision"]),
  "confirmation-response":object({ status:{ const:"completed" }, confirmation:ref("confirmation"), result:ref("publishResult") },
    ["status", "confirmation", "result"]),
  "error-envelope":object({ status:{ const:"failed" }, error:ref("errorBody") }, ["status", "error"]),
  "workspace-navigation":ref("navResult"),
  "capability-metadata":object({ id:ref("actionId"), label:line(60), labelHi:line(60), examples:list(line(500), 4),
    kind:oneOf("read", "write"), riskClass:oneOf("A0", "A3"), needsHint:oneOf("any", "employee", "schedule.read", "schedule.write") },
    ["id", "label", "examples", "kind", "riskClass", "needsHint"])
};

export const contract = {
  $schema:"https://json-schema.org/draft/2020-12/schema", $id:"conv-api-1", version:"conv-api-1",
  title:"DPS-GPT conversational contracts, conv-api-1", errorCodes, $defs:definitions
};

// The shared validator handles primitives; this narrow layer resolves refs, nullable
// alternatives and status invariants that the existing subset cannot express.
function validateShape(schema, value, path) {
  if (schema.$ref) {
    const name = schema.$ref.split("/").at(-1);
    const errors = validateShape(definitions[name], value, path);
    return errors.length ? errors : validateSemantics(name, value);
  }
  if (schema.anyOf) {
    const { anyOf, ...base } = schema;
    if (Object.keys(base).length) {
      const errors = validateShape(base, value, path);
      if (errors.length) return errors;
    }
    const variants = anyOf.map(option => validateShape(option, value, path));
    if (variants.some(errors => errors.length === 0)) return [];
    return variants.sort((a, b) => a.length - b.length || b[0].length - a[0].length)[0];
  }
  if (schema.required && !schema.type) return schema.required.filter(key => !Object.hasOwn(value, key))
    .map(key => path + "." + key + " is required");
  if (Object.hasOwn(schema, "const")) return value === schema.const ? [] : [path + " is not an allowed value"];
  if (schema.type === "null") return value === null ? [] : [path + " must be null"];
  if (schema.type === "object") {
    if (!value || typeof value !== "object" || Array.isArray(value)) return [path + " must be an object"];
    const missing = (schema.required ?? []).filter(key => !Object.hasOwn(value, key)).map(key => path + "." + key + " is required");
    const fields = Object.entries(value).flatMap(([key, item]) => Object.hasOwn(schema.properties, key)
      ? validateShape(schema.properties[key], item, path + "." + key) : [path + "." + key + " is not allowed"]);
    return [...missing, ...fields];
  }
  if (schema.type === "array") {
    if (!Array.isArray(value)) return [path + " must be an array"];
    if (value.length > schema.maxItems) return [path + " has too many items"];
    return value.flatMap((item, index) => validateShape(schema.items, item, path + "[" + index + "]"));
  }
  if (schema.pattern && (typeof value !== "string" || !new RegExp(schema.pattern).test(value))) return [path + " has invalid format"];
  return baseValidate(schema.format === "date-time" ? { ...schema, format:"instant" } : schema, value, path);
}

function validateSemantics(name, value) {
  if (name === "conversation-request" && !Object.hasOwn(value, "message") && !Object.hasOwn(value, "context"))
    return ["$.message or $.context is required"];
  if (name === "conversation-response" || name === "clarification-response" || name === "readonly-result") {
    if (value.error !== null) return ["$.error belongs in an error-envelope"];
    if (value.status === "clarification_required" && (value.confirmation !== null || value.result !== null)) return ["$.status conflicts with result"];
    if (value.status === "awaiting_confirmation" && (value.confirmation?.state !== "pending" || value.result !== null ||
      value.actionProposal?.action !== "att.publish_schedule_change")) return ["$.confirmation must be pending"];
    if (value.status === "completed" && (value.confirmation !== null || value.context !== null ||
      (value.actionProposal && value.result === null))) return ["$.status conflicts with result"];
    if (value.status === "completed" && value.actionProposal) {
      const key = { "nav.open_workspace":"href", "att.my_schedule":"outcome",
        "att.department_schedule":"departments", "att.schedule_history":"versions" }[value.actionProposal.action];
      if (!key || !Object.hasOwn(value.result, key)) return ["$.result does not match the action"];
    }
    if (value.status === "completed" && !value.actionProposal && value.result !== null)
      return ["$.result requires an action"];
  }
  if (name === "confirmation" || name === "configuration-preview") {
    if (value.state === "pending" && (value.result != null || value.executedAt != null)) return ["$.result must be null while pending"];
    if (value.state === "executed" && (!value.result?.schedule || !value.executedAt ||
      value.result.proposalId !== value.confirmationId)) return ["$.result requires a persisted schedule"];
    if (["cancelled", "superseded", "conflict", "failed"].includes(value.state) &&
      (value.result != null || value.executedAt != null)) return ["$.result must be null unless executed"];
  }
  if (name === "confirmation-response") {
    if (value.confirmation.state === "executed") {
      if (!value.result.schedule || value.result.cancelled === true || value.result.proposalId !== value.confirmation.confirmationId)
        return ["$.result requires the persisted schedule for this confirmation"];
      if (value.result.schedule.versionId !== value.confirmation.result?.schedule?.versionId)
        return ["$.result differs from the stored schedule"];
    } else if (value.confirmation.state === "cancelled") {
      if (Object.keys(value.result).length !== 1 || value.result.cancelled !== true) return ["$.result must be cancellation only"];
    } else return ["$.confirmation.state cannot complete a decision"];
  }
  return [];
}

export function validate(name, value) {
  const schema = definitions[name];
  if (!schema) throw new Error("Unknown conversational contract: " + name);
  const errors = validateShape(schema, value, "$");
  if (errors.length) return errors;
  return validateSemantics(name, value);
}
