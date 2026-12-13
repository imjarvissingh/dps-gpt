import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { validate } from '../lib/conv/schema.mjs';
import { canUseAssistant } from '../lib/app/workspaces.mjs';
import { PUBLIC_ACTIONS, visibleSuggestions } from '../lib/conv/actions-public.mjs';
import { CONV_ROUTES, createConvClient, MAX_MESSAGE_LENGTH, sanitizeContext } from '../lib/conv/client.js';
import {
  buildContextFromProposal,
  classifyResponse,
  filterSafeLinks,
  isSafeInternalLink,
  isSafeNavHref,
  proposalComparison,
  resolveProposalLifecycle
} from '../components/conv/viewModel.mjs';

const root = resolve(fileURLToPath(new URL('..', import.meta.url)));
const fixturesDoc = JSON.parse(readFileSync(resolve(root, 'contracts/conv-fixtures.json'), 'utf8'));
const fixture = name => {
  const f = fixturesDoc.fixtures.find(x => x.name === name);
  assert.ok(f, `Missing fixture ${name}`);
  return f.body;
};

const campus = (employee, grants = []) => ({ campusId: 'c1', name: 'Sample Campus A (fictional)', employee, grants });
const grant = (role, ...capabilities) => ({ role, capabilities });
const ws = (campuses = [], capabilities = []) => ({
  modules: { operations: true },
  tenants: campuses.length || capabilities.length ? [{ name: 'Fictional School', campuses, capabilities }] : []
});

test('public action metadata conforms to frozen capability-metadata schema and filters by role', () => {
  assert.equal(PUBLIC_ACTIONS.length, 5);
  for (const action of PUBLIC_ACTIONS) {
    assert.deepEqual(validate('capability-metadata', action), []);
  }

  const employeeOnly = ws([campus(true)]);
  const empSuggestions = visibleSuggestions(employeeOnly).map(x => x.id);
  assert.deepEqual(empSuggestions, ['att.my_schedule', 'nav.open_workspace']);

  const readerOnly = ws([campus(false, [grant('hr_reviewer', 'schedule.read')])]);
  const readerSuggestions = visibleSuggestions(readerOnly).map(x => x.id);
  assert.deepEqual(readerSuggestions, ['att.department_schedule', 'att.schedule_history', 'nav.open_workspace']);
  assert.equal(readerSuggestions.includes('att.publish_schedule_change'), false);

  const schedAdmin = ws([campus(false, [grant('schedule_admin', 'schedule.read', 'schedule.write')])]);
  const adminSuggestions = visibleSuggestions(schedAdmin, 4).map(x => x.id);
  assert.equal(adminSuggestions.length, 4);
  assert.ok(adminSuggestions.includes('att.publish_schedule_change'));

  const multiTenant = { ...schedAdmin, tenants: [...schedAdmin.tenants, ...schedAdmin.tenants] };
  assert.deepEqual(visibleSuggestions(multiTenant), []);
});

test('workspace gate eligibility matches single-tenant employee or schedule/campus read', () => {
  assert.equal(canUseAssistant(ws([campus(true)])), true);
  assert.equal(canUseAssistant(ws([campus(false, [grant('schedule_admin', 'schedule.read')])])), true);
  assert.equal(canUseAssistant(ws([campus(false, [grant('hr_reviewer', 'campus.read')])])), true);
  assert.equal(canUseAssistant(ws([], ['tenant.assignments.manage'])), false);
  assert.equal(canUseAssistant({ modules: { operations: true }, tenants: [] }), false);
  const multi = ws([campus(true)]);
  multi.tenants.push(multi.tenants[0]);
  assert.equal(canUseAssistant(multi), false);
});

test('client rejects empty, whitespace-only, and >500 character messages before fetch', async () => {
  let called = 0;
  const client = createConvClient({
    fetchImpl: async () => { called += 1; return new Response('{}'); }
  });

  for (const bad of ['', '   ', '\n\t ', 'x'.repeat(MAX_MESSAGE_LENGTH + 1)]) {
    const res = await client.sendMessage({ message: bad });
    assert.equal(res.ok, false);
    assert.equal(res.data.error.code, 'validation_failed');
  }
  assert.equal(called, 0);
});

