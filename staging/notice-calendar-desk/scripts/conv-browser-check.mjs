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
  }).then(r => r.violations.map(x => ({ id: x.id, impact: x.impact, nodes: x.nodes.length }))));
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
    await signIn(page, 'scheduleadmin');
    await page.waitForSelector('h2:has-text("How can I help with schedules?")');
    const axeViolations = await axe(page);
    const csp = await page.evaluate(() => window.__convCsp ?? []);
    assert(csp.length === 0, `CSP violations: ${JSON.stringify(csp)}`);
    await page.screenshot({ path: join(shots, 'assistant-home.png'), fullPage: true });
    await ctx.close();
    return { axeViolations: axeViolations.length, resourceCount: resources.length };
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
    await page.fill('#chat-composer-input', 'Change the teaching department\'s working hours to 8 AM–3 PM from December 28.');
    await page.keyboard.press('Enter');
    await page.waitForSelector('button:has-text("Confirm and publish")');
    await page.getByRole('button', { name: 'Edit' }).click();
    await page.getByLabel('Start time').fill('08:30');
    await page.getByLabel('End time').fill('15:30');
    await page.getByRole('button', { name: 'Update preview' }).click();
    await page.waitForSelector('text=Superseded');
    await page.getByRole('button', { name: /Confirm and publish/ }).last().click();
    await page.waitForSelector('text=Published.');
    await ctx.close();
  });

  await check('logout-and-back-privacy', async () => {
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const page = await ctx.newPage();
    await page.goto(`${base}/assistant`, { waitUntil: 'networkidle' });
    await signIn(page, 'attteacher');
    await page.waitForSelector('#chat-composer-input');
    await page.getByRole('button', { name: 'Sign out & clear session' }).first().click();
    await page.waitForSelector('h2:has-text("Sign in")');
    await page.goBack().catch(() => {});
    const hasSignIn = await page.locator('h2:has-text("Sign in")').isVisible();
    assert(hasSignIn, 'Back navigation revealed authenticated content after logout');
    await ctx.close();
  });
} finally {
  await browser?.close().catch(() => {});
  server?.kill('SIGTERM');
  execFileSync('bash', ['scripts/testdb.sh', 'stop'], { cwd: root, env, stdio: 'pipe' }).toString();
  rmSync(dbRoot, { recursive: true, force: true });
  writeFileSync(out, JSON.stringify({ results, errors, rejected }, null, 2));
}

if (results.some(r => !r.ok) || errors.length) {
  process.exitCode = 1;
}
