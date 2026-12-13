// Tenant and configuration administration actions (F6-B1): the single source for contracts/core-api.schema.json.
// `needs` names the capability the SQL layer enforces; it is documentation, never an authorization check.
// `reuses` marks configuration that is served by an existing attendance action (no duplicate namespace).
import { uuid, date, line, int, bool, oneOf, object } from '../modules/validate.mjs';

export const TENANT_ROLES = ['institution_admin'];
export const GRANTABLE_ROLES = ['dept_reviewer', 'hr_reviewer', 'schedule_admin', 'leadership_reviewer'];
export const TENANT_CAPABILITIES = ['tenant.grants.manage', 'tenant.assignments.manage', 'tenant.audit.read', 'tenant.config.read'];
const employee = { employeeCode:line(24), displayName:line(80), category:oneOf('teaching', 'administration', 'support', 'transport') };

export const readActions = {
  workspaces:       { rpc:'dps_core_read', needs:'any module or tenant access', input:object({}) },
  config_registry:  { rpc:'dps_core_read', needs:'any module or tenant access', input:object({}) },
  list_grants:      { rpc:'dps_core_read', needs:'tenant.grants.manage', input:object({ tenantId:uuid }, ['tenantId']) },
  list_assignments: { rpc:'dps_core_read', needs:'tenant.assignments.manage | campus.read | dept.read', input:object({ campusId:uuid, departmentId:uuid, includeEnded:bool }, ['campusId']) },
  config_history:   { rpc:'dps_core_read', needs:'schedule.read (schedule) | campus.read (policy)', input:object({ kind:oneOf('schedule', 'policy'), definitionId:uuid, campusId:uuid }, ['kind']) },
  audit_history:    { rpc:'dps_core_read', needs:'tenant.audit.read', input:object({ tenantId:uuid, limit:int(1, 200) }, ['tenantId']) }
};

export const writeActions = {
  grant_role:      { rpc:'dps_core_write', needs:'tenant.grants.manage', input:object({ campusId:uuid, role:oneOf(...GRANTABLE_ROLES), departmentId:uuid, uid:uuid, displayName:line(80), expiresOn:date }, ['campusId', 'role', 'uid', 'displayName']) },
  revoke_grant:    { rpc:'dps_core_write', needs:'tenant.grants.manage', input:object({ grantId:uuid }, ['grantId']) },
  create_employee: { rpc:'dps_core_write', needs:'tenant.assignments.manage', input:object({ ...employee, campusId:uuid, departmentId:uuid, effectiveFrom:date }, ['employeeCode', 'displayName', 'category', 'campusId', 'departmentId', 'effectiveFrom']) },
  assign_employee: { rpc:'dps_core_write', needs:'tenant.assignments.manage', input:object({ employeeId:uuid, campusId:uuid, departmentId:uuid, effectiveFrom:date }, ['employeeId', 'campusId', 'departmentId', 'effectiveFrom']) },
  restore_version: { rpc:'dps_core_write', needs:'schedule.write (schedule) | policy.write (policy)', input:object({ kind:oneOf('schedule', 'policy'), sourceVersionId:uuid, effectiveFrom:date, expectedVersion:int(1), expectedVersionNo:int(0) }, ['kind', 'sourceVersionId', 'effectiveFrom']) }
};

// Configuration served by existing, frozen attendance actions. Listed so a dashboard knows where to send it.
export const reusedActions = {
  'departmental/individual schedules': ['dps_att_write.create_schedule', 'dps_att_write.save_schedule_version', 'dps_att_read.list_schedules'],
  'working-day calendar':              ['dps_att_write.save_holiday'],
  'attendance policy thresholds':      ['dps_att_write.save_policy_version']
};

// Lifecycle: draft/validate/preview/review are stages; only some exist. Tests assert this table.
export const lifecycle = {
  draft:    { status:'contract_only', note:'No server-side drafts; the form holds the draft until it is published.' },
  validate: { status:'implemented', note:'Database constraints and the save action validate at publish; contracts validate shape.' },
  preview:  { status:'contract_only', note:'Impact preview (which days would be recalculated) is deferred; every save returns recalculateFrom.' },
  review:   { status:'contract_only', note:'Second-person approval for material changes is deferred until the institution names approvers.' },
  publish:  { status:'implemented', note:'Effective-dated, append-only versions; the optimistic lock rejects stale writers.' },
  audit:    { status:'implemented', note:'dps_core.audit_events (administration) and dps_att.audit_events (attendance); denials carry no tenant.' },
  restore:  { status:'implemented', note:'restore_version creates a NEW version from an earlier one; history is never rewritten.' }
};
