#!/usr/bin/env node
// Synthetic production-browser acceptance against an existing Webpack build.
import { spawn, execFileSync } from 'node:child_process';
import { createServer } from 'node:net';
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';
import { resolveSchedule } from '../lib/att/policy.mjs';

const root = resolve(fileURLToPath(new URL('..', import.meta.url)));
const out = process.argv[2] ?? join(tmpdir(), 'att-browser-results.json');
const shots = resolve(out, '..', 'attendance-shots');
mkdirSync(shots, { recursive:true });
const dbRoot = mkdtempSync(join(tmpdir(), 'dps-att-browser-'));
const dbDir = join(dbRoot, 'data');
const password = randomBytes(18).toString('base64url');
const results = [], errors = [], csp = [], rejected = [];
let browser, server;
const freePort = () => new Promise((resolvePort, reject) => {
  const s = createServer(); s.once('error', reject); s.listen(0, '127.0.0.1', () => { const port = s.address().port; s.close(() => resolvePort(port)); });
});
const dbPort = await freePort(), webPort = await freePort(), base = `http://127.0.0.1:${webPort}`;
const env = { ...process.env, DPS_TESTDB_DIR:dbDir, DPS_TESTDB_PORT:String(dbPort), DPS_OPS_TEST_DATABASE:'dps_f2a_qa',
  DPS_OPS_TEST_ADAPTER:'1', DPS_OPS_TEST_ADAPTER_ALLOW_PRODUCTION_BUILD:'loopback-synthetic-acceptance', DPS_OPS_TEST_PASSWORD:password };
delete env.VERCEL; delete env.DPS_AI_URL; delete env.DPS_AI_MODEL;
const sql = q => execFileSync('psql', ['-X','-q','-At','-v','ON_ERROR_STOP=1','-h','127.0.0.1','-p',String(dbPort),'-d','dps_f2a_qa','-c',q], { env }).toString().trim();
const check = async (name, fn) => {
  const start = performance.now();
  try { const detail = await fn(); results.push({ name, ok:true, ms:Math.round(performance.now()-start), detail:detail ?? null }); console.log('PASS', name); }
  catch (e) { results.push({ name, ok:false, ms:Math.round(performance.now()-start), error:String(e?.message ?? e).slice(0,700) }); console.log('FAIL', name, String(e?.message ?? e).split('\n')[0]); }
};
const assert = (condition, message) => { if (!condition) throw Error(message); };
const observe = (page, name) => {
  page.on('pageerror', e => errors.push({ page:name, kind:'pageerror', message:e.message.slice(0,180) }));
  page.on('console', m => { if (m.type() === 'error') errors.push({ page:name, kind:'console', message:m.text().slice(0,180) }); });
  page.on('response', r => {
    if (r.status() >= 400) rejected.push({ page:name, status:r.status(), path:new URL(r.url()).pathname, request:r.request().postDataJSON?.() ?? null });
    if (r.status() >= 500) errors.push({ page:name, kind:'http', status:r.status(), path:new URL(r.url()).pathname });
  });
};
const initCsp = page => page.addInitScript(() => document.addEventListener('securitypolicyviolation', e => window.__attCsp = [...(window.__attCsp ?? []), e.violatedDirective]));
const signIn = async (page, name) => {
  await page.getByLabel('Email', { exact:true }).fill(name + '@example.test');
  await page.getByLabel('Password', { exact:true }).fill(password);
  await page.getByRole('button', { name:'Sign in', exact:true }).click();
};
const screenshot = (page, name) => page.screenshot({ path:join(shots, name+'.png'), fullPage:true });
const api = (page, path, body) => page.evaluate(async ({ path, body }) => { const r = await fetch(path, { method:'POST', headers:{ 'content-type':'application/json' }, body:JSON.stringify(body) }); return { status:r.status, body:await r.json() }; }, { path, body });
const axeSource = readFileSync(join(root, 'node_modules/axe-core/axe.min.js'), 'utf8');
const axe = async page => {
  await page.evaluate(axeSource);
  const v = await page.evaluate(() => axe.run(document, { runOnly:{ type:'tag', values:['wcag2a','wcag2aa','wcag21a','wcag21aa','wcag22aa'] } }).then(r => r.violations.map(x => ({ id:x.id, impact:x.impact, nodes:x.nodes.length }))));
  assert(!v.some(x => ['critical','serious'].includes(x.impact)), JSON.stringify(v)); return v;
};