test('client sends schema-valid conversation-request and strips campusId from context hints', async () => {
  const sent = [];
  const client = createConvClient({
    fetchImpl: async (url, init) => {
      sent.push({ url, body: JSON.parse(init.body) });
      return new Response(JSON.stringify(fixture('proposal-result')), { status: 200 });
    }
  });

  const msgRes = await client.sendMessage({
    message: 'Change the teaching department\'s working hours to 8 AM–3 PM from December 28.',
    conversationId: '22222222-0000-4000-8000-000000000001'
  });
  assert.equal(msgRes.ok, true);
  assert.equal(sent[0].url, CONV_ROUTES.MESSAGE);
  assert.deepEqual(validate('conversation-request', sent[0].body), []);

  const editRes = await client.sendMessage({
    context: {
      action: 'att.publish_schedule_change',
      slots: {
        departmentId: 'd0000000-0000-4000-8000-000000000011',
        campusId: 'c0000000-0000-4000-8000-000000000001',
        start: '08:30',
        end: '15:30',
        effectiveFrom: '2026-12-28'
      }
    }
  });
  assert.equal(editRes.ok, true);
  assert.equal(Object.hasOwn(sent[1].body.context.slots, 'campusId'), false);
  assert.deepEqual(validate('conversation-request', sent[1].body), []);

  assert.equal(sanitizeContext({ action: 'att.delete_records', slots: {} }), null);
});

test('client sends minimal { confirmationId, decision } payload for approve and cancel', async () => {
  const sent = [];
  const client = createConvClient({
    fetchImpl: async (url, init) => {
      sent.push({ url, body: JSON.parse(init.body) });
      const body = sent.length === 1 ? fixture('confirmed-result') : fixture('cancelled-result');
      return new Response(JSON.stringify(body), { status: 200 });
    }
  });

  const approve = await client.confirmProposal({
    confirmationId: '11111111-0000-4000-8000-000000000001',
    decision: 'approve',
    payload: { forged: true },
    expectedVersion: 99,
    actor: 'a0000000-0000-4000-8000-000000000001'
  });
  assert.equal(approve.ok, true);
  assert.equal(sent[0].url, CONV_ROUTES.CONFIRM);
  assert.deepEqual(Object.keys(sent[0].body).sort(), ['confirmationId', 'decision']);
  assert.deepEqual(validate('confirmation-request', sent[0].body), []);

  const cancel = await client.confirmProposal({
    confirmationId: '11111111-0000-4000-8000-000000000001',
    decision: 'cancel'
  });
  assert.equal(cancel.ok, true);
  assert.deepEqual(Object.keys(sent[1].body).sort(), ['confirmationId', 'decision']);
  assert.deepEqual(validate('confirmation-request', sent[1].body), []);
});

test('every frozen positive response fixture classifies to its expected card kind', () => {
  assert.equal(classifyResponse(fixture('read-own-schedule-result')), 'my_schedule');
  assert.equal(classifyResponse(fixture('own-schedule-unavailable')), 'my_schedule');
  assert.equal(classifyResponse(fixture('config-lookup-result')), 'department_schedule');
  assert.equal(classifyResponse(fixture('empty-department-schedule')), 'department_schedule');
  assert.equal(classifyResponse(fixture('schedule-history-result')), 'schedule_history');
  assert.equal(classifyResponse(fixture('navigation-result')), 'navigation');
  assert.equal(classifyResponse(fixture('clarification-result')), 'clarification');
  assert.equal(classifyResponse(fixture('unsupported-action-result')), 'info');
  assert.equal(classifyResponse(fixture('proposal-result')), 'proposal');
  assert.equal(classifyResponse(fixture('confirmed-result')), 'publication');
  assert.equal(classifyResponse(fixture('replayed-result')), 'publication');
  assert.equal(classifyResponse(fixture('cancelled-result')), 'cancelled');
  assert.equal(classifyResponse(fixture('conflict')), 'error');
  assert.equal(classifyResponse(fixture('expired')), 'error');
  assert.equal(classifyResponse(fixture('hr-cannot-publish')), 'error');
  assert.equal(classifyResponse(fixture('unauthenticated')), 'error');
  assert.equal(classifyResponse(fixture('validation-failure')), 'error');
  assert.equal(classifyResponse(fixture('temporary-unavailability')), 'error');
  assert.equal(classifyResponse(fixture('missing-proposal')), 'error');
  assert.equal(classifyResponse(fixture('rate-limited')), 'error');
});

