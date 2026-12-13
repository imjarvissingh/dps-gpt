// Attendance action inputs: the single source for contracts/att-api.schema.json (frozen in F6-B).
// `rpc` names the database function; `needs` names the capability the SQL layer enforces (it is
// documentation here, never an authorization check: the database decides). F6-C adds routes, not actions.
import { uuid, date, instant, line, int, bool, oneOf, object, list } from '../modules/validate.mjs';

export const EVIDENCE = ['simulated_available', 'simulated_location_unavailable', 'simulated_photo_unavailable', 'simulated_needs_review'];
export const PRESENCE = ['present', 'absent', 'on_leave', 'on_duty', 'scheduled_off', 'pending', 'unresolved'];
export const ROLES = ['employee', 'dept_reviewer', 'hr_reviewer', 'schedule_admin', 'leadership_reviewer', 'product_admin'];
const range = { from:date, to:date };
const weekdays = list(int(1, 7), 7);
const shift = object({ start:line(5), end:line(5), breakMinutes:int(0, 240) }, ['start', 'end']);
const version = object({ effectiveFrom:date, effectiveTo:date, weekdays, dayKind:oneOf('work', 'off'), shifts:list(shift, 3),
  graceLateMinutes:int(0, 600), earlyDepartureMinutes:int(0, 600), halfDayThresholdMinutes:int(0, 1440), minWorkingMinutes:int(0, 1440) }, ['effectiveFrom', 'dayKind']);
const calc = { employeeId:uuid, workDate:date, presenceState:oneOf(...PRESENCE), reviewRequired:bool, flags:list(line(60), 40), result:{ type:'object' },
  scheduleVersionId:uuid, policyVersionId:uuid, engineVersion:line(40), inputDigest:line(64), referenceTime:instant };
const calcRequired = ['employeeId', 'workDate', 'presenceState', 'reviewRequired', 'engineVersion', 'inputDigest', 'result'];

export const readActions = {
  my_today:         { rpc:'dps_att_read', needs:'employee', input:object({}) },
  my_history:       { rpc:'dps_att_read', needs:'employee', input:object(range) },
  calc_inputs:      { rpc:'dps_att_read', needs:'employee | dept.read', input:object({ employeeId:uuid, ...range }, ['employeeId']) },
  list_requests:    { rpc:'dps_att_read', needs:'employee | dept.read', input:object({ ...range, state:oneOf('pending', 'approved', 'rejected', 'cancelled', 'revoked'), departmentId:uuid, limit:int(1, 200) }) },
  list_calculations:{ rpc:'dps_att_read', needs:'employee | dept.read', input:object({ ...range, departmentId:uuid, reviewOnly:bool, limit:int(1, 200) }) },
  list_schedules:   { rpc:'dps_att_read', needs:'schedule.read', input:object({ campusId:uuid }, ['campusId']) },
  get_month:        { rpc:'dps_att_read', needs:'month.read', input:object({ campusId:uuid, month:date }, ['campusId', 'month']) }
};

export const writeActions = {
  punch:            { rpc:'dps_att_write', needs:'employee | assisted.punch', idempotent:true, input:object({ type:oneOf('clock_in', 'clock_out'), evidenceStatus:oneOf(...EVIDENCE), employeeId:uuid }, ['type']) },
  create_request:   { rpc:'dps_att_write', needs:'employee', idempotent:true, input:object({ kind:oneOf('leave', 'on_duty', 'correction'), fromDate:date, toDate:date,
    leaveType:oneOf('casual', 'sick', 'earned', 'maternity', 'emergency', 'other'), part:oneOf('full', 'first_half', 'second_half'), partMinutes:int(1, 720),
    dutyType:oneOf('training', 'competition', 'coe_visit', 'bus_trip', 'inter_campus', 'other'), correctionEventType:oneOf('clock_in', 'clock_out'),
    proposedAt:instant, reason:line(500) }, ['kind', 'fromDate', 'reason']) },
  cancel_request:   { rpc:'dps_att_write', needs:'owner', input:object({ requestId:uuid, expectedVersion:int(1) }, ['requestId', 'expectedVersion']) },
  decide_request:   { rpc:'dps_att_write', needs:'request.decide', idempotent:true, input:object({ requestId:uuid, decision:oneOf('approve', 'reject', 'revoke'), reason:line(500), expectedVersion:int(1) }, ['requestId', 'decision', 'expectedVersion']) },
  create_schedule:  { rpc:'dps_att_write', needs:'schedule.write', input:object({ campusId:uuid, kind:oneOf('default', 'department', 'employee', 'event', 'override'), name:line(120),
    departmentId:uuid, employeeId:uuid, employeeIds:list(uuid, 100), version }, ['campusId', 'kind', 'name', 'version']) },
  save_schedule_version: { rpc:'dps_att_write', needs:'schedule.write', input:object({ definitionId:uuid, expectedVersion:int(1), version }, ['definitionId', 'expectedVersion', 'version']) },
  save_policy_version:   { rpc:'dps_att_write', needs:'policy.write', input:object({ campusId:uuid, effectiveFrom:date, expectedVersionNo:int(0), graceLateMinutes:int(0, 600),
    earlyDepartureMinutes:int(0, 600), halfDayThresholdMinutes:int(0, 1440), minWorkingMinutes:int(0, 1440), correctionDeadlineDays:int(0, 90),
    absenceEvaluationMinutes:int(0, 1440), missingClockoutReviewMinutes:int(0, 1440) }, ['campusId', 'effectiveFrom', 'expectedVersionNo']) },
  save_holiday:     { rpc:'dps_att_write', needs:'schedule.write', input:object({ campusId:uuid, date, name:line(120) }, ['campusId', 'date', 'name']) },
  record_calculation: { rpc:'dps_att_write', needs:'calc.record', input:object(calc, calcRequired) },
  amend_calculation:  { rpc:'dps_att_write', needs:'calc.record', input:object({ ...calc, reason:line(500) }, [...calcRequired, 'reason']) },
  finalize_month:   { rpc:'dps_att_write', needs:'month.finalize', input:object({ campusId:uuid, month:date, acknowledgeUnresolved:bool }, ['campusId', 'month']) }
};
