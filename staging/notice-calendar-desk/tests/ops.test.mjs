// Unit tests: no database, no network.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { contract } from '../lib/ops/contract.mjs';
import { actions, modelOutput, validate } from '../lib/ops/schema.mjs';
import { interpret, localProvider } from '../lib/ops/ai-gateway.mjs';
import { limit } from '../lib/ops/http.mjs';
import { testAdapterRequested, PRODUCTION_ACK } from '../lib/ops/test-adapter.mjs';
import session from '../pages/api/ops/session.js';
import chat from '../pages/api/ops/chat.js';
import confirm from '../pages/api/ops/confirm.js';
import { call } from './ops_helpers.mjs';

const today = '2026-12-11';
const canned = out => ({ mode:'test', modelId:'canned-test-output', complete:async () => out });

test('published contract matches the runtime schemas', () => {
  const file = JSON.parse(readFileSync(new URL('../contracts/ops-api.schema.json', import.meta.url)));
  assert.deepEqual(file, JSON.parse(JSON.stringify(contract)));
});

test('schemas reject extra, forged, malformed and oversized input', () => {
  const ok = { completed:['a'], pending:[] };
  assert.deepEqual(validate(actions.draft_daily_report.input, ok), []);
  for (const bad of [
    { ...ok, actorId:'x' }, { ...ok, role:'principal' }, { ...ok, confirmed:true }, { completed:['a'] },
    { ...ok, reportDate:'2026-02-30' }, { ...ok, completed:['x'.repeat(501)] }, { ...ok, completed:Array(31).fill('a') },
    { ...ok, followUps:[{ title:'t', assignee:'x' }] }, { ...ok, completed:['a\u0000'] }
  ]) assert.notDeepEqual(validate(actions.draft_daily_report.input, bad), [], JSON.stringify(bad).slice(0,80));
  assert.deepEqual(validate(modelOutput, { kind:'proposed_action', action:'draft_daily_report', input:{} }), []);
  assert.notDeepEqual(validate(modelOutput, { kind:'proposed_action', action:'delete_everything' }), []);
});

test('rules split English, Hindi and Hinglish updates and ask when content is missing', async () => {
  for (const [message, done, pending] of [
    ['Fixed the lab tap. Checked the generator. Bulb order is pending.', 2, 1],
    ['नल ठीक कर दिया। जनरेटर चेक किया। बल्ब मंगवाना बाकी है।', 2, 1],
    ['Aaj pump repair ho gaya, lekin tank cleaning kal karenge', 1, 1]
  ]) {
    const out = await interpret(message, { today, provider:null });
    assert.equal(out.action, 'draft_daily_report', message);
    assert.equal(out.inference.mode, 'deterministic');
    assert.deepEqual([out.input.completed.length, out.input.pending.length, out.input.followUps.length], [done, pending, pending], message);
  }
  assert.ok((await interpret('Aaj ka maintenance report bana do.', { today, provider:null })).question);
  assert.equal((await interpret('hello there', { today, provider:null })).unavailable, true);
  assert.equal((await interpret('create task: check extinguishers', { today, provider:null })).action, 'create_task');
});

test('F3B-02: negated English, Hindi and Hinglish clauses never land in completed', async () => {
  for (const message of [
    'The cooler was not cleaned.',
    'Filters not replaced.',
    'Tank nahi saaf kiya.',
    'टंकी अभी नहीं साफ़ हुई।'
  ]) {
    const out = await interpret(message, { today, provider:null });
    assert.equal(out.action, 'draft_daily_report', message);
    assert.equal(out.input.completed.length, 0, `unexpected completed for: ${message}`);
    assert.equal(out.input.pending.length, 1, `expected pending for: ${message}`);
  }
  const mixed = await interpret('Fixed the lab tap. Bulb order is pending.', { today, provider:null });
  assert.equal(mixed.action, 'draft_daily_report');
  assert.deepEqual(mixed.input.completed, ['Fixed the lab tap']);
  assert.deepEqual(mixed.input.pending, ['Bulb order is pending']);
});

test('F4A-02: Journey B English, Hindi and Hinglish reports split into 2 completed and 1 pending', async () => {
  const cases = [
    'Today I cleaned 12 classrooms, repaired the library light, and the water cooler is still pending.',
    'आज 12 कक्षाओं की सफाई की। पुस्तकालय की लाइट ठीक की। पानी का कूलर अभी ठीक नहीं हुआ है।',
    'Aaj 12 classrooms clean kiye, library ki light repair ki aur water cooler abhi pending hai.'
  ];
  for (const msg of cases) {
    const out = await interpret(msg, { today, provider:null });
    assert.equal(out.action, 'draft_daily_report', msg);
    assert.equal(out.input.completed.length, 2, `completed count for: ${msg} -> ${JSON.stringify(out.input)}`);
    assert.equal(out.input.pending.length, 1, `pending count for: ${msg} -> ${JSON.stringify(out.input)}`);
  }
});

