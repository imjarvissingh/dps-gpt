// Tenant isolation and workspace discovery through the real session route and real SQL (test adapter). F6-B1.
// Needs: scripts/testdb.sh reset, then DPS_OPS_TEST_DATABASE=dps_f2a_qa. Skipped otherwise.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import session from '../pages/api/ops/session.js';
import action from '../pages/api/ops/action.js';
import { call } from './ops_helpers.mjs';
import { rpc } from '../lib/ops/backend.mjs';

const database = process.env.DPS_OPS_TEST_DATABASE;
const password = randomBytes(18).toString('base64url');
const loopback = { headers:{ host:'localhost:3000' }, socket:{ remoteAddress:'127.0.0.1' } };
const TA = '10000000-0000-4000-8000-000000000001', TB = '10000000-0000-4000-8000-000000000002';
const C1 = 'c0000000-0000-4000-8000-000000000001', C3 = 'c0000000-0000-4000-8000-000000000003';
const parts = cookie => { const [secret, token] = cookie.split('~'); return { secret, token }; };
const code = out => out?.error?.code ?? 'ok';
async function signIn(name) {
  const r = await call(session, { body:{ action:'login', email:name + '@example.test', password } });
  assert.equal(r.code, 200, name + ': ' + JSON.stringify(r.data));
  return { cookie:r.cookie, user:r.data.user, ...parts(r.cookie) };
}
const core = (fn, s, a, p = {}) => rpc(loopback, fn, s.token, { p_session:s.secret, p_action:a, p, ...(fn === 'dps_core_write' && { p_request:randomUUID() }) }).catch(e => ({ error:{ code:e.code } }));
const read = (s, a, p) => core('dps_core_read', s, a, p), write = (s, a, p) => core('dps_core_write', s, a, p);

test('tenant isolation through real sessions', { skip: !database && 'set DPS_OPS_TEST_DATABASE (scripts/testdb.sh reset)' }, async t => {
  Object.assign(process.env, { DPS_OPS_TEST_ADAPTER:'1', DPS_OPS_TEST_PASSWORD:password });
  delete process.env.DPS_AI_URL; delete process.env.DPS_AI_MODEL;
  assert.match(database, /_(qa|test)$/);
  const who = {};
  for (const n of ['instadmin', 'tbinstadmin', 'hr', 'tbhr', 'multihr', 'productadmin', 'maintenance', 'attteacher']) who[n] = await signIn(n);

  await t.test('an institution administrator signs in with no attendance and no operations role', () => {
    assert.deepEqual(who.instadmin.user.departments, []);
  });

  await t.test('workspace discovery tells a client where to go without probing module routes', async () => {
    const w = key => read(who[key], 'workspaces');
    const a = await w('instadmin'), h = await w('hr'), m = await w('multihr'), p = await w('productadmin'), o = await w('maintenance'), e = await w('attteacher');
    assert.deepEqual(a.tenants.map(x => x.tenantId), [TA]);
    assert.ok(a.tenants[0].capabilities.includes('tenant.grants.manage'));
    assert.deepEqual(a.modules.attendance, []);
    assert.deepEqual(h.tenants.map(x => x.tenantId), [TA]);
    assert.deepEqual(m.tenants.map(x => x.tenantId).sort(), [TA, TB]);
    assert.deepEqual(p.tenants[0].campuses[0].grants[0].capabilities, [], 'product administration holds no capability');
    assert.equal(o.modules.operations, true); assert.deepEqual(o.tenants, []);
    assert.equal(e.modules.operations, false); assert.deepEqual(e.modules.attendance, ['employee']);
  });

  await t.test('F6-INT-001: a tenant administrator or module account is refused by operations without losing the session', async () => {
    for (const n of ['instadmin', 'attteacher']) {
      const r = await call(action, { cookie:who[n].cookie, body:{ action:'list_pending_tasks', input:{}, clientRequestId:randomUUID() } });
      assert.equal(r.code, 403, n);
      assert.notEqual(r.cookie, '', n + ' cookie not cleared');
      assert.equal(code(await read(who[n], 'workspaces')), 'ok', n + ' session still valid');
    }
    const r = await call(action, { cookie:who.maintenance.cookie, body:{ action:'list_pending_tasks', input:{}, clientRequestId:randomUUID() } });
    assert.equal(r.code, 200, 'operations staff are unaffected');
  });

  await t.test('cross-tenant access is denied for reads and writes', async () => {
    assert.equal(code(await read(who.instadmin, 'list_grants', { tenantId:TB })), 'forbidden');
    assert.equal(code(await read(who.tbinstadmin, 'list_grants', { tenantId:TA })), 'forbidden');
    assert.equal(code(await read(who.instadmin, 'list_assignments', { campusId:C3 })), 'forbidden');
    assert.equal(code(await read(who.hr, 'list_assignments', { campusId:C3 })), 'forbidden');
    assert.equal(code(await read(who.tbhr, 'list_assignments', { campusId:C1 })), 'forbidden');
    assert.equal(code(await write(who.tbinstadmin, 'grant_role', { campusId:C1, role:'hr_reviewer', uid:randomUUID(), displayName:'x' })), 'forbidden');
    assert.equal(code(await write(who.instadmin, 'create_employee', { campusId:C3, departmentId:'d0000000-0000-4000-8000-000000000021', effectiveFrom:'2027-03-01', employeeCode:'X-1', displayName:'x', category:'teaching' })), 'forbidden');
    assert.equal(code(await write(who.productadmin, 'grant_role', { campusId:C1, role:'hr_reviewer', uid:randomUUID(), displayName:'x' })), 'forbidden');
    assert.equal(code(await write(who.hr, 'grant_role', { campusId:C1, role:'hr_reviewer', uid:randomUUID(), displayName:'x' })), 'forbidden');
  });

  await t.test('the registry is readable and never lists a retroactive or engineering-owned implemented setting', async () => {
    const r = await read(who.hr, 'config_registry');
    assert.equal(r.settings.length, 14);
    assert.ok(r.settings.every(s => s.retroactive === false));
    assert.ok(r.settings.filter(s => s.approval === 'engineering').every(s => s.status !== 'implemented'));
  });

  await t.test('sign-out ends the workspace on a shared device', async () => {
    await call(session, { cookie:who.instadmin.cookie, body:{ action:'logout' } });
    assert.equal(code(await read(who.instadmin, 'workspaces')), 'unauthenticated');
    const stale = await call(action, { cookie:who.instadmin.cookie, body:{ action:'list_pending_tasks', input:{}, clientRequestId:randomUUID() } });
    assert.equal(stale.code, 401); assert.equal(stale.cookie, '');
  });
});
