// Client-visible metadata for registered conversational actions.
// Suggestion visibility is a presentation hint only; backend authorization remains authoritative.

export const PUBLIC_ACTIONS = Object.freeze([
  Object.freeze({
    id: 'att.my_schedule',
    label: 'Show my schedule for a date',
    labelHi: 'मेरा समय देखें',
    examples: ['Show my schedule for 28 December', 'मेरा आज का समय दिखाएं'],
    kind: 'read',
    riskClass: 'A0',
    needsHint: 'employee'
  }),
  Object.freeze({
    id: 'att.department_schedule',
    label: 'Show the department schedule',
    labelHi: 'विभाग का समय देखें',
    examples: ['Show the teaching department schedule', 'Teaching विभाग का समय बताएं'],
    kind: 'read',
    riskClass: 'A0',
    needsHint: 'schedule.read'
  }),
  Object.freeze({
    id: 'att.schedule_history',
    label: 'Show schedule configuration history',
    labelHi: 'समय बदलाव इतिहास देखें',
    examples: ['Show teaching schedule history', 'Teaching समय बदलाव इतिहास'],
    kind: 'read',
    riskClass: 'A0',
    needsHint: 'schedule.read'
  }),
  Object.freeze({
    id: 'att.publish_schedule_change',
    label: 'Prepare a department working-hours change',
    labelHi: 'विभाग के समय में बदलाव तैयार करें',
    examples: [
      'Change the teaching department\'s working hours to 8 AM–3 PM from December 28.',
      'Teaching विभाग का समय 28 दिसंबर से 8 बजे से 3 बजे तक बदलें।'
    ],
    kind: 'write',
    riskClass: 'A3',
    needsHint: 'schedule.write'
  }),
  Object.freeze({
    id: 'nav.open_workspace',
    label: 'Open an authorized workspace',
    labelHi: 'अधिकृत कार्यक्षेत्र खोलें',
    examples: ['Open HR Attendance', 'Open My Attendance'],
    kind: 'read',
    riskClass: 'A0',
    needsHint: 'any'
  })
]);

export function capabilityHintsOf(ws) {
  const tenants = ws?.tenants ?? [];
  if (tenants.length !== 1) {
    return { employee: false, caps: new Set() };
  }
  const campuses = tenants[0].campuses ?? [];
  const employee = campuses.some(c => Boolean(c.employee));
  const caps = new Set(campuses.flatMap(c => (c.grants ?? []).flatMap(g => g.capabilities ?? [])));
  return { employee, caps };
}

export function isActionHintVisible(action, ws) {
  const { employee, caps } = capabilityHintsOf(ws);
  if (action.needsHint === 'any') return employee || caps.has('schedule.read') || caps.has('campus.read');
  if (action.needsHint === 'employee') return employee;
  if (action.needsHint === 'schedule.read') return caps.has('schedule.read') || caps.has('campus.read');
  if (action.needsHint === 'schedule.write') return caps.has('schedule.write');
  return false;
}

export function visibleSuggestions(ws, limit = 4) {
  return PUBLIC_ACTIONS.filter(action => isActionHintVisible(action, ws)).slice(0, limit);
}
