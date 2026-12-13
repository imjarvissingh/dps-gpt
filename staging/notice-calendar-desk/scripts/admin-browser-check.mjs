#!/usr/bin/env node
// F6-E1 synthetic production-browser qualification for /admin against an existing Webpack build.
import { spawn, execFileSync } from 'node:child_process';
import { createServer } from 'node:net';
import { randomBytes } from 'node:crypto';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';

const root = resolve(fileURLToPath(new URL('..', import.meta.url)));
const out = process.argv[2] ?? join(tmpdir(), 'admin-browser-results.json');
const shots = resolve(out, '..', 'admin-shots');
mkdirSync(shots, { recursive: true });
const dbRoot = mkdtempSync(join(tmpdir(), 'dps-admin-browser-'));
const dbDir = join(dbRoot, 'data');
const password = randomBytes(18).toString('base64url');
const results = [];
const consoleErrors = [];
const cspErrors = [];
let browser, server;

const freePort = () =>
  new Promise((res, rej) => {
    const s = createServer();
    s.once('error', rej);
    s.listen(0, '127.0.0.1', () => {
      const p = s.address().port;
      s.close(() => res(p));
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

const axeSource = readFileSync(join(root, 'node_modules/axe-core/axe.min.js'), 'utf8');
const runAxe = async page => {
  await page.evaluate(axeSource);
  return page.evaluate(() =>
    axe
      .run(document, { runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'] } })
      .then(r => r.violations.map(v => ({ id: v.id, impact: v.impact, nodes: v.nodes.length })))
  );
};

const assert = (cond, msg) => { if (!cond) throw new Error(msg); };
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

const attachListeners = page => {
  page.on('pageerror', err => consoleErrors.push(err.message));
  page.on('console', msg => {
    if (msg.type() === 'error' && !msg.text().startsWith('Failed to load resource:')) {
      consoleErrors.push(msg.text());
    }
  });
  page.addInitScript(() => {
    window.__adminCsp = [];
    document.addEventListener('securitypolicyviolation', e => window.__adminCsp.push(e.violatedDirective));
  });
};

const signIn = async (page, email) => {
  await page.goto(`${base}/admin`, { waitUntil: 'networkidle' });
  await page.getByLabel('Work Email').fill(email);
  await page.getByLabel('Password').fill(password);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await page.getByRole('button', { name: /Sign out/ }).waitFor({ timeout: 10000 });
};

try {
  execFileSync('bash', ['scripts/testdb.sh', 'reset'], { cwd: root, env, stdio: 'pipe' });
  server = spawn('npx', ['next', 'start', '-H', '127.0.0.1', '-p', String(webPort)], { cwd: root, env, stdio: 'pipe' });
  for (let i = 0; i < 40; i++) {
    try {
      const r = await fetch(`${base}/admin`);
      if (r.status === 200) break;
    } catch {}
    await new Promise(r => setTimeout(r, 400));
  }

  const exe = process.env.PLAYWRIGHT_CHROME_PATH ||
    (process.platform === 'darwin' ? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome' : undefined);
  browser = await chromium.launch({ ...(exe && { executablePath: exe }), headless: true, args: ['--no-sandbox', '--no-proxy-server'] });

  // 1. Sign-in page loads, hydrates, passes axe
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const page = await ctx.newPage();
  attachListeners(page);

  await check('/admin sign-in hydrates with zero axe/CSP violations', async () => {
    await page.goto(`${base}/admin`, { waitUntil: 'networkidle' });
    const h = await page.getByRole('heading', { name: /Administrator Sign-In/ }).textContent();
    assert(h, 'Sign-in heading missing');
    const v = await runAxe(page);
    assert(v.length === 0, 'axe violations: ' + JSON.stringify(v));
    await page.screenshot({ path: join(shots, 'admin-signin.png'), fullPage: true });
    return { violations: v };
  });

  // 2. Institution admin signs in -> capability-driven tabs, staff create + assign, catalogue, access, audit
  await check('instadmin signs in, sees permitted tabs, creates fictional employee & assigns department', async () => {
    await signIn(page, 'instadmin@example.test');
    await page.getByRole('tab', { name: 'Overview' }).waitFor();
    const hasHistoryTab = await page.getByRole('tab', { name: 'Config History' }).count();
    assert(hasHistoryTab === 0, 'instadmin should not see Config History without campus/schedule read');
    await page.screenshot({ path: join(shots, 'admin-instadmin-overview.png'), fullPage: true });

    await page.getByRole('tab', { name: 'Staff & Departments' }).click();
    await page.getByLabel('Employee Code (fictional)').fill('ADM-901');
    await page.getByLabel('Fictional Display Name').fill('Browser Test Staff (fictional)');
    await page.getByRole('button', { name: 'Create fictional employee' }).click();
    await page.getByText(/Created fictional employee record/).waitFor({ timeout: 8000 });
    await page.locator('table').getByText('ADM-901').waitFor({ timeout: 8000 });

    await page.getByRole('tab', { name: 'Schedules & Catalogue' }).click();
    await page.getByText('org.employee_record').waitFor();

    await page.getByRole('tab', { name: 'Audit History' }).click();
    await page.getByText('create_employee').first().waitFor({ timeout: 8000 });

    const v = await runAxe(page);
    assert(v.length === 0, 'axe violations: ' + JSON.stringify(v));
    await page.screenshot({ path: join(shots, 'admin-instadmin-audit.png'), fullPage: true });
    return { violations: v };
  });

  // 3. Direct unauthorized HTTP request from browser context is denied (403)
  await check('direct unauthorized cross-tenant HTTP request is denied (403)', async () => {
    const status = await page.evaluate(async () => {
      const r = await fetch('/api/core/read', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ action: 'list_grants', input: { tenantId: '10000000-0000-4000-8000-000000000002' } })
      });
      return r.status;
    });
    assert(status === 403, `Expected 403, got ${status}`);
  });

  // 4. Logout clears authorized state
  await check('sign out returns to sign-in state', async () => {
    await page.getByRole('button', { name: /Sign out/ }).click();
    await page.getByRole('heading', { name: /Administrator Sign-In/ }).waitFor({ timeout: 8000 });
  });

  // 5. HR reviewer signs in, views Config History, restores v1 -> v2, checks mobile 360px
  await check('hr_reviewer views Config History and restores policy version cleanly', async () => {
    await signIn(page, 'hr@example.test');
    await page.getByRole('tab', { name: 'Config History' }).click();
    await page.getByRole('button', { name: 'Restore as new version' }).first().click();
    await page.getByLabel('Reason for Restoration').fill('Browser check restore');
    await page.getByRole('button', { name: 'Confirm & publish restored version' }).click();
    await page.getByText(/Restored version/).waitFor({ timeout: 8000 });
    const v = await runAxe(page);
    assert(v.length === 0, 'axe violations: ' + JSON.stringify(v));
    await page.screenshot({ path: join(shots, 'admin-hr-restore.png'), fullPage: true });
    return { violations: v };
  });

  await check('mobile 360x800 layout has no horizontal overflow and passes axe', async () => {
    await page.setViewportSize({ width: 360, height: 800 });
    await page.waitForTimeout(200);
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth);
    assert(!overflow, 'Horizontal overflow detected at 360px');
    const v = await runAxe(page);
    assert(v.length === 0, 'axe violations: ' + JSON.stringify(v));
    await page.screenshot({ path: join(shots, 'admin-mobile-360.png'), fullPage: true });
    return { overflow, violations: v };
  });

  // 6. product_admin sees "No administration access"
  await check('product_admin sees explicit no-administration-access state', async () => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.getByRole('button', { name: /Sign out/ }).click();
    await signIn(page, 'productadmin@example.test');
    await page.getByRole('heading', { name: 'No administration access' }).waitFor({ timeout: 8000 });
    const v = await runAxe(page);
    assert(v.length === 0, 'axe violations: ' + JSON.stringify(v));
  });

  cspErrors.push(...(await page.evaluate(() => window.__adminCsp ?? [])));
  await ctx.close();
} finally {
  await browser?.close().catch(() => {});
  if (server) { server.kill('SIGTERM'); }
  try { execFileSync('bash', ['scripts/testdb.sh', 'down'], { cwd: root, env, stdio: 'pipe' }); } catch {}
  rmSync(dbRoot, { recursive: true, force: true });
}

const summary = {
  passed: results.filter(r => r.ok).length,
  total: results.length,
  consoleErrors,
  cspErrors,
  results
};
writeFileSync(out, JSON.stringify(summary, null, 2));
console.log(`ADMIN_BROWSER_SUMMARY ${summary.passed}/${summary.total} consoleErrors=${consoleErrors.length} cspErrors=${cspErrors.length}`);
if (summary.passed !== summary.total || consoleErrors.length > 0 || cspErrors.length > 0) process.exit(1);