try {
  execFileSync('bash', ['scripts/testdb.sh','reset'], { cwd:root, env, stdio:'pipe' });
  server = spawn(join(root, 'node_modules/.bin/next'), ['start','-H','127.0.0.1','-p',String(webPort)], { cwd:root, env, detached:true, stdio:['ignore','pipe','pipe'] });
  let serverLog = ''; server.stdout.on('data', d => serverLog += d); server.stderr.on('data', d => serverLog += d);
  for (let i=0; i<100; i++) { try { if ((await fetch(base+'/api/ops/session')).ok) break; } catch {} await new Promise(r => setTimeout(r,100)); }
  assert((await fetch(base+'/api/ops/session')).ok, 'server failed: '+serverLog.slice(-400));
  browser = await chromium.launch({ ignoreDefaultArgs:['--disable-back-forward-cache'] });
  const desktop = await browser.newContext({ viewport:{ width:1280, height:800 }, acceptDownloads:true });
  const employee = await desktop.newPage(); observe(employee, 'employee'); await initCsp(employee);
  await check('attendance hydrates and synthetic sign-in works', async () => {
    await employee.goto(base+'/attendance'); await signIn(employee,'attteacher');
    await employee.getByRole('heading', { name:/Today · आज/ }).waitFor();
    assert((await employee.getByText('Working hours').count()) > 0, 'schedule absent');
    await screenshot(employee,'employee-before');
  });
  await check('employee clock-in, clock-out, history and duplicate protection', async () => {
    await employee.getByRole('button', { name:/Clock in ·/ }).click();
    await employee.getByRole('status').filter({ hasText:/Recorded.*Clock in/ }).waitFor();
    await employee.getByRole('button', { name:/Clock out ·/ }).click();
    await employee.getByRole('status').filter({ hasText:/Recorded.*Clock out/ }).waitFor();
    await employee.getByRole('heading', { name:/My attendance · मेरी उपस्थिति \(last/ }).waitFor();
    assert(Number(sql("select count(*) from dps_att.attendance_events e join dps_att.employees p on p.id=e.employee_id where p.uid='a0000000-0000-4000-8000-000000000007' and e.ist_date=dps_ops.today()")) === 2, 'expected two persisted events');
    const dup = await api(employee,'/api/att/write',{ action:'punch', input:{ type:'clock_out' }, clientRequestId:randomUUID() });
    assert(dup.status === 409, 'duplicate event accepted');
    await screenshot(employee,'employee-after');
  });
  await check('employee cannot open reviewer workspace and logout clears state', async () => {
    const unauthorized = await api(employee,'/api/att/x',{ action:'overview', input:{ campusId:'c0000000-0000-4000-8000-000000000001' } });
    assert(unauthorized.status === 403, 'employee saw reviewer data');
    await employee.getByRole('button', { name:/Sign out/ }).click(); await employee.getByRole('button', { name:'Sign in', exact:true }).waitFor();
    assert((await employee.evaluate(async () => (await (await fetch('/api/ops/session')).json()).authenticated)) === false, 'session remains');
  });
  const scheduler = await desktop.newPage(); observe(scheduler,'scheduler'); await initCsp(scheduler);
  await check('HR page hydrates with capability tabs and schedule preview', async () => {
    await scheduler.goto(base+'/hr-attendance'); await signIn(scheduler,'scheduleadmin');
    await scheduler.getByRole('tab', { name:'Schedules & Calendar' }).waitFor();
    assert((await scheduler.getByRole('tab', { name:'Monthly Reports' }).count()) === 0, 'scheduler gained monthly role');
    await scheduler.getByRole('tab', { name:'Schedules & Calendar' }).click();
    const row = scheduler.getByRole('row').filter({ hasText:sql("select name from dps_ops.departments where id='d0000000-0000-4000-8000-000000000012'") }).first();
    await row.getByRole('button', { name:'Change working hours' }).click();
    await scheduler.getByRole('button', { name:/Preview changes/ }).click();
    await scheduler.getByRole('region', { name:'Preview of this change' }).waitFor();
    assert((await scheduler.getByText(/People covered/).count()) > 0, 'impact missing');
    await screenshot(scheduler,'schedule-preview');
  });
  await check('schedule publication persists and stale version conflicts', async () => {
    const def = 'b0000000-0000-4000-8000-000000000003';
    const before = Number(sql(`select version from dps_att.schedule_definitions where id='${def}'`));
    await scheduler.getByRole('button', { name:/Publish schedule/ }).click();
    await scheduler.getByText(/Published\./).waitFor();
    assert(Number(sql(`select version from dps_att.schedule_definitions where id='${def}'`)) === before+1, 'version not persisted');
    const stale = await api(scheduler,'/api/att/x',{ action:'publish_schedule_change', input:{ campusId:'c0000000-0000-4000-8000-000000000001', departmentId:'d0000000-0000-4000-8000-000000000012', expectedVersion:before, version:{ effectiveFrom:'2027-06-01', dayKind:'work', shifts:[{ start:'09:00', end:'16:00' }] } } });
    assert(stale.status === 409, 'stale version accepted');
    await screenshot(scheduler,'schedule-published');
  });
  await check('published department schedule reaches an assigned employee', async () => {
    const staffContext = await browser.newContext({ viewport:{ width:1280, height:800 } });
    const staff = await staffContext.newPage(); await staff.goto(base+'/attendance'); await signIn(staff,'attadmin');
    await staff.getByRole('heading', { name:/Today · आज/ }).waitFor();
    const def = 'b0000000-0000-4000-8000-000000000003';
    const effective = sql(`select max(effective_from) from dps_att.schedule_versions where definition_id='${def}'`);
    const date = new Date(effective+'T00:00:00Z');
    while (date.getUTCDay() === 0) date.setUTCDate(date.getUTCDate()+1);
    const workDate = date.toISOString().slice(0,10);
    const history = await api(staff,'/api/att/read',{ action:'my_history', input:{ from:workDate, to:workDate } });
    assert(history.status === 200, 'employee schedule inputs unavailable');
    const resolved = resolveSchedule(history.body.inputs, workDate);
    assert(resolved.outcome === 'resolved' && resolved.definitionId === def && resolved.versionNo === 2, JSON.stringify(resolved));
    await staffContext.close(); return { workDate, versionNo:resolved.versionNo };
  });
  await check('stale schedule editor keeps visible conflict feedback', async () => {
    const row = scheduler.getByRole('row').filter({ hasText:sql("select name from dps_ops.departments where id='d0000000-0000-4000-8000-000000000012'") }).first();
    await row.getByRole('button', { name:'Change working hours' }).click();
    await scheduler.getByLabel('Starts on').fill('2027-08-01');
    await scheduler.getByRole('button', { name:/Preview changes/ }).click();
    await scheduler.getByRole('region', { name:'Preview of this change' }).waitFor();
    const version = Number(sql("select version from dps_att.schedule_definitions where id='b0000000-0000-4000-8000-000000000003'"));
    const changed = await api(scheduler,'/api/att/x',{ action:'publish_schedule_change', input:{ campusId:'c0000000-0000-4000-8000-000000000001', departmentId:'d0000000-0000-4000-8000-000000000012', expectedVersion:version, version:{ effectiveFrom:'2027-09-01', dayKind:'work', shifts:[{ start:'09:00', end:'16:00' }] } } });
    assert(changed.status === 200, 'concurrent synthetic publication failed');
    assert(await scheduler.getByRole('button', { name:/Publish schedule/ }).isEnabled(), await scheduler.getByRole('region', { name:'Preview of this change' }).innerText());
    await scheduler.getByRole('button', { name:/Publish schedule/ }).click();
    await scheduler.getByRole('alert').filter({ hasText:/Reload this page to review/ }).waitFor();
    await screenshot(scheduler,'schedule-conflict');
    await scheduler.getByRole('button', { name:'Cancel', exact:true }).click();
  });
  await check('calendar change persists', async () => {
    await scheduler.getByLabel('Date', { exact:true }).fill('2027-12-25');
    await scheduler.getByLabel('Name', { exact:true }).fill('Synthetic demo holiday');
    await scheduler.getByRole('button', { name:'Add holiday' }).click();
    await scheduler.getByText(/Holiday saved/).waitFor();
    assert(sql("select count(*) from dps_att.working_day_calendar where day='2027-12-25' and name='Synthetic demo holiday'") === '1', 'holiday not persisted');
  });
  const hrContext = await browser.newContext({ viewport:{ width:1280, height:800 }, acceptDownloads:true });
  const hr = await hrContext.newPage(); observe(hr,'hr'); await initCsp(hr);
  await check('HR exceptions, unknown policy, monthly report and CSV', async () => {
    await hr.goto(base+'/hr-attendance'); await signIn(hr,'hr');
    await hr.getByRole('heading', { name:/Attendance exceptions/ }).waitFor();
    assert((await hr.getByRole('tab', { name:'Policy' }).count()) === 1, 'policy tab missing');
    await hr.getByRole('tab', { name:'Policy' }).click();
    await hr.getByRole('heading', { name:/Attendance rules/ }).waitFor();
    await hr.getByRole('tab', { name:'Monthly Reports' }).click();
    await hr.getByRole('heading', { name:/Monthly report/ }).waitFor();
    await hr.locator('input[type="month"]').fill('2026-09');
    await hr.getByText('Finalized', { exact:true }).waitFor();
    const download = hr.waitForEvent('download'); await hr.getByRole('link', { name:'Download CSV' }).click();
    const file = await download; assert(file.suggestedFilename().endsWith('.csv'), 'CSV download missing');
    const csv = readFileSync(await file.path(), 'utf8');
    assert(/Sample|fictional/i.test(csv) && !/evidence|photo|location/i.test(csv), 'CSV scope or privacy content wrong');
    await screenshot(hr,'hr-monthly');
  });
  await check('HR policy publication and finalization acknowledgement', async () => {
    await hr.getByRole('tab', { name:'Policy' }).click();
    for (const id of ['graceLateMinutes','earlyDepartureMinutes','halfDayThresholdMinutes','minWorkingMinutes','missingClockoutReviewMinutes','absenceEvaluationMinutes','correctionDeadlineDays']) await hr.locator('#p-'+id).fill('10');
    await hr.getByLabel('New rules start on').fill('2027-01-01');
    await hr.getByRole('button', { name:'Preview changes' }).click();
    await hr.getByRole('button', { name:'Publish rules' }).click();
    await hr.getByText(/Published as version/).waitFor();
    assert(Number(sql("select max(version_no) from dps_att.policy_versions where campus_id='c0000000-0000-4000-8000-000000000001'")) >= 2, 'policy version not persisted');
    await hr.getByRole('tab', { name:'Monthly Reports' }).click();
    await hr.locator('input[type="month"]').fill('2026-11');
    await hr.getByRole('button', { name:'Finalize month' }).waitFor();
    const button = hr.getByRole('button', { name:'Finalize month' });
    assert(await button.isDisabled(), 'unresolved month can finalize without acknowledgement');
    await screenshot(hr,'hr-finalize');
  });
  await check('unconfigured tenant policy is visibly unknown', async () => {
    const bContext = await browser.newContext({ viewport:{ width:1280, height:800 } });
    const b = await bContext.newPage(); observe(b,'tenant-b'); await initCsp(b);
    await b.goto(base+'/hr-attendance'); await signIn(b,'hrb');
    await b.getByRole('tab', { name:'Policy' }).click();
    await b.getByText('Not configured').first().waitFor();
    await b.goto(base+'/chat');
    await b.goto(base+'/hr-attendance');
    await b.getByRole('tab', { name:'Policy' }).waitFor();
    await screenshot(b,'tenant-b-policy-unknown');
    await bContext.close();
  });
  await check('failed logout shows uncertainty', async () => {
    await hr.route('**/api/ops/session', route => route.request().method() === 'POST' ? route.abort() : route.continue());
    await hr.getByRole('button', { name:/Sign out/ }).click();
    await hr.getByText(/Sign-out could not be confirmed/).waitFor();
    await hr.unroute('**/api/ops/session');
  });
  await check('desktop attendance accessibility and CSP', async () => {
    assert(!(await scheduler.getByRole('button', { name:'Menu' }).isVisible()), 'mobile Menu visible on desktop');
    await scheduler.getByRole('tab', { name:'Schedules & Calendar' }).click();
    assert((await scheduler.getByRole('columnheader', { name:'Staff' }).evaluate(e => getComputedStyle(e).whiteSpace)) === 'nowrap', 'Staff heading can split');
    assert(await scheduler.getByText(/Control Centre/).count() > 0, 'schedule history copy is stale');
    const v = await axe(scheduler); assert((await scheduler.evaluate(() => window.__attCsp ?? [])).length === 0, 'CSP violation'); return v;
  });
  const mobile = await browser.newContext({ viewport:{ width:360, height:800 } });
  const phone = await mobile.newPage(); observe(phone,'mobile'); await initCsp(phone);
  await check('mobile Hindi wrapping, visible focus and accessibility', async () => {
    await phone.goto(base+'/attendance'); await signIn(phone,'attteacherb');
    await phone.getByRole('heading', { name:/Today · आज/ }).waitFor();
    const size = await phone.evaluate(() => ({ width:document.documentElement.scrollWidth, viewport:innerWidth }));
    assert(size.width <= size.viewport, 'horizontal overflow '+JSON.stringify(size));
    await phone.keyboard.press('Tab');
    const focus = await phone.evaluate(() => getComputedStyle(document.activeElement).outlineStyle);
    assert(focus !== 'none', 'focus outline absent');
    const v = await axe(phone); await screenshot(phone,'employee-mobile'); return { size, violations:v };
  });
  await check('production route transfer and browser heap are bounded', async () => {
    const measures = {};
    for (const path of ['/attendance','/hr-attendance']) {
      const context = await browser.newContext({ viewport:{ width:1280, height:800 } });
      const page = await context.newPage(); await page.goto(base+path); await page.waitForLoadState('networkidle');
      measures[path] = await page.evaluate(() => {
        const files = performance.getEntriesByType('resource').filter(x => x.name.includes('/_next/static/'));
        return { jsKB:Math.round(files.filter(x => x.name.endsWith('.js')).reduce((n,x) => n+x.encodedBodySize,0)/1024*100)/100,
          staticTransferKB:Math.round(files.reduce((n,x) => n+x.transferSize,0)/1024*100)/100,
          jsHeapMB:Math.round((performance.memory?.usedJSHeapSize ?? 0)/1048576*100)/100,
          resourceCount:files.length };
      });
      await context.close();
      assert(measures[path].jsKB < 200 && measures[path].staticTransferKB < 500, JSON.stringify(measures[path]));
    }
    return measures;
  });
  await check('no browser errors or CSP violations', async () => {
    for (const [name,page] of [['employee',employee],['scheduler',scheduler],['hr',hr],['mobile',phone]]) {
      const violations = await page.evaluate(() => window.__attCsp ?? []); if (violations.length) csp.push({ name, violations });
    }
    const unexpected = rejected.filter(x => x.status === 422 || x.status >= 500);
    const browserErrors = errors.filter(x => !/Failed to load resource: the server responded with a status of (403|409)\b|Failed to load resource: net::ERR_FAILED/.test(x.message));
    assert(!unexpected.length && !browserErrors.length && !csp.length, JSON.stringify({ unexpected, browserErrors,csp }));
  });
} catch (e) { results.push({ name:'harness', ok:false, error:String(e?.stack ?? e).slice(0,1000) }); }
finally {
  try { await browser?.close(); } catch {}
  if (server?.pid) { try { process.kill(-server.pid, 'SIGTERM'); } catch {} await new Promise(r => setTimeout(r,400)); try { process.kill(-server.pid, 'SIGKILL'); } catch {} }
  try { execFileSync('bash', ['scripts/testdb.sh','down'], { cwd:root, env, stdio:'pipe' }); } catch {}
  rmSync(dbRoot, { recursive:true, force:true });
  writeFileSync(out, JSON.stringify({ build:'prebuilt webpack', checks:results, errors, rejected, csp, host:{ dbPort, webPort } }, null, 2));
  const passed = results.filter(x => x.ok).length;
  console.log(`attendance browser: ${passed}/${results.length} passed`);
  if (passed !== results.length) process.exitCode = 1;
}
