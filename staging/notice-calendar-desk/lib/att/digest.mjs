// Input digest for a stored calculation: a stale snapshot is detectable when the digest of today's
// inputs differs from the digest recorded with it. Separate from policy.mjs so the engine has no node: imports.
import { createHash } from 'node:crypto';
import { addDays } from './policy.mjs';

const canon = v => Array.isArray(v) ? '[' + v.map(canon).join(',') + ']'
  : v && typeof v === 'object' ? '{' + Object.keys(v).sort().map(k => JSON.stringify(k) + ':' + canon(v[k])).join(',') + '}' : JSON.stringify(v);

// Only what can change one day's result: nearby events, requests that cover it, the schedule and policy
// versions in force, and its holiday. Rows are identified by id/version, never by free text.
export function inputDigest(inputs, workDate) {
  const near = [addDays(workDate, -1), workDate, addDays(workDate, 1)];
  const slice = {
    workDate,
    assignments: inputs.assignments,
    versions: (inputs.schedules ?? []).filter(s => s.effectiveFrom <= workDate).map(s => s.versionId).sort(),
    policies: (inputs.policies ?? []).filter(p => p.effectiveFrom <= workDate).map(p => p.id).sort(),
    holidays: (inputs.holidays ?? []).filter(h => near.includes(h.date)),
    events: (inputs.events ?? []).filter(e => near.includes(e.istDate)).map(e => [e.id, e.type, e.at, e.evidence ?? null]),
    requests: (inputs.requests ?? []).filter(q => q.fromDate <= workDate && q.toDate >= workDate).map(q => [q.id, q.kind, q.state, q.part ?? null, q.partMinutes ?? null, q.proposedAt ?? null])
  };
  return createHash('sha256').update(canon(slice)).digest('hex');
}