test('success requires executed state and result.schedule; malformed success is rejected', () => {
  const missingSchedule = fixture('result-missing-schedule');
  assert.equal(classifyResponse(missingSchedule), 'unknown');
  const cancelledAsPublished = fixture('result-cancelled-as-published');
  assert.equal(classifyResponse(cancelledAsPublished), 'unknown');
  const premature = fixture('proposal-executed-prematurely');
  assert.equal(classifyResponse(premature), 'unknown');
});

test('proposal lifecycle, comparison, edit context, and prepare-again context work cleanly', () => {
  const proposal = fixture('proposal-result').confirmation;
  const cmp = proposalComparison(proposal);
  assert.equal(cmp.currentHours, '07:30–14:00');
  assert.equal(cmp.nextHours, '08:00–15:00');
  assert.equal(cmp.hoursChanged, true);
  assert.equal(cmp.daysChanged, false);

  const pending = resolveProposalLifecycle(proposal);
  assert.equal(pending.phase, 'pending');
  assert.equal(pending.canEdit, true);
  assert.equal(pending.canCancel, true);
  assert.equal(pending.canConfirm, true);

  const inFlight = resolveProposalLifecycle(proposal, { inFlight: 'approve' });
  assert.equal(inFlight.phase, 'in_flight');
  assert.equal(inFlight.canConfirm, false);
  assert.equal(inFlight.isBusy, true);

  const confirmed = fixture('confirmed-result');
  const executed = resolveProposalLifecycle(confirmed.confirmation, { result: confirmed.result });
  assert.equal(executed.phase, 'executed');
  assert.equal(executed.isReplayed, false);
  assert.equal(executed.canConfirm, false);

  const replayed = fixture('replayed-result');
  const replayedLife = resolveProposalLifecycle(replayed.confirmation, { result: replayed.result });
  assert.equal(replayedLife.phase, 'executed');
  assert.equal(replayedLife.isReplayed, true);

  const cancelled = fixture('cancelled-result');
  const cancelledLife = resolveProposalLifecycle(cancelled.confirmation, { result: cancelled.result });
  assert.equal(cancelledLife.phase, 'cancelled');
  assert.equal(cancelledLife.isMuted, true);

  const superseded = resolveProposalLifecycle(proposal, { superseded: true });
  assert.equal(superseded.phase, 'superseded');
  assert.equal(superseded.canConfirm, false);

  const expired = resolveProposalLifecycle(proposal, { errorCode: 'confirmation_expired' });
  assert.equal(expired.phase, 'expired');
  assert.equal(expired.canPrepareAgain, true);

  const conflict = resolveProposalLifecycle(proposal, { errorCode: 'conflict', errorMessage: 'The schedule changed since you reviewed it. Ask again.' });
  assert.equal(conflict.phase, 'conflict');
  assert.equal(conflict.canPrepareAgain, true);
  assert.equal(resolveProposalLifecycle(proposal, { errorCode: 'conflict', errorMessage: 'That change was already published and cannot be cancelled here.' }).canPrepareAgain, false);
  const closedCancel = resolveProposalLifecycle(proposal, { errorCode:'conflict', errorMessage:'That proposal is no longer open. Ask again.', originalDecision:'cancel' });
  assert.equal(closedCancel.statusText, 'Proposal closed — cancellation result unavailable');
  assert.equal(closedCancel.canPrepareAgain, false);
  assert.equal(closedCancel.canCheckAgain, false);

  const unknown = resolveProposalLifecycle(proposal, { errorCode: 'service_unavailable' });
  assert.equal(unknown.phase, 'unknown_outcome');
  assert.equal(unknown.canCheckAgain, false);
  for (const originalDecision of ['approve', 'cancel']) {
    assert.equal(resolveProposalLifecycle(proposal, { errorCode: 'service_unavailable', originalDecision }).canCheckAgain, true);
  }
  assert.equal(resolveProposalLifecycle(proposal, { errorCode: 'service_unavailable', originalDecision: 'publish' }).canCheckAgain, false);

  const editCtx = buildContextFromProposal(proposal, { start: '08:30', end: '15:30' });
  assert.equal(Object.hasOwn(editCtx.slots, 'campusId'), false);
  assert.equal(editCtx.slots.start, '08:30');
  assert.equal(editCtx.slots.departmentId, proposal.department.id);
});

