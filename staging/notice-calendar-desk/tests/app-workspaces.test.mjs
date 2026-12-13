import test from 'node:test';
import assert from 'node:assert/strict';
import { canUseAssistant, destinations, landingFor } from '../lib/app/workspaces.mjs';

const campus = (employee, grants = []) => ({ campusId:'c1', employee, grants });
const grant = (role, ...capabilities) => ({ role, capabilities });
const ws = (modules, campuses = [], capabilities = []) => ({ modules, tenants:campuses.length || capabilities.length ? [{ name:'Fictional School', campuses, capabilities }] : [] });

test('module-only accounts land in their authorized workspace', () => {
  assert.equal(landingFor(ws({ operations:false, visitor:[], attendance:['employee'] }, [campus(true)])), '/attendance');
  assert.equal(landingFor(ws({ operations:true, visitor:[], attendance:[] })), '/chat');
  assert.equal(landingFor(ws({ operations:false, visitor:[], attendance:[] })), null);
});

test('capabilities, explicit leadership grant and single tenant determine navigation', () => {
  const leader = ws({ operations:true, visitor:[], attendance:[] }, [campus(true, [grant('leadership_reviewer','campus.read','month.read')])]);
  assert.equal(landingFor(leader), '/leadership');
  const reviewer = ws({ operations:false, visitor:[], attendance:['hr_reviewer'] }, [campus(true, [grant('hr_reviewer','campus.read','month.read')])]);
  assert.equal(landingFor(reviewer), '/hr-attendance');
  const institutionAdmin = ws({ operations:false, visitor:[], attendance:[] }, [], ['tenant.assignments.manage']);
  assert.equal(landingFor(institutionAdmin), '/admin');
  assert.deepEqual(destinations(leader).map(x => x.href), ['/chat','/assistant','/attendance','/hr-attendance','/admin','/leadership']);
  const product = ws({ operations:false, visitor:['product_admin'], attendance:['product_admin'] });
  assert.deepEqual(destinations(product), []);
  const multi = { ...leader, tenants:[...leader.tenants, ...leader.tenants] };
  assert.deepEqual(destinations(multi).map(x => x.href), ['/chat']);
});

test('assistant workspace visibility enforces single-tenant employee or schedule/campus read', () => {
  const emp = ws({ operations:false }, [campus(true)]);
  assert.equal(canUseAssistant(emp), true);
  assert.ok(destinations(emp).some(x => x.href === '/assistant'));
  assert.equal(landingFor(emp), '/attendance');

  const schedReader = ws({ operations:false }, [campus(false, [grant('schedule_admin', 'schedule.read')])]);
  assert.equal(canUseAssistant(schedReader), true);
  assert.ok(destinations(schedReader).some(x => x.href === '/assistant'));

  const campusReader = ws({ operations:false }, [campus(false, [grant('hr_reviewer', 'campus.read')])]);
  assert.equal(canUseAssistant(campusReader), true);
  assert.ok(destinations(campusReader).some(x => x.href === '/assistant'));

  const opsOnly = ws({ operations:true });
  assert.equal(canUseAssistant(opsOnly), false);
  assert.deepEqual(destinations(opsOnly).map(x => x.href), ['/chat']);

  const tenantOnly = ws({ operations:false }, [], ['tenant.assignments.manage']);
  assert.equal(canUseAssistant(tenantOnly), false);
  assert.equal(destinations(tenantOnly).some(x => x.href === '/assistant'), false);

  assert.equal(canUseAssistant(null), false);
  assert.equal(canUseAssistant({ modules:{}, tenants:[] }), false);

  const multiTenant = { ...emp, tenants:[...emp.tenants, ...emp.tenants] };
  assert.equal(canUseAssistant(multiTenant), false);
  assert.equal(destinations(multiTenant).some(x => x.href === '/assistant'), false);
});
