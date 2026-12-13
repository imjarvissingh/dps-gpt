#!/usr/bin/env node
// Integrated browser acceptance suite for /assistant (prepared for F7-E2 integration).
// Requires an already-built Next.js app with /api/conv/message and /api/conv/confirm endpoints.
import { spawn, execFileSync } from 'node:child_process';
import { createServer } from 'node:net';
import { randomBytes } from 'node:crypto';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';

const root = resolve(fileURLToPath(new URL('..', import.meta.url)));
const out = process.argv[2] ?? join(tmpdir(), 'conv-browser-results.json');
const shots = resolve(out, '..', 'assistant-shots');
mkdirSync(shots, { recursive: true });
const dbRoot = mkdtempSync(join(tmpdir(), 'dps-conv-browser-'));
const dbDir = join(dbRoot, 'data');
const password = randomBytes(18).toString('base64url');
const results = [], errors = [], rejected = [];
let browser, server;

const freePort = () => new Promise((resolvePort, reject) => {
  const s = createServer();
  s.once('error', reject);
  s.listen(0, '127.0.0.1', () => {
    const port = s.address().port;
    s.close(() => resolvePort(port));
  });
});

const dbPort = await freePort();
const webPort = await freePort();
const base = `http://127.0.0.1:${webPort}`;
const env = {
  ...process.env,
  DPS_TESTDB_DIR: dbDir,
  DPS_TESTDB_PORT: String(dbPort),
  DPS_OPS_TEST_DATABASE: 'dps_f2a_qa',
  DPS_OPS_TEST_ADAPTER: '1',
  DPS_OPS_TEST_ADAPTER_ALLOW_PRODUCTION_BUILD: 'loopback-synthetic-acceptance',
  DPS_OPS_TEST_PASSWORD: password
};
delete env.VERCEL;
delete env.DPS_AI_URL;
delete env.DPS_AI_MODEL;
const sql = query => execFileSync('psql', ['-X','-q','-At','-v','ON_ERROR_STOP=1','-h','127.0.0.1','-p',String(dbPort),'-d','dps_f2a_qa','-c',query], { env }).toString().trim();

const check = async (name, fn) => {
  const start = performance.now();
  try {
    const detail = await fn();
    results.push({ name, ok: true, ms: Math.round(performance.now() - start), detail: detail ?? null });
    console.log('PASS', name);
  } catch (e) {
    results.push({ name, ok: false, ms: Math.round(performance.now() - start), error: String(e?.message ?? e).slice(0, 700) });
    console.log('FAIL', name, String(e?.message ?? e).split('\n')[0]);
  }
};
const assert = (cond, msg) => { if (!cond) throw Error(msg); };
const observe = (page, name) => {
  page.on('pageerror', e => errors.push({ page: name, kind: 'pageerror', message: e.message.slice(0, 180) }));
  page.on('console', m => { if (m.type() === 'error') errors.push({ page: name, kind: 'console', message: m.text().slice(0, 180) }); });
  page.on('response', r => {
    if (r.status() >= 400) rejected.push({ page: name, status: r.status(), path: new URL(r.url()).pathname });
    if (r.status() >= 500) errors.push({ page: name, kind: 'http', status: r.status(), path: new URL(r.url()).pathname });
  });
};
const initCsp = page => page.addInitScript(() => document.addEventListener('securitypolicyviolation', e => {
  window.__convCsp = [...(window.__convCsp ?? []), e.violatedDirective];
}));
const signIn = async (page, name) => {
  await page.getByLabel('Email', { exact: true }).fill(name + '@example.test');
  await page.getByLabel('Password', { exact: true }).fill(password);
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
};
const axeSource = readFileSync(join(root, 'node_modules/axe-core/axe.min.js'), 'utf8');
const axe = async page => {
  await page.evaluate(axeSource);
  const v = await page.evaluate(() => axe.run(document, {
    runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'] }
  }).then(r => r.violations.map(x => ({ id: x.id, impact: x.impact, nodes: x.nodes.map(n => ({ target:n.target, summary:n.failureSummary, html:n.html })) }))));
  assert(!v.some(x => ['critical', 'serious'].includes(x.impact)), JSON.stringify(v));
  return v;
};

