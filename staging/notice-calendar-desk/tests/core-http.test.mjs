// F6-E1 core administration HTTP route, tenant isolation, persistence, and privacy tests.
// Needs: scripts/testdb.sh reset, then DPS_OPS_TEST_DATABASE=dps_f2a_qa. Skipped otherwise.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import session from '../pages/api/ops/session.js';
import workspaceHandler from '../pages/api/core/workspace.js';
import coreReadHandler from '../pages/api/core/read.js';
import coreWriteHandler from '../pages/api/core/write.js';
import { call } from './ops_helpers.mjs';

const database = process.env.DPS_OPS_TEST_DATABASE;
const password = randomBytes(18).toString('base64url');
const root = resolve(new URL('..', import.meta.url).pathname);

const TA = '10000000-0000-4000-8000-000000000001';
const TB = '10000000-0000-4000-8000-000000000002';
const C1 = 'c0000000-0000-4000-8000-000000000001';
const C3 = 'c0000000-0000-4000-8000-000000000003';
const D_TEACH = 'd0000000-0000-4000-8000-000000000011';
const D_ADMIN = 'd0000000-0000-4000-8000-000000000012';
const D_TB = 'd0000000-0000-4000-8000-000000000021';
const UID_TEACHER = 'a0000000-0000-4000-8000-000000000007';
const UID_INSTADMIN = 'a0000000-0000-4000-8000-000000000023';
const POLICY_V1 = '90000000-0000-4000-8000-000000000001';

async function login(email) {
  const r = await call(session, { body: { action: 'login', email, password } });
  assert.equal(r.code, 200, `${email}: ${JSON.stringify(r.data)}`);
  return r.cookie;
}

test('F6-E1 static privacy & browser-storage checks', () => {
  const files = [
    'lib/core/client.js',
    'pages/admin.js',
    'components/admin/AdminGate.js',
    'components/admin/StaffSection.js',
    'components/admin/CatalogueSection.js',
    'components/admin/HistorySection.js',
    'components/admin/AccessSection.js',
    'components/admin/AuditSection.js'
  ];
  for (const rel of files) {
    const src = readFileSync(resolve(root, rel), 'utf8');
    assert.ok(!/\blocalStorage\b|\bsessionStorage\b|\bindexedDB\b/.test(src), `${rel} must not use durable browser storage`);
  }
});

