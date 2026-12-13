// Contract integrity for the tenant/configuration layer (F6-B1): generated file matches source, every database action is
// published and nothing else, schemas are strict, the registry in the contract matches the registry in the migration,
// and the frozen contracts are untouched.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { contract as core, settings } from '../lib/core/contract.mjs';
import { contract as att } from '../lib/att/contract.mjs';
import { validate } from '../lib/modules/validate.mjs';

const text = rel => readFileSync(new URL(rel, import.meta.url), 'utf8');
const sql = text('../migrations/007_tenant_configuration.sql');
const fn = name => sql.slice(sql.indexOf('create function public.' + name + '('), sql.indexOf('\nend $$;', sql.indexOf('create function public.' + name + '(')));
const dispatched = body => new Set([...body.matchAll(/p_action (?:=|in) (?:'([a-z_]+)'|\(([^)]*)\))/g)]
  .flatMap(m => m[1] ? [m[1]] : [...m[2].matchAll(/'([a-z_]+)'/g)].map(x => x[1])));
const same = (a, b, what) => assert.deepEqual([...a].sort(), [...b].sort(), what);
const sha = rel => createHash('sha256').update(readFileSync(new URL(rel, import.meta.url))).digest('hex');

test('the published core contract matches its source and is versioned', () => {
  assert.deepEqual(JSON.parse(text('../contracts/core-api.schema.json')), JSON.parse(JSON.stringify(core)));
  assert.equal(core.version, 'core-api-1');
});

test('frozen contracts are untouched by F6-B1', () => {
  assert.equal(sha('../contracts/ops-api.schema.json'), 'eea291d064d954317ea7a579bd53cda4dec38ac50c1998c3a6016afdff0f55e8');
  assert.equal(att.version, 'att-api-1');
  assert.equal(JSON.parse(text('../contracts/att-api.schema.json')).version, 'att-api-1');
});

test('every database action is published, and every published action exists in the database', () => {
  same(dispatched(fn('dps_core_read')), Object.keys(core.readActions), 'read');
  same(dispatched(fn('dps_core_write')), Object.keys(core.writeActions), 'write');
  assert.deepEqual([...new Set(Object.values(core.readActions).map(a => a.rpc))], ['dps_core_read']);
  assert.deepEqual([...new Set(Object.values(core.writeActions).map(a => a.rpc))], ['dps_core_write']);
});

test('schemas are strict and accept no actor or credential from the client', () => {
  const actorFields = /^(userId|actor|token|secret|password|email|phone|createdBy|decidedBy|recordedBy)$/i;
  const walk = (s, path) => s?.properties ? Object.entries(s.properties).flatMap(([k, v]) => [...(actorFields.test(k) ? [path + '.' + k] : []), ...walk(v, path + '.' + k)]) : [];
  for (const [name, a] of [...Object.entries(core.readActions), ...Object.entries(core.writeActions)]) {
    assert.equal(a.input.additionalProperties, false, name);
    assert.ok(validate(a.input, { surprise:1 }).some(m => /not allowed/.test(m)), name);
    assert.deepEqual(walk(a.input, name), [], name);
  }
  // `uid` and `role` appear only as the TARGET of a grant made by an authorized administrator (never as the actor).
  const withUid = Object.entries(core.writeActions).filter(([, a]) => 'uid' in a.input.properties || 'role' in a.input.properties).map(([n]) => n);
  assert.deepEqual(withUid, ['grant_role']);
  assert.ok(!core.grantableRoles.includes('institution_admin') && !core.grantableRoles.includes('product_admin'), 'privileged roles are not grantable');
});

test('validation: out-of-range, wrong type and unknown role are rejected', () => {
  const s = core.writeActions;
  assert.ok(validate(s.grant_role.input, { campusId:'x', role:'product_admin', uid:'y', displayName:'n' }).length);
  assert.ok(validate(s.create_employee.input, { employeeCode:'A', displayName:'n', category:'astronaut', campusId:'c', departmentId:'d', effectiveFrom:'2027-01-01' }).length);
  assert.deepEqual(validate(s.revoke_grant.input, { grantId:'a0000000-0000-4000-8000-000000000001' }), []);
  assert.ok(validate(core.readActions.audit_history.input, { tenantId:'a0000000-0000-4000-8000-000000000001', limit:1000 }).length);
});

test('the setting registry in the contract equals the registry in the migration', () => {
  const rows = [...sql.matchAll(/^ \('([a-z_.]+)',.*'(implemented|contract_only|engineering_only)', '[^']*'\)[,;]$/gm)].map(m => [m[1], m[2]]);
  assert.deepEqual(Object.fromEntries(rows), settings);
  assert.equal(rows.length, 14);
});

test('reused attendance actions exist; nothing is duplicated into the core namespace', () => {
  const have = new Set([...Object.keys(att.readActions).map(a => 'dps_att_read.' + a), ...Object.keys(att.writeActions).map(a => 'dps_att_write.' + a)]);
  for (const [what, list] of Object.entries(core.reusedActions)) for (const a of list) assert.ok(have.has(a), what + ': ' + a);
  for (const name of ['create_schedule', 'save_schedule_version', 'save_policy_version', 'save_holiday', 'list_schedules']) assert.ok(!(name in core.readActions) && !(name in core.writeActions), name);
});

test('lifecycle states are honest: deferred stages are marked contract_only', () => {
  assert.deepEqual(Object.fromEntries(Object.entries(core.lifecycle).map(([k, v]) => [k, v.status])),
    { draft:'contract_only', validate:'implemented', preview:'contract_only', review:'contract_only', publish:'implemented', audit:'implemented', restore:'implemented' });
  assert.deepEqual(core.tenantAware, { attendance:true, operations:false, visitor:false, publicKnowledge:false });
});
