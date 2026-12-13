// Versioned attendance API contract. contracts/att-api.schema.json is generated from this file
// (scripts/gen-module-contracts.mjs); tests/module-contracts.test.mjs fails on drift. Frozen in F6-B:
// a change to an existing action, enum or error code is a new contract version, never an edit.
import { readActions, writeActions, EVIDENCE, PRESENCE, ROLES } from './schema.mjs';
import { ENGINE_VERSION, LEVELS } from './policy.mjs';
import { errorCodes } from '../ops/contract.mjs';

export const contract = {
  version:'att-api-1', engine:ENGINE_VERSION,
  rpc:{ read:'dps_att_read(p_session, p_action, p)', write:'dps_att_write(p_session, p_action, p, p_request)' },
  errorCodes, roles:ROLES, evidenceStatuses:EVIDENCE, presenceStates:PRESENCE, scheduleLevels:LEVELS,
  calculationStates:['complete', 'provisional'],
  readActions, writeActions
};
