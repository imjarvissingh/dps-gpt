// F6-C: inputs of the migration-008 functions (dps_attm_read / dps_attm_write) and of the server-side calculation
// route. The frozen att-api-1 contract is not edited; this is the additive companion. Unknown fields are rejected.
import { uuid, date, int, object, list } from '../modules/validate.mjs';
import { writeActions } from './schema.mjs';

const weekdays = list(int(1, 7), 7);
export const xRead = {
  overview:       object({ campusId:uuid }, ['campusId']),
  schedule_impact:object({ campusId:uuid, departmentId:uuid, effectiveFrom:date, effectiveTo:date, weekdays }, ['campusId', 'departmentId', 'effectiveFrom']),
  scope_employees:object({ campusId:uuid, departmentId:uuid, from:date, to:date, limit:int(1, 100), offset:int(0, 100000) }, ['campusId']),
  calc_state:     object({ employeeId:uuid, from:date, to:date }, ['employeeId'])
};
export const xWrite = {
  publish_schedule_change:object({ campusId:uuid, departmentId:uuid, expectedVersion:int(1),
    version:writeActions.save_schedule_version.input.properties.version }, ['campusId', 'departmentId', 'version'])
};
export const calculateInput = object({ campusId:uuid, departmentId:uuid, from:date, to:date, offset:int(0, 100000) }, ['campusId', 'from', 'to']);
export const amendInput = object({ employeeId:uuid, workDate:date, reason:{ type:'string', minLength:10, maxLength:500 } }, ['employeeId', 'workDate', 'reason']);
// Never reachable through the generic write route: a calculation is only ever produced by the server-side engine run.
// save_schedule_version: frozen 006 reads the definition before taking the campus lock (lost update, reproduced 4/6 runs); schedule versions go through the locked publish_schedule_change instead.
export const SERVER_ONLY = ['record_calculation', 'amend_calculation', 'save_schedule_version'];
