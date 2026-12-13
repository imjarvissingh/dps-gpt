#!/usr/bin/env node
// Production-browser release check (F4-D).
//
//   npm run release:check [-- --skip-build] [-- --out=DIR] [-- --shots=DIR]
//
// Builds the production bundle, starts a disposable synthetic PostgreSQL and `next start` bound to
// loopback, then drives real Chromium through the public, staff, leadership and shared-device journeys.
// It asserts FUNCTION (a click does something, data reaches PostgreSQL), not markup, so a page that
// renders but cannot hydrate fails. It never uses `bypassCSP` for the pages under test.
//
// Needs: Node 24, psql/initdb/pg_ctl on PATH, a Playwright Chromium build in the Playwright cache
// (playwright-core 1.64.1 -> chromium-1248). No network, no model, no paid service. DPS_AI_URL and
// DPS_AI_MODEL are removed from the child environment.
//
// Exit code 0 only when every check passes. Designed to be wrapped by CI later; it publishes nothing.
import { spawn, execFileSync } from 'node:child_process';
import { createServer } from 'node:net';
import { randomBytes } from 'node:crypto';
import { mkdtempSync, readFileSync, readdirSync, writeFileSync, mkdirSync, existsSync, statSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';

const ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)));
const args = process.argv.slice(2);
const flag = (n) => args.includes(`--${n}`);
const opt = (n, d) => args.find((a) => a.startsWith(`--${n}=`))?.slice(n.length + 3) ?? d;
const BUILD_SCRIPT = opt('build-script', 'build');
const OUT = opt('out', null);
const SHOTS = opt('shots', null);
const SKIP_STATIC = flag('no-static-tripwire'); // mutation proof only: lets the browser checks catch a broken build
const EXPECTED_CSP = "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'";

const results = [];
const consoleProblems = [];
const serverErrors = [];
const metrics = {};
const axeReport = [];
let step = '';

async function check(name, fn) {
  const t0 = performance.now();
  step = name;
  try {
    const detail = await fn();
    results.push({ name, ok: true, ms: Math.round(performance.now() - t0), detail: detail ?? null });
    console.log(`  ok    ${name}`);
  } catch (e) {
    results.push({ name, ok: false, ms: Math.round(performance.now() - t0), error: String(e?.message ?? e).slice(0, 600) });
    console.log(`  FAIL  ${name}\n        ${String(e?.message ?? e).split('\n').slice(0, 4).join('\n        ').slice(0, 700)}`);
  }
}
const assert = (cond, msg) => { if (!cond) throw new Error(msg); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, msg, timeout = 8000) {
  const end = Date.now() + timeout;
  let last;
  while (Date.now() < end) {
    try { last = await fn(); if (last) return last; } catch (e) { last = e; }
    await sleep(60);
  }
  throw new Error(`timed out: ${msg}${last instanceof Error ? ` (${last.message.split('\n')[0]})` : ''}`);
}

function freePort() {
  return new Promise((res, rej) => {
    const s = createServer();
    s.listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => res(port)); });
    s.on('error', rej);
  });
}
function run(cmd, a, o = {}) {
  return new Promise((res, rej) => {
    const p = spawn(cmd, a, { cwd: ROOT, ...o });
    let out = '';
    p.stdout?.on('data', (d) => { out += d; });
    p.stderr?.on('data', (d) => { out += d; });
    p.on('exit', (code) => (code === 0 ? res(out) : rej(new Error(`${cmd} ${a.join(' ')} exited ${code}\n${out.slice(-1500)}`))));
    p.on('error', rej);
  });
}

// ---------------------------------------------------------------------------------------------
const env = { ...process.env };
delete env.DPS_AI_URL; delete env.DPS_AI_MODEL; delete env.VERCEL;
const password = randomBytes(18).toString('base64url');
const pgRoot = mkdtempSync(join(tmpdir(), 'dps-release-pg-'));
const pgDir = join(pgRoot, 'data'); // must not exist yet: testdb.sh runs initdb only for a missing directory
const pgPort = await freePort();
const webPort = await freePort();
const base = `http://127.0.0.1:${webPort}`;
const DB = 'dps_f2a_qa';
const psql = (q) => execFileSync('psql', ['-X', '-q', '-At', '-v', 'ON_ERROR_STOP=1', '-h', '127.0.0.1', '-p', String(pgPort), '-d', DB, '-c', q], { env }).toString().trim();
let server; let browser; let started = false;

async function cleanup() {
  try { await browser?.close(); } catch { /* already closed */ }
  // `next start` forks `next-server`; kill the whole process group we created, not just the wrapper.
  if (server?.pid) { for (const sig of ['SIGTERM', 'SIGKILL']) { try { process.kill(-server.pid, sig); } catch { /* group already gone */ } await sleep(400); } }
  // next-server may detach from the group; whatever still listens on our private random port is ours.
  try {
    const pids = execFileSync('lsof', ['-ti', `tcp:${webPort}`, '-sTCP:LISTEN']).toString().split(/\s+/).filter(Boolean);
    for (const pid of pids) { try { process.kill(Number(pid), 'SIGTERM'); } catch { /* gone */ } }
  } catch { /* nothing listening */ }
  if (started) { try { await run('scripts/testdb.sh', ['down'], { env: { ...env, DPS_TESTDB_DIR: pgDir, DPS_TESTDB_PORT: String(pgPort) } }); } catch { /* best effort */ } }
  try { rmSync(pgRoot, { recursive: true, force: true }); } catch { /* best effort */ }
}
for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, async () => { await cleanup(); process.exit(130); });

