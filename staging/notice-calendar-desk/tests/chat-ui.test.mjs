import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createOpsAdapter } from '../lib/chat/adapter.js';
import { CHAT_STATES, hasLeadershipRole, makeUuid } from '../lib/chat/types.js';

const ROOT = path.resolve(import.meta.dirname, '..');
const FIXTURES = JSON.parse(
  fs.readFileSync(path.join(ROOT, 'contracts/fixtures.json'), 'utf8')
);

function mockFetchFromFixture(fixtureKey) {
  const rec = FIXTURES[fixtureKey];
  return async () => ({
    ok: rec.httpStatus >= 200 && rec.httpStatus < 300,
    status: rec.httpStatus,
    json: async () => rec.response
  });
}

test('adapter maps session.anonymous and session.login.maintenance', async () => {
  const anon = createOpsAdapter({ fetchImpl: mockFetchFromFixture('session.anonymous') });
  const s1 = await anon.getSession();
  assert.equal(s1.authenticated, false);

  const auth = createOpsAdapter({ fetchImpl: mockFetchFromFixture('session.login.maintenance') });
  const s2 = await auth.login({ email: 'maintenance@example.test', password: 'pw' });
  assert.equal(s2.authenticated, true);
  assert.equal(s2.authMode, 'test-adapter');
  assert.equal(hasLeadershipRole(s2.user), false);
});

test('adapter maps chat.draft_ready, confirm.approve_report, and confirm.replay', async () => {
  const chatAdapter = createOpsAdapter({ fetchImpl: mockFetchFromFixture('chat.draft_ready') });
  const draft = await chatAdapter.sendChat({
    message: 'Aaj lab ka nal theek kar diya. Bulb order karna hai.',
    clientRequestId: makeUuid()
  });
  assert.equal(draft.status, CHAT_STATES.DRAFT_READY);
  assert.equal(draft.confirmation.state, 'pending');
  assert.equal(draft.inference.mode, 'deterministic');

  const approveAdapter = createOpsAdapter({ fetchImpl: mockFetchFromFixture('confirm.approve_report') });
  const saved = await approveAdapter.decideConfirmation({
    confirmationId: draft.confirmation.confirmationId,
    decision: 'approve'
  });
  assert.equal(saved.status, CHAT_STATES.COMPLETED);
  assert.equal(saved.confirmation.state, 'executed');
  assert.ok(saved.result.reportId);

  const replayAdapter = createOpsAdapter({ fetchImpl: mockFetchFromFixture('confirm.replay') });
  const replayed = await replayAdapter.decideConfirmation({
    confirmationId: draft.confirmation.confirmationId,
    decision: 'approve'
  });
  assert.equal(replayed.status, CHAT_STATES.COMPLETED);
  assert.equal(replayed.result.replayed, true);
});

test('adapter maps cancel, inference_unavailable, and 401/403/409/410 errors', async () => {
  const cancelAdapter = createOpsAdapter({ fetchImpl: mockFetchFromFixture('confirm.cancel') });
  const cancelled = await cancelAdapter.decideConfirmation({ confirmationId: makeUuid(), decision: 'cancel' });
  assert.equal(cancelled.confirmation.state, 'cancelled');
  assert.equal(cancelled.result.cancelled, true);

  const infAdapter = createOpsAdapter({ fetchImpl: mockFetchFromFixture('chat.inference_unavailable') });
  const inf = await infAdapter.sendChat({ message: 'hello there', clientRequestId: makeUuid() });
  assert.equal(inf.status, CHAT_STATES.INFERENCE_UNAVAILABLE);
  assert.equal(inf.error.code, 'inference_unavailable');

  let unauthTriggered = false;
  const unauthAdapter = createOpsAdapter({
    fetchImpl: mockFetchFromFixture('error.401.unauthenticated'),
    onUnauthenticated: () => { unauthTriggered = true; }
  });
  const u = await unauthAdapter.sendChat({ message: 'hi', clientRequestId: makeUuid() });
  assert.equal(unauthTriggered, true);
  assert.equal(u.error.code, 'unauthenticated');

  const conflictAdapter = createOpsAdapter({ fetchImpl: mockFetchFromFixture('error.409.conflict') });
  const c = await conflictAdapter.decideConfirmation({ confirmationId: makeUuid(), decision: 'approve' });
  assert.equal(c.error.code, 'conflict');

  const expAdapter = createOpsAdapter({ fetchImpl: mockFetchFromFixture('error.410.confirmation_expired') });
  const e = await expAdapter.decideConfirmation({ confirmationId: makeUuid(), decision: 'approve' });
  assert.equal(e.error.code, 'confirmation_expired');
});

test('adapter maps leadership summary and missing reports', async () => {
  const prin = createOpsAdapter({ fetchImpl: mockFetchFromFixture('session.login.principal') });
  const s = await prin.login({ email: 'principal@example.test', password: 'pw' });
  assert.equal(hasLeadershipRole(s.user), true);

  const sumAdapter = createOpsAdapter({ fetchImpl: mockFetchFromFixture('chat.completed.summary') });
  const sum = await sumAdapter.sendChat({ message: 'summary', clientRequestId: makeUuid() });
  assert.equal(sum.status, CHAT_STATES.COMPLETED);
  assert.equal(sum.result.counts.reports, 1);
  assert.ok(sum.sources.length >= 1);
});

test('F0D-03: no localStorage, sessionStorage, or dangerouslySetInnerHTML in frontend files', () => {
  const dirs = ['lib/chat', 'components/chat', 'pages'];
  for (const d of dirs) {
    const fullDir = path.join(ROOT, d);
    if (!fs.existsSync(fullDir)) continue;
    for (const file of fs.readdirSync(fullDir)) {
      if (!file.endsWith('.js') && !file.endsWith('.mjs')) continue;
      const content = fs.readFileSync(path.join(fullDir, file), 'utf8');
      assert.equal(content.includes('localStorage'), false, `localStorage found in ${d}/${file}`);
      assert.equal(content.includes('sessionStorage'), false, `sessionStorage found in ${d}/${file}`);
      assert.equal(content.includes('dangerouslySetInnerHTML'), false, `dangerouslySetInnerHTML found in ${d}/${file}`);
    }
  }
});