test('F6-E1 core HTTP routes, tenant isolation, persistence, and role boundaries', {
  skip: !database && 'set DPS_OPS_TEST_DATABASE (scripts/testdb.sh reset)'
}, async () => {
  Object.assign(process.env, { DPS_OPS_TEST_ADAPTER: '1', DPS_OPS_TEST_PASSWORD: password });
  delete process.env.DPS_AI_URL;
  delete process.env.DPS_AI_MODEL;
  assert.match(database, /_(qa|test)$/);

  // 1. Unauthenticated rejection & no-store headers
  const anonWs = await call(workspaceHandler, { method: 'GET' });
  assert.equal(anonWs.code, 401);
  assert.match(String(anonWs.headers.get('Cache-Control') ?? ''), /no-store/);
  const anonRead = await call(coreReadHandler, { body: { action: 'config_registry', input: {} } });
  assert.equal(anonRead.code, 401);
  const anonWrite = await call(coreWriteHandler, { body: { action: 'grant_role', input: { campusId: C1, role: 'hr_reviewer', uid: UID_TEACHER, displayName: 'x' } } });
  assert.equal(anonWrite.code, 401);

  const instCookie = await login('instadmin@example.test');
  const tbCookie = await login('tbinstadmin@example.test');
  const hrCookie = await login('hr@example.test');
  const schedCookie = await login('scheduleadmin@example.test');
  const prodCookie = await login('productadmin@example.test');
  const empCookie = await login('attteacher@example.test');

  // 2. Origin rejection, unknown action, validation failure
  const badOrigin = await call(coreReadHandler, {
    cookie: instCookie,
    headers: { origin: 'https://evil.example', host: 'localhost:3000' },
    body: { action: 'config_registry', input: {} }
  });
  assert.equal(badOrigin.code, 403);
  assert.equal(badOrigin.data?.error?.code, 'origin_rejected');

  const badAction = await call(coreReadHandler, {
    cookie: instCookie,
    body: { action: 'dps_core_write', input: {} }
  });
  assert.equal(badAction.code, 400);

  const badInput = await call(coreReadHandler, {
    cookie: instCookie,
    body: { action: 'list_grants', input: { tenantId: 'not-a-uuid' } }
  });
  assert.equal(badInput.code, 422);

  // 3. Workspace discovery & product_admin / module-only isolation
  const ws = await call(workspaceHandler, { method: 'GET', cookie: instCookie });
  assert.equal(ws.code, 200);
  assert.match(String(ws.headers.get('Cache-Control') ?? ''), /no-store/);
  assert.equal(ws.data.tenants.length, 1);
  assert.equal(ws.data.tenants[0].tenantId, TA);
  assert.ok(ws.data.tenants[0].capabilities.includes('tenant.grants.manage'));

  const prodGrants = await call(coreReadHandler, { cookie: prodCookie, body: { action: 'list_grants', input: { tenantId: TA } } });
  assert.equal(prodGrants.code, 403);
  const empAudit = await call(coreReadHandler, { cookie: empCookie, body: { action: 'audit_history', input: { tenantId: TA } } });
  assert.equal(empAudit.code, 403);
  const empWs = await call(workspaceHandler, { method: 'GET', cookie: empCookie });
  assert.equal(empWs.code, 200);

  // 4. Cross-tenant denial
  const crossGrants = await call(coreReadHandler, { cookie: instCookie, body: { action: 'list_grants', input: { tenantId: TB } } });
  assert.equal(crossGrants.code, 403);
  const crossAssign = await call(coreReadHandler, { cookie: tbCookie, body: { action: 'list_assignments', input: { campusId: C1 } } });
  assert.equal(crossAssign.code, 403);
  const crossCreate = await call(coreWriteHandler, {
    cookie: instCookie,
    body: {
      action: 'create_employee',
      input: { employeeCode: 'X-999', displayName: 'Cross Tenant', category: 'teaching', campusId: C3, departmentId: D_TB, effectiveFrom: '2027-02-01' },
      clientRequestId: randomUUID()
    }
  });
  assert.equal(crossCreate.code, 403);

  // 5. Staff creation, duplicate code 409, and assignment history preservation
  const uniqCode = 'E1-' + randomBytes(2).toString('hex').toUpperCase();
  const created = await call(coreWriteHandler, {
    cookie: instCookie,
    body: {
      action: 'create_employee',
      input: { employeeCode: uniqCode, displayName: 'Sample Admin Created (fictional)', category: 'teaching', campusId: C1, departmentId: D_TEACH, effectiveFrom: '2027-02-01' },
      clientRequestId: randomUUID()
    }
  });
  assert.equal(created.code, 200);
  const empId = created.data.employee.employeeId;
  assert.ok(empId);

  const dup = await call(coreWriteHandler, {
    cookie: instCookie,
    body: {
      action: 'create_employee',
      input: { employeeCode: uniqCode, displayName: 'Duplicate', category: 'teaching', campusId: C1, departmentId: D_TEACH, effectiveFrom: '2027-02-01' },
      clientRequestId: randomUUID()
    }
  });
  assert.equal(dup.code, 409);

  const assigned = await call(coreWriteHandler, {
    cookie: instCookie,
    body: {
      action: 'assign_employee',
      input: { employeeId: empId, campusId: C1, departmentId: D_ADMIN, effectiveFrom: '2027-03-01' },
      clientRequestId: randomUUID()
    }
  });
  assert.equal(assigned.code, 200);

  const histAssign = await call(coreReadHandler, {
    cookie: instCookie,
    body: { action: 'list_assignments', input: { campusId: C1, includeEnded: true } }
  });
  assert.equal(histAssign.code, 200);
  const empRows = histAssign.data.assignments.filter(a => a.employeeId === empId);
  assert.equal(empRows.length, 2);
  assert.ok(empRows.some(a => a.departmentId === D_TEACH && a.effectiveTo === '2027-02-28'));
  assert.ok(empRows.some(a => a.departmentId === D_ADMIN && a.effectiveTo === null));

  // 6. Config registry & policy history + restoration + stale 409
  const reg = await call(coreReadHandler, { cookie: instCookie, body: { action: 'config_registry', input: {} } });
  assert.equal(reg.code, 200);
  assert.equal(reg.data.settings.length, 14);

  const polHist = await call(coreReadHandler, {
    cookie: hrCookie,
    body: { action: 'config_history', input: { kind: 'policy', campusId: C1 } }
  });
  assert.equal(polHist.code, 200);
  assert.ok(polHist.data.versions.length >= 1);

  const restoredPol = await call(coreWriteHandler, {
    cookie: hrCookie,
    body: {
      action: 'restore_version',
      input: { kind: 'policy', sourceVersionId: POLICY_V1, effectiveFrom: '2026-12-28', expectedVersionNo: polHist.data.versions[0].versionNo },
      clientRequestId: randomUUID()
    }
  });
  assert.equal(restoredPol.code, 200, JSON.stringify(restoredPol.data));
  assert.equal(restoredPol.data.restoredFrom, POLICY_V1);

  const stalePol = await call(coreWriteHandler, {
    cookie: hrCookie,
    body: {
      action: 'restore_version',
      input: { kind: 'policy', sourceVersionId: POLICY_V1, effectiveFrom: '2026-12-29', expectedVersionNo: 1 },
      clientRequestId: randomUUID()
    }
  });
  assert.equal(stalePol.code, 409);

  // Schedule history & restore (sched_admin allowed, hr denied)
  const schedHist = await call(coreReadHandler, {
    cookie: schedCookie,
    body: { action: 'config_history', input: { kind: 'schedule', definitionId: 'b0000000-0000-4000-8000-000000000001' } }
  });
  assert.equal(schedHist.code, 200);
  assert.ok(schedHist.data.versions.length >= 1);

  const hrSchedDenied = await call(coreWriteHandler, {
    cookie: hrCookie,
    body: {
      action: 'restore_version',
      input: { kind: 'schedule', sourceVersionId: schedHist.data.versions[0].versionId, effectiveFrom: '2027-04-01', expectedVersion: 1 },
      clientRequestId: randomUUID()
    }
  });
  assert.equal(hrSchedDenied.code, 403);

  // 7. Synthetic role management & self-grant protection
  const selfGrant = await call(coreWriteHandler, {
    cookie: instCookie,
    body: {
      action: 'grant_role',
      input: { campusId: C1, role: 'hr_reviewer', uid: UID_INSTADMIN, displayName: 'Self' },
      clientRequestId: randomUUID()
    }
  });
  assert.equal(selfGrant.code, 403);

  const granted = await call(coreWriteHandler, {
    cookie: instCookie,
    body: {
      action: 'grant_role',
      input: { campusId: C1, role: 'schedule_admin', uid: UID_TEACHER, displayName: 'Sample Teacher (fictional)' },
      clientRequestId: randomUUID()
    }
  });
  assert.equal(granted.code, 200);
  const grantId = granted.data.grant.grantId;

  const revoked = await call(coreWriteHandler, {
    cookie: instCookie,
    body: { action: 'revoke_grant', input: { grantId }, clientRequestId: randomUUID() }
  });
  assert.equal(revoked.code, 200);
  assert.equal(revoked.data.grant.active, false);

  // 8. Audit history reflects persisted changes
  const audit = await call(coreReadHandler, {
    cookie: instCookie,
    body: { action: 'audit_history', input: { tenantId: TA, limit: 50 } }
  });
  assert.equal(audit.code, 200);
  assert.ok(audit.data.events.some(e => e.action === 'create_employee' && e.outcome === 'ok'));
  assert.ok(audit.data.events.some(e => e.action === 'grant_role' && e.outcome === 'ok'));
  assert.ok(audit.data.events.some(e => e.action === 'restore_version' && e.outcome === 'ok'));
});