test('F4A-03 & F4A-11: completed activities read intent and natural task creation', async () => {
  const sum = await interpret('Show completed activities today.', { today, provider:null });
  assert.equal(sum.action, 'get_operations_summary');

  const t1 = await interpret('Create a task to inspect the water cooler.', { today, provider:null });
  assert.equal(t1.action, 'create_task');
  assert.equal(t1.input.title, 'inspect the water cooler');

  const tBare = await interpret('Create a task', { today, provider:null });
  assert.ok(tBare.question);

  const { matchConversationalIntent } = await import('../lib/ops/rules.mjs');
  assert.equal(matchConversationalIntent('Hello')?.intent, 'greeting');
  assert.equal(matchConversationalIntent('What can you do?')?.intent, 'help');
  assert.equal(matchConversationalIntent('yes')?.intent, 'confirm_bypass_guard');
});

test('read questions route without a model; multi-sentence updates stay reports', async () => {
  for (const [message, action] of [
    ["Show today's incomplete tasks.", 'list_pending_tasks'],
    ["Which departments haven't submitted their reports?", 'get_department_submission_status'],
    ["Prepare today's operations summary for the principal.", 'get_operations_summary'],
    ['आज की रिपोर्ट दिखाओ', 'list_daily_reports']
  ]) assert.equal((await interpret(message, { today, provider:null })).action, action, message);
  assert.equal((await interpret('Showed visitors around. Pending tasks list is not done.', { today, provider:null })).action, 'draft_daily_report');
});

test('last quarter asks for explicit dates instead of silently using today', async () => {
  const out = await interpret('Show operations summary for last quarter', { today, provider:null });
  assert.ok(out.question?.includes('explicit range'));
  assert.equal(out.action, undefined);
  const valid = await interpret('Show operations summary from 2026-12-01 to 2026-12-11', { today, provider:null });
  assert.deepEqual(valid.input, { from:'2026-12-01', to:'2026-12-11' });
});

test('model output is untrusted: forged, unsupported, malformed or slow never becomes an action', async () => {
  const good = { kind:'proposed_action', action:'draft_daily_report', input:{ completed:['x'], pending:[] } };
  assert.equal((await interpret('zzz', { today, provider:canned(JSON.stringify(good)) })).inference.mode, 'test');
  for (const bad of [
    'not json', '{"kind":"proposed_action"}', { ...good, role:'principal' }, { ...good, action:'update_task_status' },
    { ...good, input:{ ...good.input, departmentId:'d0000000-0000-4000-8000-000000000002' } },
    { ...good, input:{ completed:[], pending:[] } }, { kind:'proposed_action', action:'submit_daily_report', input:{} }
  ]) assert.equal((await interpret('zzz', { today, provider:canned(bad) })).unavailable, true, JSON.stringify(bad));
  const hang = { mode:'test', modelId:'t', complete:() => new Promise(() => {}) };
  const keepAlive = setTimeout(() => {}, 1000);
  assert.equal((await interpret('zzz', { today, provider:hang, timeoutMs:30 })).unavailable, true);
  clearTimeout(keepAlive);
});

test('local provider is loopback-only and sends a schema-constrained request', async t => {
  assert.equal(localProvider('https://api.example.com', 'm'), null);
  assert.equal(localProvider('http://192.168.1.4:8080', 'm'), null);
  assert.equal(localProvider('http://127.0.0.1.evil.test', 'm'), null);
  assert.equal(localProvider(undefined, 'm'), null);
  let seen;
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    seen = { url:String(url), options, body:JSON.parse(options.body) };
    return { ok:true, json:async () => ({ choices:[{ message:{ content:'{"kind":"clarification","question":"Which day?"}' } }] }) };
  });
  const out = await interpret('zzz', { today, provider:localProvider('http://127.0.0.1:11434', 'candidate') });
  assert.equal(out.question, 'Which day?');
  assert.equal(seen.url, 'http://127.0.0.1:11434/v1/chat/completions');
  assert.equal(seen.options.redirect, 'error');
  assert.equal(seen.body.response_format.type, 'json_schema');
});

test('rate limit counts per key and resets after the window', () => {
  for (let i=0;i<3;i++) limit('unit', 3, 1000, 0);
  assert.throws(() => limit('unit', 3, 1000, 1), { code:'rate_limited' });
  limit('unit', 3, 1000, 1001);
});

