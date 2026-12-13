// Versioned tenant/configuration contract. contracts/core-api.schema.json is generated from this file
// (scripts/gen-module-contracts.mjs); tests/core-contracts.test.mjs fails on drift. Frozen in F6-B1.
import { readActions, writeActions, reusedActions, lifecycle, TENANT_ROLES, GRANTABLE_ROLES, TENANT_CAPABILITIES } from './schema.mjs';
import { errorCodes } from '../ops/contract.mjs';

// Registry ids and status mirror dps_core.config_registry in migration 007 (a test compares them).
export const settings = {
  'org.employee_record':'implemented', 'org.department_assignment':'implemented', 'org.department':'engineering_only', 'org.approval_responsibility':'implemented',
  'attendance.schedule.standing':'implemented', 'attendance.schedule.override':'implemented', 'attendance.calendar.holiday':'implemented',
  'attendance.policy.thresholds':'implemented', 'attendance.leave_categories':'contract_only', 'platform.module_availability':'engineering_only',
  'notifications.preferences':'contract_only', 'public.school_information':'contract_only', 'branding.identity':'contract_only', 'privacy.retention':'contract_only'
};

export const contract = {
  version:'core-api-1',
  rpc:{ read:'dps_core_read(p_session, p_action, p)', write:'dps_core_write(p_session, p_action, p, p_request)' },
  errorCodes, tenantRoles:TENANT_ROLES, grantableRoles:GRANTABLE_ROLES, tenantCapabilities:TENANT_CAPABILITIES,
  tenantAware:{ attendance:true, operations:false, visitor:false, publicKnowledge:false },
  readActions, writeActions, reusedActions, lifecycle, settings
};