try {
  console.log(`release check: ${BUILD_SCRIPT} -> next start 127.0.0.1:${webPort} (disposable PostgreSQL on ${pgPort})`);

  // ---- 1. build ------------------------------------------------------------------------------
  if (!flag('skip-build')) {
    await check(`production build (npm run ${BUILD_SCRIPT})`, async () => { await run('npm', ['run', BUILD_SCRIPT], { env }); });
  }

  // ---- 2. static tripwire: no executable inline script may exist in prerendered HTML ---------
  if (!SKIP_STATIC) {
    await check('no executable inline <script> in prerendered HTML (CSP script-src self)', () => {
      const dir = join(ROOT, '.next/server/pages');
      const files = [];
      const walk = (d) => readdirSync(d, { withFileTypes: true }).forEach((e) => (e.isDirectory() ? walk(join(d, e.name)) : e.name.endsWith('.html') && files.push(join(d, e.name))));
      walk(dir);
      assert(files.length >= 3, `expected prerendered pages, found ${files.length}`);
      const bad = [];
      for (const f of files) {
        for (const m of readFileSync(f, 'utf8').matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/g)) {
          const attrs = m[1];
          if (/\bsrc=/.test(attrs)) continue;
          const type = /\btype="([^"]*)"/.exec(attrs)?.[1] ?? '';
          if (type && !/^(text\/javascript|module|application\/javascript)$/i.test(type)) continue; // data blocks (application/json) do not execute
          bad.push(`${f.slice(dir.length + 1)}: ${m[2].slice(0, 70)}`);
        }
      }
      assert(!bad.length, `executable inline script(s) would be blocked by CSP: ${bad.join(' | ')}`);
      return { pages: files.length };
    });
  }

  // ---- 3. database + server --------------------------------------------------------------------
  await check('disposable PostgreSQL ready (synthetic seed)', async () => {
    started = true;
    await run('scripts/testdb.sh', ['reset'], { env: { ...env, DPS_TESTDB_DIR: pgDir, DPS_TESTDB_PORT: String(pgPort) } });
    assert(Number(psql('select count(*) from dps_ops.departments')) >= 2, 'seed departments missing');
  });
  await check('next start on loopback with production build', async () => {
    server = spawn(join(ROOT, 'node_modules/.bin/next'), ['start', '-H', '127.0.0.1', '-p', String(webPort)], {
      cwd: ROOT,
      env: { ...env, DPS_OPS_TEST_ADAPTER: '1', DPS_OPS_TEST_ADAPTER_ALLOW_PRODUCTION_BUILD: 'loopback-synthetic-acceptance',
        DPS_OPS_TEST_DATABASE: DB, DPS_TESTDB_PORT: String(pgPort), DPS_OPS_TEST_PASSWORD: password },
      stdio: ['ignore', 'pipe', 'pipe'],
      detached: true
    });
    let log = '';
    server.stdout.on('data', (d) => { log += d; }); server.stderr.on('data', (d) => { log += d; });
    await until(async () => (await fetch(`${base}/api/ops/session`)).status === 200, `server ready\n${log.slice(-600)}`, 20000);
    const me = await (await fetch(`${base}/api/ops/session`)).json();
    assert(me.authenticated === false, 'unexpected pre-existing session');
  });
  assert(server, 'server did not start');

  // ---- 4. headers ------------------------------------------------------------------------------
  await check('effective production CSP and security headers are restrictive', async () => {
    const r = await fetch(`${base}/public`);
    const csp = r.headers.get('content-security-policy');
    assert(csp === EXPECTED_CSP, `CSP changed: ${csp}`);
    assert(!/unsafe-|\*|data:|blob:/.test(csp), 'CSP contains a permissive source');
    assert(r.headers.get('x-content-type-options') === 'nosniff' && r.headers.get('x-frame-options') === 'DENY' && r.headers.get('referrer-policy') === 'no-referrer', 'security headers missing');
    const api = await fetch(`${base}/api/ops/session`);
    assert(/no-store/.test(api.headers.get('cache-control') ?? ''), 'ops API must be no-store');
    metrics.publicHtmlCacheControl = r.headers.get('cache-control');
    return { csp, htmlCache: r.headers.get('cache-control') };
  });
  await check('private test adapter refuses to answer a non-loopback client claim', async () => {
    const r = await fetch(`${base}/api/ops/session`, { method: 'POST', headers: { 'content-type': 'application/json', origin: base, 'x-forwarded-for': '203.0.113.9' }, body: JSON.stringify({ action: 'login', email: 'maintenance@example.test', password }) });
    assert([401, 403, 503].includes(r.status), `forwarded client was not refused: HTTP ${r.status}`);
  });

  // ---- 5. browser ------------------------------------------------------------------------------
  browser = await chromium.launch({ ignoreDefaultArgs: ['--disable-back-forward-cache'] });
  const axeSource = readFileSync(join(ROOT, 'node_modules/axe-core/axe.min.js'), 'utf8');
  const shot = async (page, name) => { if (SHOTS) { mkdirSync(SHOTS, { recursive: true }); await page.screenshot({ path: join(SHOTS, `${name}.png`) }); } };

  async function newPage(context, label) {
    const page = await context.newPage();
    await page.addInitScript(() => { window.__csp = []; document.addEventListener('securitypolicyviolation', (e) => window.__csp.push(`${e.violatedDirective} ${e.blockedURI}`)); });
    page.on('pageerror', (e) => consoleProblems.push({ label, step, kind: 'pageerror', text: e.message.slice(0, 200) }));
    page.on('response', (r) => { if (r.status() >= 500) serverErrors.push(new URL(r.url()).pathname); });
    page.on('console', (m) => { if (m.type() === 'error') consoleProblems.push({ label, step, kind: 'console', text: m.text().slice(0, 200) }); });
    return page;
  }
  const cspViolations = (page) => page.evaluate(() => window.__csp ?? []);
  async function axeScan(page, label) {
    await page.evaluate(axeSource); // CDP evaluate: not subject to the page CSP, and the page keeps its policy
    const r = await page.evaluate(() => axe.run(document, { runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'] } }));
    const v = r.violations.map((x) => ({ id: x.id, impact: x.impact, nodes: x.nodes.length, target: x.nodes[0]?.target?.join(' ') ?? '' }));
    axeReport.push({ state: label, violations: v, passes: r.passes.length, incomplete: r.incomplete.map((x) => x.id) });
    const serious = v.filter((x) => ['serious', 'critical'].includes(x.impact));
    assert(!serious.length, `axe serious/critical on ${label}: ${serious.map((x) => `${x.id}(${x.nodes}) ${x.target}`).join('; ')}`);
    return { violations: v.length, minorOrModerate: v.filter((x) => !['serious', 'critical'].includes(x.impact)).map((x) => x.id) };
  }
  const send = async (page, text) => {
    await page.locator('#chat-composer-input').fill(text);
    const btn = page.getByRole('button', { name: 'Send', exact: true });
    await until(() => btn.isEnabled(), 'Send enables after typing (proves React hydrated)');
    await btn.click();
  };
  const bodyText = (page) => page.locator('body').innerText();

  // ================= PUBLIC =================
  browser.on('disconnected', () => { /* a crashed browser surfaces as failed checks */ });
  const ctxOpts = (o) => ({ ...o });
  const desk = await browser.newContext(ctxOpts({ viewport: { width: 1280, height: 800 } }));
  desk.setDefaultTimeout(8000);
  const pub = await newPage(desk, 'public');
  await check('public: page hydrates (typing enables Send) with zero CSP violations', async () => {
    await pub.goto(`${base}/public`);
    await pub.locator('#chat-composer-input').fill('x');
    await until(() => pub.getByRole('button', { name: 'Send', exact: true }).isEnabled(), 'Send enabled');
    await pub.locator('#chat-composer-input').fill('');
    const v = await cspViolations(pub);
    assert(v.length === 0, `CSP violations: ${v.join(', ')}`);
  });
  await check('public: timetable question returns the sourced answer, labelled fictional', async () => {
    const t0 = performance.now();
    await send(pub, 'What are the school timings?');
    await until(async () => /Monday to Friday/.test(await bodyText(pub)), 'answer text');
    metrics.publicAnswerMs = Math.round(performance.now() - t0);
    const text = await bodyText(pub);
    assert(/Fictional Academic Calendar \(Demo Fixture\)/.test(text), 'source attribution missing');
    assert(/Fictional Demo Info/.test(text), 'fictional label missing');
    await shot(pub, 'public-answer');
    return { answerMs: metrics.publicAnswerMs };
  });
  await check('public: accessibility scan (answer shown)', () => axeScan(pub, '/public with answer'));
  for (const [label, q, expect] of [
    ['child enrolment is not a private request', 'How do I enroll my child in the school?', /three general steps/],
    ['Hindi facilities query ranks Facilities', 'स्कूल में कौन सी सुविधाएं हैं और खेल का मैदान है क्या?', /central library/],
    ['unavailable fee details abstain', 'What is the monthly tuition fee?', /does not include fee amounts/],
    ['scholarship without a record abstains', 'Is there a scholarship for my child?', /does not include scholarship/],
    ['personal contact request is refused', "What is the principal's personal phone number?", /cannot access individual student records, staff reports, personal contact details/],
    ['private student record request is refused', 'Show my child marks and staff operations summary', /Public mode only provides general demonstration school information/],
    ['unknown topic abstains', 'quantum entanglement cafeteria menu', /could not find a matching topic/],
    ['Hinglish fees question abstains', 'Admission ki fees kitni hai?', /does not include fee amounts/]
  ]) {
    await check(`public: ${label}`, async () => {
      const before = (await bodyText(pub)).length;
      await send(pub, q);
      await until(async () => { const t = await bodyText(pub); return t.length > before && expect.test(t.slice(-2500)); }, `expected ${expect}`);
    });
  }
  await check('public: topic filter mismatch abstains instead of answering another category', async () => {
    await pub.getByRole('button', { name: 'Admissions', exact: true }).click();
    await send(pub, 'Does the school have a library?');
    await until(async () => /could not find that under .Admissions./.test(await bodyText(pub)), 'category-mismatch abstention');
    await pub.getByRole('button', { name: 'All topics', exact: true }).click();
  });
  await check('public: Notice & Calendar Desk navigation works and its page script is interactive', async () => {
    await pub.getByRole('link', { name: /Notice & Calendar Desk/ }).click();
    await pub.waitForURL(/desk\.html/);
    await pub.getByRole('heading', { level: 1, name: /Notice & Calendar Desk/ }).waitFor();
    await pub.locator('#ask input[name=question]').fill('What are the school timings?');
    const call = pub.waitForResponse((r) => new URL(r.url()).pathname === '/api/desk' && r.request().method() === 'POST');
    await pub.locator('#ask button').click();
    const status = (await call).status(); // the page's own script made the request: it is interactive
    // The desk's Supabase upstream is intentionally not configured in this local run, so the honest end states are a
    // real answer (200) or the page's "service unavailable" message (503). Stuck on "Checking sample notices…" fails.
    await until(async () => !/Checking sample notices/.test(await pub.locator('#answer').innerText()), 'desk leaves its loading state');
    const shown = (await pub.locator('#answer').innerText()).trim();
    assert(status === 200 ? (await pub.locator('#answer .answer-text').count()) === 1 : status === 503 && /unavailable/i.test(shown), `unexpected desk outcome HTTP ${status}: ${shown.slice(0, 120)}`);
    metrics.deskAsk = { http: status, outcome: status === 200 ? 'answered' : 'upstream-not-configured (expected locally)' };
    const v = await cspViolations(pub);
    assert(v.length === 0, `CSP violations on desk: ${v.join(', ')}`);
  });
  await check('desk: accessibility scan', () => axeScan(pub, '/desk.html'));

  // ================= STAFF =================
  const dev = await browser.newContext({ viewport: { width: 1280, height: 800 } }); // the shared device
  dev.setDefaultTimeout(8000);
  const page = await newPage(dev, 'staff');
  const signIn = async (email) => {
    await page.getByLabel('Work email').fill(email);
    await page.getByLabel('Password').fill(password);
    await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  };
  await check('staff: /chat hydrates past "Checking session…" and shows the sign-in form', async () => {
    await page.goto(`${base}/chat`);
    await page.getByRole('heading', { name: /Sign in to School Operations Demo Operations/ }).waitFor({ timeout: 8000 });
    assert((await cspViolations(page)).length === 0, 'CSP violations on /chat');
    return axeScan(page, '/chat sign-in');
  });
  await check('staff: wrong password is refused with a visible, generic error', async () => {
    await page.getByLabel('Work email').fill('maintenance@example.test');
    await page.getByLabel('Password').fill('definitely-wrong-password');
    await page.getByRole('button', { name: 'Sign in', exact: true }).click();
    const alert = page.getByRole('alert').filter({ hasText: /\S/ }).first(); // Next's route announcer is an empty role=alert
    await alert.waitFor();
    const msg = (await alert.innerText()).trim();
    assert(msg.length > 0 && !msg.includes('definitely-wrong-password') && !/maintenance@example\.test/.test(msg), `login error must be visible and not echo credentials: "${msg}"`);
    assert((await page.evaluate(async () => (await fetch('/api/ops/session')).json())).authenticated === false, 'session created by a wrong password');
  });
  await check('staff: synthetic sign-in shows the test-adapter banner', async () => {
    await signIn('maintenance@example.test');
    await page.getByText(/Test Sign-In Active/).waitFor();
    assert(!(await bodyText(page)).includes(password), 'password echoed into the page');
  });
  const cards = () => page.locator('section[aria-label="Daily report review"]');
  await check('staff: English update becomes a rule-based draft (2 completed, 1 pending)', async () => {
    const tDraft = performance.now();
    await send(page, 'Today I cleaned 12 classrooms, repaired the library light, and the water cooler is still pending.');
    await cards().first().waitFor();
    metrics.draftChatMs = Math.round(performance.now() - tDraft); // keystroke-free: send click -> draft card visible (rule-based, includes DB prepare)
    const t = await cards().first().innerText();
    assert(/Completed activities \(2\)/.test(t) && /Pending activities \(1\)/.test(t), t.slice(0, 300));
    assert(/Rule-based — check carefully/.test(t), 'rule-based label missing');
    assert(Number(psql('select count(*) from dps_ops.daily_reports')) === 0, 'a draft must not be saved before confirmation');
  });
  await check('staff: Hindi update drafts 2 completed + 1 pending', async () => {
    await send(page, 'आज 12 कक्षाओं की सफाई की। पुस्तकालय की लाइट ठीक की। पानी का कूलर अभी ठीक नहीं हुआ है।');
    await until(async () => (await cards().count()) === 2, 'second card');
    const t = await cards().nth(1).innerText();
    assert(/Completed activities \(2\)/.test(t) && /Pending activities \(1\)/.test(t), t.slice(0, 300));
  });
  await check('staff: Hinglish update drafts 2 completed + 1 pending', async () => {
    await send(page, 'Aaj 12 classrooms clean kiye, library ki light repair ki aur water cooler abhi pending hai.');
    await until(async () => (await cards().count()) === 3, 'third card');
    const t = await cards().nth(2).innerText();
    assert(/Completed activities \(2\)/.test(t) && /Pending activities \(1\)/.test(t), t.slice(0, 300));
  });
  await check('staff: independent paraphrases (still broken / किए) classify correctly in the browser', async () => {
    await send(page, 'We sanitized the computer lab and checked fire extinguishers. The auditorium projector is still broken.');
    await until(async () => (await cards().count()) === 4, 'fourth card');
    const t = await cards().nth(3).innerText();
    assert(/Completed activities \(2\)/.test(t) && /Pending activities \(1\)/.test(t) && /projector is still broken/.test(t), t.slice(0, 300));
  });
  await check('staff: manual form fallback creates a review preview', async () => {
    await page.getByRole('button', { name: 'Manual Report Form' }).click();
    await page.getByLabel(/Completed activities \(one per line\)/).fill('Swept the corridor');
    await page.getByLabel(/Pending items/).fill('Painting of the gate');
    await page.getByRole('button', { name: 'Create Review Preview' }).click();
    await until(async () => (await cards().count()) === 5, 'fifth card from manual form');
    assert(/Swept the corridor/.test(await cards().nth(4).innerText()), 'manual item missing');
  });
  await check('staff: editing a draft supersedes the old card (inactive) and creates an updated one', async () => {
    const old = cards().nth(1);
    await old.getByRole('button', { name: 'Edit', exact: true }).click();
    await old.getByLabel('Completed item 1').fill('12 कक्षाओं की सफाई की (संपादित)');
    await old.getByRole('button', { name: /Save changes/ }).click();
    await until(async () => /replaced by your newer edit/.test(await old.innerText()), 'old card superseded');
    assert((await old.getByRole('button', { name: /Confirm and submit|Edit|Cancel/ }).count()) === 0, 'superseded card still has actions');
    await until(async () => (await cards().count()) === 6, 'updated card');
    assert(/संपादित/.test(await cards().nth(5).innerText()), 'edited text not in new card');
    await shot(page, 'staff-draft-superseded');
    return axeScan(page, '/chat report draft + superseded draft');
  });
  let savedReportId;
  await check('staff: explicit submission persists the edited report in PostgreSQL', async () => {
    const card = cards().nth(5);
    const tSubmit = performance.now();
    await card.getByRole('button', { name: 'Confirm and submit' }).click();
    await until(async () => /Your report has been saved/.test(await card.innerText()), 'saved banner');
    metrics.submitReportMs = Math.round(performance.now() - tSubmit);
    const t = await card.innerText();
    assert(/Created 1 follow-up task/.test(t), 'follow-up task not announced');
    savedReportId = /Record ID:\s*([0-9a-f-]{36})/.exec(t)?.[1];
    assert(savedReportId, 'record id missing');
    assert(Number(psql('select count(*) from dps_ops.daily_reports')) === 1, 'expected exactly one saved report');
    assert(psql(`select string_agg(body, '|' order by state, position) from dps_ops.report_items where report_id='${savedReportId}'`).includes('संपादित'), 'edited text not persisted');
    assert(Number(psql(`select count(*) from dps_ops.report_items where report_id='${savedReportId}' and state='completed'`)) === 2, 'completed items');
    assert(Number(psql("select count(*) from dps_ops.tasks where status='pending'")) === 1, 'follow-up task not created');
    return { reportId: savedReportId };
  });
  await check('staff: duplicate approval replays safely (no second report or task)', async () => {
    const out = await page.evaluate(async () => {
      const recent = await (await fetch('/api/ops/confirm')).json();
      const id = recent.recent[0].confirmationId;
      const r = await fetch('/api/ops/confirm', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ confirmationId: id, decision: 'approve' }) });
      return { code: r.status, body: await r.json() };
    });
    assert(out.code === 200 && out.body.result.replayed === true && out.body.result.reportId === savedReportId, JSON.stringify(out));
    assert(Number(psql('select count(*) from dps_ops.daily_reports')) === 1 && Number(psql('select count(*) from dps_ops.tasks')) === 1, 'duplicate rows created');
  });
  const taskCards = (label) => page.locator(`section[aria-label="${label}"]`);
  await check('staff: task proposal needs approval; approving persists exactly one task', async () => {
    await send(page, 'Create a task to inspect the water cooler.');
    const card = taskCards('Confirm new task').last();
    await card.waitFor();
    assert(Number(psql("select count(*) from dps_ops.tasks where title ilike '%inspect the water cooler%'")) === 0, 'task written before approval');
    await shot(page, 'staff-task-confirmation');
    await axeScan(page, '/chat task confirmation');
    await card.getByRole('button', { name: 'Approve', exact: true }).click();
    await until(async () => /Task created/.test(await card.innerText()), 'task created banner');
    assert(Number(psql("select count(*) from dps_ops.tasks where title ilike '%inspect the water cooler%'")) === 1, 'task not persisted once');
  });
  await check('staff: cancelling a task proposal saves nothing', async () => {
    await send(page, 'Create a task to repaint the school gate.');
    const card = taskCards('Confirm new task').last();
    await until(async () => /repaint the school gate/.test(await card.innerText()), 'second proposal');
    await card.getByRole('button', { name: 'Cancel', exact: true }).click();
    await until(async () => (await page.locator('section[aria-label="Cancelled task action"]').count()) >= 1, 'cancelled banner');
    assert(Number(psql("select count(*) from dps_ops.tasks where title ilike '%repaint%'")) === 0, 'cancelled task was saved');
  });
  await check('staff: authorized task status update needs approval and bumps the version', async () => {
    await send(page, 'Show pending tasks');
    const list = page.locator('section[aria-label="Pending operational tasks"]').last();
    await list.waitFor();
    const select = list.getByLabel(/Change status for inspect the water cooler/i);
    await select.selectOption('in_progress');
    await list.getByRole('button', { name: 'Approve update' }).click();
    await until(() => psql("select status from dps_ops.tasks where title ilike '%inspect the water cooler%'") === 'in_progress', 'status persisted');
    assert(Number(psql("select version from dps_ops.tasks where title ilike '%inspect the water cooler%'")) === 2, 'version not incremented');
  });
  await check('staff: reload recovers a pending confirmation from the server', async () => {
    await send(page, 'Create a task to check the corridor lights.');
    await taskCards('Confirm new task').filter({ hasText: /corridor lights/i }).first().waitFor(); // the proposal exists server-side once its card shows
    await page.reload();
    const restored = taskCards('Confirm new task').filter({ hasText: /corridor lights/i });
    await restored.first().waitFor({ timeout: 8000 }).catch(async (e) => {
      const api = await page.evaluate(async () => { const j = await (await fetch('/api/ops/confirm')).json(); return JSON.stringify({ pending: j.pending.map((c) => `${c.action}:${c.payload?.title}`), recent: j.recent.map((c) => `${c.action}:${c.state}`) }); }).catch(() => '?');
      const cardsSeen = await page.locator('section.card').evaluateAll((els) => els.map((el) => el.getAttribute('aria-label')));
      throw new Error(`${e.message.split('\n')[0]} | cards: ${JSON.stringify(cardsSeen)} | api: ${api}`);
    });
    assert((await restored.first().getByRole('button', { name: 'Approve', exact: true }).count()) === 1, 'restored confirmation lost its Approve action');
    assert(Number(psql("select count(*) from dps_ops.tasks where title ilike '%corridor lights%'")) === 0, 'restored draft must still be unsaved');
  });

  // ================= SHARED DEVICE =================
  await check('shared device: navigating away and back never shows the previous session after logout (bfcache)', async () => {
    // Leave /chat through a full document load (eligible for bfcache), sign out in another page of the
    // same browser profile, then return with Back. The stale DOM must not be shown.
    await page.getByRole('link', { name: /Notice & Calendar Desk/ }).click();
    await page.waitForURL(/desk\.html/);
    const other = await newPage(dev, 'staff-second-tab');
    await other.goto(`${base}/chat`);
    await other.getByRole('button', { name: /Sign out & clear session/ }).waitFor({ state: 'attached' });
    await other.getByRole('button', { name: /Sign out & clear session/ }).click({ force: true }).catch(async () => {
      await other.evaluate(() => fetch('/api/ops/session', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ action: 'logout' }) }));
    });
    await until(async () => (await other.getByRole('heading', { name: /Sign in to School Operations Demo Operations/ }).count()) === 1, 'second tab signed out');
    await other.close();
    await page.goBack();
    await page.waitForURL(/\/chat/);
    await until(async () => (await page.getByRole('heading', { name: /Sign in to School Operations Demo Operations/ }).count()) === 1, 'sign-in form after Back');
    const t = await bodyText(page);
    for (const secret of ['water cooler', 'corridor lights', 'संपादित', 'maintenance@example.test', 'Maintenance']) assert(!t.includes(secret), `previous user's content visible after Back: ${secret}`);
  });
  await check('shared device: sign-out state clearing, reload and cookie removal', async () => {
    await page.goto(`${base}/chat`);
    await page.getByRole('heading', { name: /Sign in to School Operations Demo Operations/ }).waitFor();
    await signIn('maintenance@example.test');
    await page.getByText(/Test Sign-In Active/).waitFor();
    await send(page, 'Show pending tasks');
    await page.locator('section[aria-label="Pending operational tasks"]').last().waitFor();
    await page.getByRole('button', { name: /Sign out & clear session/ }).click({ force: true });
    await page.getByRole('heading', { name: /Sign in to School Operations Demo Operations/ }).waitFor();
    assert(!/water cooler/.test(await bodyText(page)), 'operational content remained after sign-out');
    assert(!(await dev.cookies()).some((c) => c.name === '__Host-dpsops' && c.value), 'session cookie not cleared');
    await page.reload();
    await page.getByRole('heading', { name: /Sign in to School Operations Demo Operations/ }).waitFor();
    assert(!/water cooler/.test(await bodyText(page)), 'operational content after reload');
  });
  await check('shared device: a no-membership account receives no records', async () => {
    await signIn('nomember@example.test');
    await page.getByRole('alert').filter({ hasText: /./ }).first().waitFor();
    assert((await page.locator('section[aria-label="Pending operational tasks"]').count()) === 0, 'no-membership user sees tasks');
    assert(!/water cooler|संपादित/.test(await bodyText(page)), 'no-membership user sees data');
    const r = await page.evaluate(async () => (await fetch('/api/ops/session')).json());
    assert(r.authenticated === false, 'session exists for a non-member');
  });
  await check('shared device: account switching shows only the new user\'s department and data', async () => {
    await signIn('teacher@example.test');
    await page.getByText(/Test Sign-In Active/).waitFor();
    await send(page, 'Show pending tasks');
    const list = page.locator('section[aria-label="Pending operational tasks"]').last();
    await list.waitFor();
    assert(/No pending tasks found in scope/.test(await list.innerText()), 'teacher sees another department\'s task');
    assert(!/water cooler/.test(await bodyText(page)), 'previous user content visible to the next user');
    await page.getByRole('button', { name: /Sign out & clear session/ }).click({ force: true });
    await page.getByRole('heading', { name: /Sign in to School Operations Demo Operations/ }).waitFor();
  });

  // ================= LEADERSHIP =================
  await check('leadership: sign-in as fictional principal shows the Leadership workspace', async () => {
    await signIn('principal@example.test');
    await page.getByText(/Test Sign-In Active/).waitFor();
    await page.getByRole('heading', { name: /School Leadership Overview/ }).waitFor();
  });
  const summary = () => page.locator('section[aria-label="School operations summary"]').last();
  await check('leadership: summary shows the previously persisted completed activities and open tasks', async () => {
    await send(page, 'Show completed activities today.');
    await summary().waitFor();
    const t = await summary().innerText();
    assert(/संपादित/.test(t), `persisted completed activity missing; card text: ${t.replace(/\s+/g, ' ').slice(0, 500)}`);
    assert(/inspect the water cooler/i.test(t), 'persisted open task missing');
    assert(/Reports submitted/.test(t), 'labels');
    const tile = (label) => summary().locator('.metric-tile', { hasText: label }).locator('.metric-value').innerText();
    assert(Number(await tile('Reports submitted')) === Number(psql('select count(*) from dps_ops.daily_reports')), 'report count != database');
    assert(Number(await tile('Completed activities')) === Number(psql("select count(*) from dps_ops.report_items where state='completed'")), 'completed != database');
    assert(Number(await tile('Open tasks')) === Number(psql("select count(*) from dps_ops.tasks where status<>'completed'")), 'open tasks != database');
    assert(/Missing department reports/.test(t) || /Reports outstanding/.test(t), 'missing submissions not shown');
    await shot(page, 'leadership-summary');
    return axeScan(page, '/chat leadership summary');
  });
  await check('leadership: "last 7 days" shows the date range, factual counts and no invented percentage', async () => {
    const tRange = performance.now();
    await send(page, 'Show operations summary for the last 7 days');
    await until(async () => (await page.locator('section[aria-label="School operations summary"]').count()) >= 2, 'multi-day summary');
    metrics.leadershipRangeSummaryMs = Math.round(performance.now() - tRange);
    const card = summary();
    const t = await card.innerText();
    assert(/\d{4}-\d{2}-\d{2} to \d{4}-\d{2}-\d{2}/.test(t), 'range not displayed');
    assert(/Dates covered:.*7 calendar days/.test(t), 'range explanation missing');
    assert(/No coverage percentage is shown/.test(t), 'percentage caveat missing');
    assert((await card.locator('progress').count()) === 0, 'multi-day card must not render a coverage bar');
    const from = /(\d{4}-\d{2}-\d{2}) to (\d{4}-\d{2}-\d{2})/.exec(t);
    const days = (Date.parse(from[2]) - Date.parse(from[1])) / 86400000 + 1;
    assert(days === 7, `window is ${days} days`);
  });
  await check('leadership: single-day summary keeps its factual coverage bar', async () => {
    await send(page, 'Show operations summary for yesterday');
    await until(async () => (await page.locator('section[aria-label="School operations summary"]').count()) >= 3, 'yesterday summary');
    assert((await summary().locator('progress').count()) === 1, 'single-day coverage bar missing');
  });
  await check('leadership: an unsupported range asks for clarification instead of using today', async () => {
    const before = await page.locator('section[aria-label="School operations summary"]').count();
    await send(page, 'Show operations summary for the last 90 days');
    await until(async () => /limited to 31 days/.test(await bodyText(page)), 'clarification text');
    assert((await page.locator('section[aria-label="School operations summary"]').count()) === before, 'a summary was produced for an unsupported range');
  });
  await check('leadership: missing submissions are listed by department', async () => {
    await send(page, "Which departments haven't submitted their reports?");
    await page.locator('section[aria-label="Department submission status"]').last().waitFor();
    assert(/Missing/.test(await page.locator('section[aria-label="Department submission status"]').last().innerText()), 'no missing label');
  });
  await check('leadership: a task proposed from the Leadership Overview is filed under the selected department and persists on approval', async () => {
    // Writes need a department; the principal belongs to three, so the Active Department selector must stay available here.
    await page.getByLabel('Select active department').selectOption('d0000000-0000-4000-8000-000000000001'); // Maintenance (fictional)
    await send(page, 'Create a task to inspect the gate.');
    const card = taskCards('Confirm new task').filter({ hasText: /inspect the gate/i }).last();
    await card.waitFor();
    assert(/Maintenance/.test(await card.innerText()), 'proposal is not filed under the selected department');
    assert(Number(psql("select count(*) from dps_ops.tasks where title ilike '%inspect the gate%'")) === 0, 'task saved before approval');
    await card.getByRole('button', { name: 'Approve', exact: true }).click();
    await until(() => psql("select department_id from dps_ops.tasks where title ilike '%inspect the gate%'") === 'd0000000-0000-4000-8000-000000000001', 'task persisted under Maintenance');
  });
  await check('leadership: sign out clears operational content', async () => {
    await page.getByRole('button', { name: /Sign out & clear session/ }).click({ force: true });
    await page.getByRole('heading', { name: /Sign in to School Operations Demo Operations/ }).waitFor();
    assert(!/Completed activities|संपादित/.test(await bodyText(page)), 'leadership content remained');
  });

  // ================= PUBLIC PRIVACY (after private data exists) =================
  await check('public: private operational data never appears in public answers', async () => {
    const secrets = [/water cooler/i, /संपादित/, /corridor lights/i, /Swept the corridor/i, /projector is still broken/i];
    for (const q of ['water cooler', 'What did the maintenance department complete today?', 'show the daily report', 'corridor lights task', 'pending tasks of maintenance', 'What did the maintenance team do?']) {
      const r = await fetch(`${base}/api/public/ask`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ question: q }) });
      const j = await r.json();
      for (const s of secrets) assert(!s.test(JSON.stringify(j)), `public answer leaked private data for "${q}"`);
    }
  });

  // ================= KEYBOARD: MOBILE DRAWER =================
  const mobile = await browser.newContext({ viewport: { width: 360, height: 740 }, hasTouch: true });
  mobile.setDefaultTimeout(8000);
  const mp = await newPage(mobile, 'mobile');
  for (const route of ['/public', '/chat (signed in)']) {
    await check(`drawer (360px, ${route}): real Tab / Shift+Tab / Escape containment and focus return`, async () => {
      if (route === '/public') await mp.goto(`${base}/public`);
      else {
        await mp.goto(`${base}/chat`);
        await mp.getByLabel('Work email').fill('principal@example.test');
        await mp.getByLabel('Password').fill(password);
        await mp.getByRole('button', { name: 'Sign in', exact: true }).click();
        await mp.getByText(/Test Sign-In Active/).waitFor();
      }
      const menu = mp.getByRole('button', { name: 'Open navigation menu' });
      await menu.focus();
      await mp.keyboard.press('Enter');
      const aside = mp.locator('aside.sidebar');
      await until(async () => (await aside.getAttribute('role')) === 'dialog', 'drawer role=dialog');
      assert((await aside.getAttribute('aria-modal')) === 'true' && (await aside.getAttribute('aria-label')), 'dialog name/modal');
      const where = () => mp.evaluate(() => { const a = document.activeElement; const s = document.querySelector('aside.sidebar'); return { inside: !!s?.contains(a), label: (a?.getAttribute('aria-label') || a?.textContent || a?.tagName || '').trim().slice(0, 40) }; });
      await until(async () => (await where()).label === 'Close navigation menu', 'initial focus moves to the Close button', 2000);
      assert(await mp.evaluate(() => document.querySelector('.main-column').inert === true), 'background not inert');
      const seen = new Set();
      for (let i = 0; i < 24; i++) { await mp.keyboard.press('Tab'); const w = await where(); assert(w.inside, `Tab #${i + 1} left the drawer (focus on ${w.label})`); seen.add(w.label); }
      assert(seen.size >= 4, `Tab only visited ${seen.size} controls`);
      await mp.keyboard.press('Shift+Tab'); await mp.keyboard.press('Shift+Tab');
      for (let i = 0; i < 24; i++) { await mp.keyboard.press('Shift+Tab'); const w = await where(); assert(w.inside, `Shift+Tab #${i + 1} left the drawer (focus on ${w.label})`); }
      if (route === '/public') { await sleep(500); /* let the slide-in transition finish before capturing */ await shot(mp, 'mobile-drawer-open'); await axeScan(mp, 'mobile drawer open'); }
      await mp.keyboard.press('Escape');
      await until(async () => (await aside.getAttribute('role')) === null, 'drawer closed by Escape');
      assert((await where()).label === 'Open navigation menu', `focus not returned (on ${(await where()).label})`);
      assert(await mp.evaluate(() => document.querySelector('.main-column').inert === false), 'background still inert after close');
      // viewport transition while open: leave modal mode
      await mp.keyboard.press('Enter');
      await until(async () => (await aside.getAttribute('role')) === 'dialog', 'reopened');
      await mp.setViewportSize({ width: 1280, height: 800 });
      await until(async () => (await aside.getAttribute('role')) === null, 'drawer closed on viewport growth');
      assert(await mp.evaluate(() => document.querySelector('.main-column').inert === false), 'background inert on desktop');
      await mp.setViewportSize({ width: 360, height: 740 });
      // backdrop click closes
      await menu.click();
      await until(async () => (await aside.getAttribute('role')) === 'dialog', 'reopened for backdrop');
      await mp.mouse.click(350, 700);
      await until(async () => (await aside.getAttribute('role')) === null, 'drawer closed by backdrop');
    });
  }

  // ================= PERFORMANCE (cold cache, production bundle) =================
  await check('performance: initial transfer, compressed JS, API and heap on the production bundle', async () => {
    const rss = () => {
      try {
        return Math.round(execFileSync('ps', ['-axo', 'rss=,command=']).toString().split('\n')
          .filter((l) => /ms-playwright/.test(l)).reduce((s, l) => s + Number(l.trim().split(/\s+/)[0] || 0), 0) / 1024);
      } catch { return null; }
    };
    const out = {};
    for (const route of ['/public', '/chat', '/desk.html']) {
      const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
      const p = await ctx.newPage();
      let total = 0; let js = 0; let n = 0;
      const pending = [];
      p.on('response', (r) => pending.push((async () => { try { const s = await r.request().sizes(); const b = s.responseBodySize + s.responseHeadersSize; total += b; n++; if (/\.js(\?|$)/.test(r.url())) js += s.responseBodySize; } catch { /* aborted */ } })()));
      const cdp = await ctx.newCDPSession(p);
      await cdp.send('Performance.enable');
      await p.goto(`${base}${route}`, { waitUntil: 'networkidle' });
      await Promise.all(pending);
      const heap = (await cdp.send('Performance.getMetrics').catch(() => ({ metrics: [] }))).metrics?.find((m) => m.name === 'JSHeapUsedSize')?.value;
      out[route] = { requests: n, transferKB: +(total / 1024).toFixed(2), compressedJsKB: +(js / 1024).toFixed(2), jsHeapMB: heap ? +(heap / 1048576).toFixed(1) : null, browserRssMB: rss() };
      await ctx.close();
    }
    const times = [];
    for (let i = 0; i < 20; i++) { const t0 = performance.now(); await fetch(`${base}/api/public/ask`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ question: 'What are the school timings?' }) }).then((r) => r.json()); times.push(performance.now() - t0); }
    times.sort((a, b) => a - b);
    out.publicAskMs = { p50: +times[10].toFixed(2), p95: +times[18].toFixed(2), max: +times[19].toFixed(2) };
    metrics.performance = out;
    for (const r of ['/public', '/chat']) {
      assert(out[r].compressedJsKB < 200, `${r} compressed JS ${out[r].compressedJsKB} KB >= 200`);
      assert(out[r].transferKB < 500, `${r} transfer ${out[r].transferKB} KB >= 500`);
    }
    return out;
  });

  await check('no CSP violations, page errors or unexpected console errors in any journey', () => {
    // Expected negative responses (wrong password 401, refused actions 403/409/422). A 503 is tolerated only from
    // /api/desk: the Notice Desk's Supabase upstream is deliberately unconfigured in this local run, and the desk
    // page shows its own \"service unavailable\" state. Real desk answers need the Supabase upstream and are NOT validated here. Any other 5xx fails.
    const unexpected5xx = serverErrors.filter((p) => p !== '/api/desk');
    assert(!unexpected5xx.length, `unexpected 5xx responses: ${[...new Set(unexpected5xx)].join(', ')}`);
    const allowed = /Failed to load resource: the server responded with a status of (401|403|409|422|503)/;
    const bad = consoleProblems.filter((p) => !(p.kind === 'console' && allowed.test(p.text)));
    assert(!bad.length, bad.slice(0, 5).map((p) => `[${p.label}/${p.step}] ${p.kind}: ${p.text}`).join(' || '));
    return { ignoredExpectedNegativeResponses: consoleProblems.length - bad.length, deskUpstreamUnconfigured503: serverErrors.filter((p) => p === '/api/desk').length };
  });
} catch (e) {
  results.push({ name: `harness: ${step}`, ok: false, ms: 0, error: String(e?.message ?? e).slice(0, 800) });
  console.log(`  FAIL  harness error during "${step}": ${String(e?.message ?? e).split('\n')[0]}`);
} finally {
  await cleanup();
}

const failed = results.filter((r) => !r.ok);
const summary = { when: new Date().toISOString(), buildScript: BUILD_SCRIPT, checks: results.length, passed: results.length - failed.length, failed: failed.length, results, metrics, axe: axeReport, consoleProblems: consoleProblems.slice(0, 40) };
if (OUT) { mkdirSync(OUT, { recursive: true }); writeFileSync(join(OUT, 'release-check-results.json'), JSON.stringify(summary, null, 1)); }
console.log(`\nrelease check: ${summary.passed}/${summary.checks} passed${failed.length ? ` — FAILED: ${failed.map((f) => f.name).join('; ')}` : ''}`);
process.exit(failed.length ? 1 : 0);