test('routes enforce method, origin, content type and sign-in', async () => {
  const body = { message:'hi', clientRequestId:'0f000000-0000-4000-8000-000000000001' };
  assert.equal((await call(chat, { method:'GET' })).code, 405);
  const cross = await call(chat, { body, headers:{ host:'desk.test', origin:'https://evil.test', 'content-type':'application/json' } });
  assert.equal(cross.data.error.code, 'origin_rejected');
  assert.equal((await call(chat, { body, headers:{ host:'localhost', origin:'http://localhost', 'content-type':'text/plain' } })).code, 403);
  const anon = await call(chat, { body });
  assert.equal(anon.code, 401);
  assert.match(anon.headers.get('Cache-Control'), /no-store/);
  assert.equal((await call(confirm, { body:{ confirmationId:body.clientRequestId, decision:'approve', confirmed:true } })).code, 400);
  assert.deepEqual((await call(session, { method:'GET' })).data, { authenticated:false });
});

test('test adapter refuses production, Vercel and non-loopback clients', t => {
  const saved = { ...process.env };
  t.after(() => { process.env = saved; });
  const local = { socket:{ remoteAddress:'127.0.0.1' } };
  process.env.DPS_OPS_TEST_ADAPTER = '1';
  delete process.env.VERCEL;
  process.env.NODE_ENV = 'development';
  assert.equal(testAdapterRequested(local), true);
  assert.equal(testAdapterRequested({ socket:{ remoteAddress:'10.0.0.8' } }), false);
  const tunnelled = headers => testAdapterRequested({ ...local, headers });
  assert.equal(tunnelled({ 'x-forwarded-for':'::ffff:127.0.0.1' }), true);
  assert.equal(tunnelled({ 'x-forwarded-for':'203.0.113.9, 127.0.0.1' }), false);
  assert.equal(tunnelled({ 'cf-connecting-ip':'203.0.113.9' }), false);
  assert.equal(tunnelled({ forwarded:'for=203.0.113.9' }), false);
  process.env.NODE_ENV = 'production';
  assert.equal(testAdapterRequested(local), false);
  // Production builds need the explicit acknowledgement AND a loopback server socket.
  const prod = { socket:{ remoteAddress:'127.0.0.1', localAddress:'127.0.0.1' } };
  assert.equal(testAdapterRequested(prod), false, 'no acknowledgement');
  process.env.DPS_OPS_TEST_ADAPTER_ALLOW_PRODUCTION_BUILD = 'yes';
  assert.equal(testAdapterRequested(prod), false, 'wrong acknowledgement');
  process.env.DPS_OPS_TEST_ADAPTER_ALLOW_PRODUCTION_BUILD = PRODUCTION_ACK;
  assert.equal(testAdapterRequested(prod), true);
  assert.equal(testAdapterRequested(local), false, 'server socket address unknown');
  assert.equal(testAdapterRequested({ socket:{ remoteAddress:'127.0.0.1', localAddress:'192.168.1.20' } }), false, 'bound to a LAN interface');
  assert.equal(testAdapterRequested({ socket:{ remoteAddress:'192.168.1.20', localAddress:'127.0.0.1' } }), false, 'remote peer');
  assert.equal(testAdapterRequested({ ...prod, headers:{ 'x-forwarded-for':'203.0.113.9' } }), false, 'forwarded');
  delete process.env.DPS_OPS_TEST_ADAPTER;
  assert.equal(testAdapterRequested(prod), false, 'adapter not enabled');
  process.env.DPS_OPS_TEST_ADAPTER = '1';
  process.env.VERCEL = '1';
  assert.equal(testAdapterRequested(prod), false, 'vercel');
  delete process.env.VERCEL;
  process.env.NODE_ENV = 'development';
  process.env.VERCEL = '1';
  assert.equal(testAdapterRequested(local), false);
});

test('supabase mode uses the user token, never a service key, and signs out on a non-member', async t => {
  const saved = { ...process.env };
  t.after(() => { process.env = saved; });
  delete process.env.DPS_OPS_TEST_ADAPTER;
  process.env.DPS_SUPABASE_URL = 'https://fixture.invalid';
  process.env.DPS_SUPABASE_PUBLISHABLE_KEY = 'publishable';
  const calls = [];
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    calls.push({ path:url.pathname, headers:options.headers });
    const body = url.pathname.endsWith('/token') ? { access_token:'a.b.c', expires_in:3600 }
      : url.pathname.endsWith('/dps_ops_session') ? { error:{ code:'forbidden', message:'This account has no operations role.' } } : {};
    return { ok:true, status:200, json:async () => body };
  });
  const out = await call(session, { body:{ action:'login', email:'a@example.test', password:'p' } });
  assert.equal(out.code, 403);
  assert.equal(out.cookie, '');
  assert.deepEqual(calls.map(c => c.path), ['/auth/v1/token','/rest/v1/rpc/dps_ops_session','/auth/v1/logout']);
  assert.equal(calls[1].headers.Authorization, 'Bearer a.b.c');
  assert.ok(calls.every(c => c.headers.apikey === 'publishable'));
});