test('error handling maps HTTP status codes and invokes onUnauthenticated on 401', async () => {
  const statuses = [
    [400, 'invalid_request'],
    [401, 'unauthenticated'],
    [403, 'forbidden'],
    [404, 'not_found'],
    [409, 'conflict'],
    [410, 'confirmation_expired'],
    [422, 'validation_failed'],
    [429, 'rate_limited'],
    [503, 'service_unavailable']
  ];

  for (const [status, expectedCode] of statuses) {
    let expiredCalls = 0;
    const client = createConvClient({
      onUnauthenticated: () => { expiredCalls += 1; },
      fetchImpl: async () => new Response(JSON.stringify({ status: 'failed', error: { code: expectedCode, message: 'Test' } }), { status })
    });
    const res = await client.sendMessage({ message: 'Hello' });
    assert.equal(res.ok, false);
    assert.equal(res.httpStatus, status);
    assert.equal(res.data.error.code, expectedCode);
    assert.equal(expiredCalls, status === 401 ? 1 : 0);
  }
});

test('navigation and link helpers reject external and executable URLs', () => {
  assert.equal(isSafeNavHref('/hr-attendance'), true);
  assert.equal(isSafeNavHref('/attendance'), true);
  assert.equal(isSafeNavHref('/evil'), false);
  assert.equal(isSafeNavHref('javascript:alert(1)'), false);
  assert.equal(isSafeNavHref('https://example.com'), false);

  assert.equal(isSafeInternalLink('/chat'), true);
  assert.equal(isSafeInternalLink('//evil.test'), false);
  assert.equal(isSafeInternalLink('javascript:alert(1)'), false);
  assert.deepEqual(
    filterSafeLinks([
      { href: '/hr-attendance', label: 'HR Attendance' },
      { href: 'javascript:alert(1)', label: 'Bad' },
      { href: 'https://example.com', label: 'External' }
    ]),
    [{ href: '/hr-attendance', label: 'HR Attendance' }]
  );
});

test('owned frontend files have no browser storage, unsafe HTML, inline styles, or server registry imports', () => {
  const files = [
    'pages/assistant.js',
    'components/conv/ResultCards.js',
    'components/conv/ScheduleProposalCard.js',
    'components/conv/viewModel.mjs',
    'lib/conv/client.js',
    'lib/conv/actions-public.mjs'
  ];

  for (const rel of files) {
    const src = readFileSync(resolve(root, rel), 'utf8')
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .replace(/\/\/.*$/gm, '');
    assert.equal(/\blocalStorage\b|\bsessionStorage\b|\bindexedDB\b/.test(src), false, `${rel} uses browser storage`);
    assert.equal(/dangerouslySetInnerHTML|\binnerHTML\b|\beval\(/.test(src), false, `${rel} uses unsafe HTML/eval`);
    assert.equal(/style=\{\{/.test(src), false, `${rel} uses inline style`);
    assert.equal(/registry\.mjs|parse\.mjs/.test(src), false, `${rel} imports server-only conv module`);
  }
});