try {
  execFileSync('bash', ['scripts/testdb.sh', 'reset'], { cwd: root, env, stdio: 'pipe' });
  server = spawn(process.execPath, [join(root, 'node_modules/.bin/next'), 'start', '-H', '127.0.0.1', '-p', String(webPort)], {
    cwd: root,
    env,
    stdio: ['ignore', 'pipe', 'pipe']
  });
  for (let i = 0; i < 60; i++) {
    try {
      const r = await fetch(`${base}/assistant`);
      if (r.status === 200) break;
    } catch {}
    await new Promise(r => setTimeout(r, 250));
  }

  browser = await chromium.launch({ headless: true });

  if (!process.argv.includes('--targeted')) {
  await check('assistant-access-and-transfer-size', async () => {
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const page = await ctx.newPage();
    initCsp(page);
    observe(page, 'assistant-desktop');
    const resources = [];
    page.on('response', r => resources.push({
      url: r.url(),
      type: r.request().resourceType(),
      bytes: Number(r.headers()['content-length'] || 0)
    }));
    await page.goto(`${base}/assistant`, { waitUntil: 'networkidle' });
    const transfer = await page.evaluate(() => {
      const entries = performance.getEntriesByType('resource');
      const js = entries.filter(e => new URL(e.name).pathname.endsWith('.js'));
      return { encodedJsKiB:+(js.reduce((n,e)=>n+e.encodedBodySize,0)/1024).toFixed(2),
        transferKiB:+(entries.reduce((n,e)=>n+e.transferSize,0)/1024).toFixed(2),
        decodedJsKiB:+(js.reduce((n,e)=>n+e.decodedBodySize,0)/1024).toFixed(2),
        initialResources:entries.length };
    });
    assert(transfer.encodedJsKiB < 200 && transfer.transferKiB < 500, JSON.stringify(transfer));
    await signIn(page, 'scheduleadmin');
    await page.waitForSelector('h2:has-text("How can I help with schedules?")');
    const axeViolations = await axe(page);
    const csp = await page.evaluate(() => window.__convCsp ?? []);
    assert(csp.length === 0, `CSP violations: ${JSON.stringify(csp)}`);
    await page.screenshot({ path: join(shots, 'assistant-home.png'), fullPage: true });
    await ctx.close();
    return { axeViolations: axeViolations.length, resourceCount: resources.length, transfer, browserVersion:browser.version() };
  });

  await check('mobile-320-reflow-and-hindi-wrapping', async () => {
    const ctx = await browser.newContext({ viewport: { width: 320, height: 640 } });
    const page = await ctx.newPage();
    initCsp(page);
    observe(page, 'assistant-mobile');
    await page.goto(`${base}/assistant`, { waitUntil: 'networkidle' });
    await signIn(page, 'scheduleadmin');
    await page.waitForSelector('h2:has-text("How can I help with schedules?")');
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth);
    assert(!overflow, 'Horizontal overflow detected at 320px');
    for (const width of [360, 640, 768]) {
      await page.setViewportSize({ width, height:740 });
      assert(!(await page.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth)), `Horizontal overflow at ${width}px`);
    }
    await page.screenshot({ path: join(shots, 'assistant-mobile-320.png'), fullPage: true });
    await ctx.close();
  });

  await check('keyboard-propose-edit-confirm-flow', async () => {
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const page = await ctx.newPage();
    initCsp(page);
    observe(page, 'assistant-flow');
    await page.goto(`${base}/assistant`, { waitUntil: 'networkidle' });
    await signIn(page, 'scheduleadmin');
    await page.waitForSelector('#chat-composer-input');
    await page.fill('#chat-composer-input', 'Show the teaching department schedule');
    await page.keyboard.press('Enter');
    await page.waitForSelector('h3:has-text("Department schedules")');
    const before = Number(sql("select count(*) from dps_att.schedule_versions where definition_id='b0000000-0000-4000-8000-000000000002'"));
    await page.fill('#chat-composer-input', 'Change the teaching department\'s working hours to 8 AM–3 PM from December 28.');
    await page.keyboard.press('Enter');
    await page.waitForSelector('button:has-text("Confirm and publish")');
    assert(Number(sql("select count(*) from dps_att.schedule_versions where definition_id='b0000000-0000-4000-8000-000000000002'")) === before, 'Preparation published a schedule');
    await axe(page);
    await page.getByRole('button', { name: 'Edit' }).click();
    await page.getByLabel('Start time').fill('08:30');
    await page.getByLabel('End time').fill('15:30');
    await page.getByRole('button', { name: 'Update preview' }).click();
    await page.waitForSelector('text=Superseded');
    assert(Number(sql("select count(*) from dps_conv.proposals where state='superseded'")) >= 1, 'Edited proposal did not supersede prior proposal');
    await page.getByRole('button', { name: /Confirm and publish/ }).last().click();
    await page.waitForSelector('text=Published.');
    assert(Number(sql("select count(*) from dps_att.schedule_versions where definition_id='b0000000-0000-4000-8000-000000000002'")) === before + 1, 'Publication did not persist exactly one version');
    await axe(page);
    await page.fill('#chat-composer-input', 'Show Teaching schedule history');
    await page.keyboard.press('Enter');
    await page.waitForSelector('h3:has-text("Schedule history")');
    assert(await page.getByText('Version 2').count() >= 1, 'History omitted persisted version');
    assert((await page.evaluate(() => window.__convCsp ?? [])).length === 0, 'CSP violation in proposal flow');
    await ctx.close();
    const employee = await browser.newContext({ viewport:{ width:360, height:740 } });
    const empPage = await employee.newPage();
    await empPage.goto(`${base}/assistant`, { waitUntil:'networkidle' });
    await signIn(empPage, 'attteacher');
    await empPage.waitForSelector('#chat-composer-input');
    await empPage.fill('#chat-composer-input','Show my schedule for 28 December 2026');
    await empPage.keyboard.press('Enter');
    await empPage.waitForSelector('h3:has-text("Your schedule")');
    assert((await empPage.locator('main').innerText()).includes('08:30'), 'Future employee schedule omitted changed start');
    await empPage.fill('#chat-composer-input','Show my schedule for 3 January 2027');
    await empPage.keyboard.press('Enter');
    await empPage.waitForSelector('h3:has-text("Your schedule") >> nth=1');
    assert((await empPage.locator('main').innerText()).includes('Sunday'), 'Sunday schedule not shown');
    await employee.close();
  });

  await check('cancel-ambiguous-unsupported-and-role-denial', async () => {
    const ctx = await browser.newContext({ viewport:{ width:360, height:740 } });
    const page = await ctx.newPage();
    await page.goto(`${base}/assistant`, { waitUntil:'networkidle' });
    await signIn(page, 'scheduleadmin');
    await page.waitForSelector('#chat-composer-input');
    const versions = Number(sql("select count(*) from dps_att.schedule_versions where definition_id=(select id from dps_att.schedule_definitions where department_id='d0000000-0000-4000-8000-000000000013')"));
    await page.fill('#chat-composer-input', 'Change support hours to 8 AM to 3 PM from December 28');
    await page.keyboard.press('Enter');
    await page.waitForSelector('button:has-text("Confirm and publish")');
    await page.getByRole('button', { name:'Cancel', exact:true }).last().click();
    await page.waitForSelector('text=Cancelled');
    await axe(page);
    assert(Number(sql("select count(*) from dps_att.schedule_versions where definition_id=(select id from dps_att.schedule_definitions where department_id='d0000000-0000-4000-8000-000000000013')")) === versions, 'Cancellation published a schedule');
    await page.fill('#chat-composer-input', 'Change support hours to 8 AM to 3 PM from December 28');
    await page.keyboard.press('Enter');
    await page.waitForSelector('button:has-text("Confirm and publish")');
    sql("update dps_conv.proposals set expires_at=statement_timestamp()-interval '1 second' where state='pending' and department_id='d0000000-0000-4000-8000-000000000013'");
    await page.getByRole('button', { name:/Confirm and publish/ }).last().click();
    await page.waitForSelector('text=expired');
    assert(Number(sql("select count(*) from dps_att.schedule_versions where definition_id=(select id from dps_att.schedule_definitions where department_id='d0000000-0000-4000-8000-000000000013')")) === versions, 'Expired proposal published a schedule');
    await page.fill('#chat-composer-input','Change Teaching and Support hours to 8 AM to 3 PM from December 28');
    await page.keyboard.press('Enter');
    await page.waitForSelector('h3:has-text("More details needed")');
    await axe(page);
    await page.fill('#chat-composer-input','Show student marks');
    await page.keyboard.press('Enter');
    await page.waitForSelector('h3:has-text("Assistant response")');
    await ctx.close();
    const hrCtx = await browser.newContext({ viewport:{ width:1280, height:800 } });
    const hrPage = await hrCtx.newPage();
    const denied = [];
    hrPage.on('response', r => { if (new URL(r.url()).pathname === '/api/conv/message') denied.push(r.status()); });
    await hrPage.goto(`${base}/assistant`, { waitUntil:'networkidle' });
    await signIn(hrPage, 'hr');
    await hrPage.waitForSelector('#chat-composer-input');
    await hrPage.fill('#chat-composer-input','Change support hours to 8 AM to 3 PM from December 28');
    await hrPage.keyboard.press('Enter');
    await hrPage.waitForSelector('h3:has-text("Request could not be completed")');
    await axe(hrPage);
    assert(denied.includes(403), 'HR write was not denied by HTTP 403');
    assert((await hrPage.locator('main').innerText()).includes('Nothing was published'), 'HR denial did not explain non-publication');
    await hrCtx.close();
  });

  await check('logout-and-back-privacy', async () => {
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const page = await ctx.newPage();
    await page.goto(`${base}/public`, { waitUntil: 'networkidle' });
    await page.goto(`${base}/assistant`, { waitUntil: 'networkidle' });
    await signIn(page, 'attteacher');
    await page.waitForSelector('#chat-composer-input');
    await page.fill('#chat-composer-input', 'Show my schedule for 28 December 2026');
    await page.keyboard.press('Enter');
    await page.waitForSelector('h3:has-text("Your schedule")');
    await page.getByRole('button', { name: 'Sign out & clear session' }).first().click();
    await page.waitForSelector('h2:has-text("Sign in")');
    await page.goto(`${base}/public`, { waitUntil: 'networkidle' });
    await page.goBack();
    await page.waitForSelector('h2:has-text("Sign in")');
    const hasSignIn = await page.locator('h2:has-text("Sign in")').isVisible();
    assert(hasSignIn && !(await page.locator('#chat-composer-input').count()) && !(await page.getByText('Your schedule', { exact:false }).count()), 'Back navigation revealed authenticated content after logout');
    await ctx.close();
  });
  }

  if (!process.argv.includes('--baseline')) {
  await check('N02-stale-proposal-after-structured-publication', async () => {
    const ctx = await browser.newContext({ viewport:{ width:1280, height:800 } });
    const page = await ctx.newPage();
    const confirmStatuses = [];
    page.on('response', r => { if (new URL(r.url()).pathname === '/api/conv/confirm') confirmStatuses.push(r.status()); });
    await page.goto(`${base}/assistant`);
    await signIn(page, 'scheduleadmin');
    await page.waitForSelector('#chat-composer-input');
    const count = () => Number(sql("select count(*) from dps_att.schedule_versions where definition_id=(select id from dps_att.schedule_definitions where department_id='d0000000-0000-4000-8000-000000000012')"));
    const before = count();
    await page.locator('#chat-composer-input').fill('Change Administration hours to 9 AM to 4 PM from 28 December');
    await page.keyboard.press('Enter');
    await page.getByRole('button', { name:/Confirm and publish/ }).waitFor();
    const direct = await ctx.newPage();
    await direct.goto(`${base}/hr-attendance?tab=schedules`);
    await direct.getByRole('row', { name:/Administration \(fictional\)/ }).getByRole('button', { name:'Change working hours' }).click();
    const form = direct.locator('section[aria-labelledby="chg-h"]');
    await form.getByLabel('Starts on').fill('2026-12-28');
    await form.getByLabel('Starts at').fill('08:30');
    await form.getByLabel('Ends at').fill('15:30');
    await direct.getByRole('button', { name:/Preview changes/ }).click();
    await direct.getByRole('button', { name:/Publish schedule/ }).click();
    await direct.getByText(/Published\. Administration/).waitFor();
    assert(count() === before + 1, 'Direct workflow did not persist one version');
    await page.getByRole('button', { name:/Confirm and publish/ }).click();
    await page.getByText(/schedule changed since you reviewed it/i).first().waitFor();
    assert(confirmStatuses.includes(409), 'Stale confirmation did not return HTTP 409');
    assert(count() === before + 1, 'Stale proposal published another version');
    assert(await page.getByRole('button', { name:'Prepare again' }).count() === 1, 'Stale review lacks fresh preparation action');
    await ctx.close();
    return { before, after:count(), confirmStatuses };
  });

  await check('N03-cancellation-before-request-and-after-commit', async () => {
    const ctx = await browser.newContext({ viewport:{ width:1280, height:800 } });
    const page = await ctx.newPage();
    const confirmStatuses = [];
    page.on('response', r => { if (new URL(r.url()).pathname === '/api/conv/confirm') confirmStatuses.push(r.status()); });
    await page.goto(`${base}/assistant`);
    await signIn(page, 'scheduleadmin');
    await page.waitForSelector('#chat-composer-input');
    const count = () => Number(sql("select count(*) from dps_att.schedule_versions where definition_id=(select id from dps_att.schedule_definitions where department_id='d0000000-0000-4000-8000-000000000013')"));
    const before = count();
    const cancelledIds = [];
    const prepare = async () => {
      await page.locator('#chat-composer-input').fill('Change Support hours to 8 AM to 3 PM from 29 December');
      await page.keyboard.press('Enter');
      await page.getByRole('button', { name:/Confirm and publish/ }).last().waitFor();
    };
    for (const afterCommit of [false, true]) {
      await prepare();
      const requests = [];
      await page.route('**/api/conv/confirm', async route => {
        requests.push(JSON.parse(route.request().postData()));
        if (afterCommit && requests.length === 1) {
          const response = await route.fetch();
          assert(response.status() === 200, 'Cancellation did not commit before response loss');
          return route.abort('failed');
        }
        if (!afterCommit && requests.length <= 2) return route.abort('failed');
        return route.continue();
      });
      await page.getByRole('button', { name:'Cancel', exact:true }).last().click();
      await page.getByRole('button', { name:'Check cancellation status' }).last().waitFor();
      assert(count() === before, 'Cancellation network failure published a version');
      await page.getByRole('button', { name:'Check cancellation status' }).last().click();
      if (afterCommit) {
        await page.getByText('Proposal closed — cancellation result unavailable').last().waitFor();
        await page.getByText(/That proposal is no longer open/).last().waitFor();
        assert(confirmStatuses.includes(409), 'Closed cancellation did not return HTTP 409');
      } else {
        await page.waitForTimeout(150);
        await page.getByRole('button', { name:'Check cancellation status' }).last().waitFor();
        await page.getByRole('button', { name:'Check cancellation status' }).last().click();
        await page.getByText(/Cancelled — nothing was published/).last().waitFor();
      }
      assert(requests.length === (afterCommit ? 2 : 3) && requests.every(r => r.decision === 'cancel' && r.confirmationId === requests[0].confirmationId), 'Repeated cancellation retry changed decision or id');
      cancelledIds.push(requests[0].confirmationId);
      assert(count() === before, 'Cancellation retry published a version');
      await page.unroute('**/api/conv/confirm');
    }
    const teachingCount = () => Number(sql("select count(*) from dps_att.schedule_versions where definition_id='b0000000-0000-4000-8000-000000000002'"));
    const teachingBefore = teachingCount();
    await page.locator('#chat-composer-input').fill('Change Teaching hours to 8 AM to 3 PM from 28 December');
    await page.keyboard.press('Enter');
    await page.getByRole('button', { name:/Confirm and publish/ }).last().waitFor();
    const approval = [];
    await page.route('**/api/conv/confirm', route => {
      approval.push(JSON.parse(route.request().postData()));
      return approval.length === 1 ? route.abort('failed') : route.continue();
    });
    await page.getByRole('button', { name:/Confirm and publish/ }).last().click();
    await page.getByRole('button', { name:'Check approval result' }).last().waitFor();
    assert(teachingCount() === teachingBefore, 'Pre-request approval failure published');
    await page.getByRole('button', { name:'Check approval result' }).last().click();
    await page.getByText(/Published\./).last().waitFor();
    assert(approval.length === 2 && approval.every(r => r.decision === 'approve' && r.confirmationId === approval[0].confirmationId), 'Approval retry changed decision or id');
    assert(!cancelledIds.includes(approval[0].confirmationId), 'New proposal inherited a cancelled confirmation ID');
    assert(teachingCount() === teachingBefore + 1 && count() === before, 'Mixed-card decisions published the wrong schedule');
    await ctx.close();
    return { before, after:count(), confirmStatuses, postCommitResponseLost:true, mixedCardApproval:{ before:teachingBefore, after:teachingCount() } };
  });

  await check('N03-approval-post-commit-response-loss', async () => {
    const ctx = await browser.newContext({ viewport:{ width:1280, height:800 } });
    const page = await ctx.newPage();
    await page.goto(`${base}/assistant`);
    await signIn(page, 'scheduleadmin');
    await page.waitForSelector('#chat-composer-input');
    const count = () => Number(sql("select count(*) from dps_att.schedule_versions where definition_id=(select id from dps_att.schedule_definitions where department_id='d0000000-0000-4000-8000-000000000013')"));
    const before = count();
    await page.locator('#chat-composer-input').fill('Change Support hours to 8 AM to 3 PM from 28 December');
    await page.keyboard.press('Enter');
    const confirm = page.getByRole('button', { name:/Confirm and publish/ }).last();
    await confirm.waitFor();
    const requests = [];
    await page.route('**/api/conv/confirm', async route => {
      requests.push(JSON.parse(route.request().postData()));
      if (requests.length > 1) return route.continue();
      const response = await route.fetch();
      assert(response.status() === 200, 'Approval did not commit before response loss');
      return route.abort('failed');
    });
    await confirm.click();
    await page.getByRole('button', { name:'Check approval result' }).waitFor();
    assert(count() === before + 1, 'Approval was not persisted before response loss');
    await page.getByRole('button', { name:'Check approval result' }).click();
    await page.getByText(/Already saved — no second change was applied/).first().waitFor();
    assert(requests.length === 2 && requests.every(r => r.decision === 'approve' && r.confirmationId === requests[0].confirmationId), 'Approval retry changed decision or id');
    assert(count() === before + 1, 'Approval retry published a duplicate');
    await ctx.close();
    return { before, after:count(), postCommitResponseLost:true };
  });

  await check('N01-forced-session-expiry-pending-proposal', async () => {
    const ctx = await browser.newContext({ viewport:{ width:1280, height:800 } });
    const page = await ctx.newPage();
    const confirmStatuses = [];
    page.on('response', r => { if (new URL(r.url()).pathname === '/api/conv/confirm') confirmStatuses.push(r.status()); });
    await page.goto(`${base}/assistant`);
    await signIn(page, 'scheduleadmin');
    await page.waitForSelector('#chat-composer-input');
    const before = Number(sql('select count(*) from dps_att.schedule_versions'));
    await page.locator('#chat-composer-input').fill('Change Support hours to 9 AM to 4 PM from 30 December');
    await page.keyboard.press('Enter');
    await page.getByRole('button', { name:/Confirm and publish/ }).last().waitFor();
    sql("update dps_ops.sessions set expires_at=statement_timestamp() where uid='a0000000-0000-4000-8000-000000000013'");
    await page.getByRole('button', { name:/Confirm and publish/ }).last().click();
    await page.getByText('Your session ended. Please sign in again.').waitFor();
    assert(confirmStatuses.includes(401), 'Expired session did not return HTTP 401');
    assert(await page.locator('#chat-composer-input').count() === 0, 'Private conversation remained after expiry');
    assert(Number(sql('select count(*) from dps_att.schedule_versions')) === before, 'Expired session published');
    await signIn(page, 'scheduleadmin');
    await page.waitForSelector('#chat-composer-input');
    assert(await page.getByRole('button', { name:/Confirm and publish/ }).count() === 0, 'Old proposal returned after sign-in');
    await ctx.close();
    return { before, after:Number(sql('select count(*) from dps_att.schedule_versions')), confirmStatuses };
  });

  await check('N04-keyboard-only-navigation-edit-and-confirm', async () => {
    const ctx = await browser.newContext({ viewport:{ width:1280, height:800 } });
    const page = await ctx.newPage();
    const tabTo = async target => {
      for (let i = 0; i < 60; i++) {
        if (await target.evaluate(el => el === document.activeElement).catch(() => false)) return;
        await page.keyboard.press('Tab');
      }
      throw Error('Keyboard focus could not reach ' + await target.first().textContent().catch(() => 'target'));
    };
    await page.goto(`${base}/login`);
    await tabTo(page.getByLabel('Email'));
    await page.keyboard.type('scheduleadmin@example.test');
    await page.keyboard.press('Tab');
    await page.keyboard.type(password);
    await page.keyboard.press('Enter');
    await page.waitForURL(/hr-attendance/);
    await tabTo(page.locator('a[href="/assistant"]').first());
    await page.keyboard.press('Enter');
    await page.waitForURL(/assistant/);
    await tabTo(page.locator('#chat-composer-input'));
    await page.keyboard.type('Change Support hours to 10 AM to 5 PM from 31 December');
    await page.keyboard.press('Enter');
    await page.getByRole('button', { name:/Confirm and publish/ }).waitFor();
    await tabTo(page.getByRole('button', { name:'Edit' }));
    await page.keyboard.press('Enter');
    assert(await page.getByLabel('Start time').evaluate(el => el === document.activeElement), 'Edit did not focus start time');
    await tabTo(page.getByRole('button', { name:'Cancel edit' }));
    await page.keyboard.press('Enter');
    assert(await page.getByRole('button', { name:'Edit' }).evaluate(el => el === document.activeElement), 'Cancel edit did not restore focus');
    await page.keyboard.press('Enter');
    await tabTo(page.getByRole('button', { name:'Update preview' }));
    await page.keyboard.press('Enter');
    await page.getByText(/Superseded — replaced by a newer review/).waitFor();
    await tabTo(page.getByRole('button', { name:/Confirm and publish/ }).last());
    await page.keyboard.press('Enter');
    await page.getByText(/Published\./).last().waitFor();
    await axe(page);
    await ctx.close();
    return { pointerActions:0 };
  });

  await check('N05-browser-zoom-attempt-and-narrow-reflow', async () => {
    const ctx = await browser.newContext({ viewport:{ width:1280, height:800 } });
    const page = await ctx.newPage();
    await page.goto(`${base}/assistant`);
    await signIn(page, 'scheduleadmin');
    await page.waitForSelector('#chat-composer-input');
    await page.locator('#chat-composer-input').fill('Change Support hours to 11 AM to 6 PM from 1 January 2027');
    await page.keyboard.press('Enter');
    await page.getByRole('button', { name:/Confirm and publish/ }).last().waitFor();
    const initial = await page.evaluate(() => innerWidth);
    const states = [];
    for (const presses of [5, 3]) {
      for (let i = 0; i < presses; i++) await page.keyboard.press('Meta+Equal');
      await page.waitForTimeout(150);
      states.push(await page.evaluate(() => ({ width:innerWidth, height:innerHeight, overflow:document.documentElement.scrollWidth > document.documentElement.clientWidth })));
    }
    await page.screenshot({ path:join(shots, 'assistant-browser-zoom-attempt.png'), fullPage:true });
    const reflow = [];
    for (const size of [{ width:640, height:400 }, { width:320, height:200 }]) {
      await page.setViewportSize(size);
      const action = page.getByRole('button', { name:/Confirm and publish/ }).last();
      await action.scrollIntoViewIfNeeded();
      reflow.push(await page.evaluate(() => {
        const button = [...document.querySelectorAll('button')].find(el => el.textContent.includes('Confirm and publish'));
        const rect = button?.getBoundingClientRect();
        return { width:innerWidth, height:innerHeight, overflow:document.documentElement.scrollWidth > document.documentElement.clientWidth,
          focusedActionReachable:!!rect && rect.top >= 0 && rect.bottom <= innerHeight,
          composerPresent:!!document.querySelector('#chat-composer-input') };
      }));
    }
    await page.screenshot({ path:join(shots, 'assistant-reflow-320x200.png'), fullPage:true });
    await ctx.close();
    assert(reflow.every(s => !s.overflow && s.focusedActionReachable && s.composerPresent), 'Proposal control or composer inaccessible in narrow reflow check');
    return { zoomStatus:states[0].width <= initial / 1.9 && states[1].width <= initial / 3.8 ? 'verified' : 'UNVERIFIED',
      mechanism:'Chromium Meta+Equal browser zoom shortcut (headless; did not change viewport)', initial, states, reflow };
  });
  }
} finally {
  await browser?.close().catch(() => {});
  server?.kill('SIGTERM');
  execFileSync('bash', ['scripts/testdb.sh', 'down'], { cwd: root, env, stdio: 'pipe' }).toString();
  rmSync(dbRoot, { recursive: true, force: true });
  writeFileSync(out, JSON.stringify({ results, errors, rejected }, null, 2));
}

if (results.some(r => !r.ok) || errors.length) {
  process.exitCode = 1;
}
