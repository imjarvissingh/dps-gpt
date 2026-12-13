// Pure view-model helpers for conversational cards and proposal lifecycle.
// Used by components/conv/* and tested directly in tests/conv-ui.test.mjs.

import { dayList, hoursText, longDate } from '../att/api.js';

export const ALLOWED_NAV_HREFS = new Set([
  '/chat',
  '/attendance',
  '/hr-attendance',
  '/admin',
  '/leadership'
]);

const INTERNAL_LINK_RE = /^\/[a-z-]+$/;

export function isSafeNavHref(href) {
  return typeof href === 'string' && ALLOWED_NAV_HREFS.has(href);
}

export function isSafeInternalLink(href) {
  return typeof href === 'string' && INTERNAL_LINK_RE.test(href);
}

export function filterSafeLinks(links) {
  if (!Array.isArray(links)) return [];
  return links.filter(l => l && typeof l.label === 'string' && isSafeInternalLink(l.href));
}

export function classifyResponse(res) {
  if (!res || typeof res !== 'object') return 'unknown';
  if (res.status === 'failed' || res.error) return 'error';
  if (res.status === 'clarification_required') return 'clarification';
  if (res.status === 'awaiting_confirmation') {
    return res.confirmation?.state === 'pending' ? 'proposal' : 'unknown';
  }
  if (res.status === 'completed') {
    if (res.confirmation?.state === 'executed' && res.result?.schedule && res.result?.cancelled !== true) {
      return 'publication';
    }
    if (res.confirmation?.state === 'cancelled' && res.result?.cancelled === true) {
      return 'cancelled';
    }
    if (res.confirmation !== null && res.confirmation !== undefined) {
      return 'unknown';
    }
    if (res.actionProposal && res.result) {
      const action = res.actionProposal.action;
      if (action === 'nav.open_workspace' && isSafeNavHref(res.result.href)) return 'navigation';
      if (action === 'att.my_schedule' && typeof res.result.outcome === 'string') return 'my_schedule';
      if (action === 'att.department_schedule' && Array.isArray(res.result.departments)) return 'department_schedule';
      if (action === 'att.schedule_history' && Array.isArray(res.result.versions)) return 'schedule_history';
      return 'unknown';
    }
    if (!res.actionProposal && res.result === null) {
      return 'info';
    }
    return 'unknown';
  }
  return 'unknown';
}

export function safeLongDate(d) {
  if (typeof d !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(d)) return 'Unavailable';
  try {
    return longDate(d);
  } catch {
    return 'Unavailable';
  }
}

export function safeHoursText(v) {
  if (!v || typeof v !== 'object' || !v.dayKind) return 'Unavailable';
  return hoursText(v);
}

export function safeDayList(w) {
  if (w === undefined) return 'Unavailable';
  return dayList(w);
}

export function proposalComparison(confirmation) {
  const before = confirmation?.preview?.before ?? null;
  const proposed = confirmation?.payload?.version ?? null;

  const currentHours = safeHoursText(before);
  const nextHours = safeHoursText(proposed);
  const currentDays = safeDayList(before?.weekdays);
  const nextDays = safeDayList(proposed?.weekdays);
  const currentFrom = before?.effectiveFrom ? safeLongDate(before.effectiveFrom) : 'Unavailable';
  const nextFrom = proposed?.effectiveFrom ? safeLongDate(proposed.effectiveFrom) : 'Unavailable';
  const nextTo = proposed?.effectiveTo ? safeLongDate(proposed.effectiveTo) : null;

  return {
    currentHours,
    nextHours,
    hoursChanged: currentHours !== nextHours,
    currentDays,
    nextDays,
    daysChanged: currentDays !== nextDays,
    currentFrom,
    nextFrom,
    nextTo,
    effectiveToNote: nextTo
      ? `Until ${nextTo}, then previous hours return`
      : 'Until changed again'
  };
}

export function buildContextFromProposal(confirmation, overrides = {}) {
  const depId = confirmation?.department?.id ?? confirmation?.payload?.departmentId;
  const ver = confirmation?.payload?.version;
  const firstShift = ver?.shifts?.[0] ?? {};
  const start = overrides.start ?? firstShift.start;
  const end = overrides.end ?? firstShift.end;
  const effectiveFrom = overrides.effectiveFrom ?? ver?.effectiveFrom;
  const effectiveTo = overrides.effectiveTo !== undefined ? overrides.effectiveTo : ver?.effectiveTo;

  const slots = {};
  if (depId) slots.departmentId = depId;
  if (start) slots.start = start;
  if (end) slots.end = end;
  if (effectiveFrom) slots.effectiveFrom = effectiveFrom;
  if (effectiveTo) slots.effectiveTo = effectiveTo;

  return {
    action: 'att.publish_schedule_change',
    slots
  };
}

export function resolveProposalLifecycle(confirmation, local = {}) {
  const state = confirmation?.state ?? 'pending';
  const hasSchedule = Boolean(local.result?.schedule ?? confirmation?.result?.schedule);
  const isReplayed = Boolean(local.result?.replayed ?? confirmation?.result?.replayed);

  if (local.inFlight) {
    return {
      phase: 'in_flight',
      statusText: local.inFlight === 'cancel' ? 'Cancelling…' : 'Publishing…',
      canEdit: false,
      canCancel: false,
      canConfirm: false,
      canPrepareAgain: false,
      canCheckAgain: false,
      isMuted: false,
      isBusy: true,
      hasSchedule: false,
      isReplayed: false
    };
  }

  if (state === 'executed' && hasSchedule) {
    return {
      phase: 'executed',
      statusText: isReplayed ? 'Already saved — no second change was applied' : 'Published',
      canEdit: false,
      canCancel: false,
      canConfirm: false,
      canPrepareAgain: false,
      canCheckAgain: false,
      isMuted: false,
      isBusy: false,
      hasSchedule: true,
      isReplayed
    };
  }

  if (state === 'cancelled' || local.cancelled) {
    return {
      phase: 'cancelled',
      statusText: 'Cancelled — nothing was published',
      canEdit: false,
      canCancel: false,
      canConfirm: false,
      canPrepareAgain: false,
      canCheckAgain: false,
      isMuted: true,
      isBusy: false,
      hasSchedule: false,
      isReplayed: false
    };
  }

  if (state === 'superseded' || local.superseded) {
    return {
      phase: 'superseded',
      statusText: 'Superseded — replaced by a newer review',
      canEdit: false,
      canCancel: false,
      canConfirm: false,
      canPrepareAgain: false,
      canCheckAgain: false,
      isMuted: true,
      isBusy: false,
      hasSchedule: false,
      isReplayed: false
    };
  }

  if (local.errorCode === 'confirmation_expired' || local.clientExpired) {
    return {
      phase: 'expired',
      statusText: 'Expired — nothing was published',
      canEdit: false,
      canCancel: false,
      canConfirm: false,
      canPrepareAgain: true,
      canCheckAgain: false,
      isMuted: false,
      isBusy: false,
      hasSchedule: false,
      isReplayed: false
    };
  }

  if (state === 'conflict' || local.errorCode === 'conflict') {
    return {
      phase: 'conflict',
      statusText: local.originalDecision === 'cancel' && /no longer open/i.test(local.errorMessage ?? '')
        ? 'Proposal closed — cancellation result unavailable'
        : 'Review conflict — see the server response',
      canEdit: false,
      canCancel: false,
      canConfirm: false,
      canPrepareAgain: /schedule changed/i.test(local.errorMessage ?? ''),
      canCheckAgain: false,
      isMuted: false,
      isBusy: false,
      hasSchedule: false,
      isReplayed: false
    };
  }

  if (
    state === 'failed' ||
    local.errorCode === 'service_unavailable' ||
    local.errorCode === 'inference_unavailable'
  ) {
    return {
      phase: 'unknown_outcome',
      statusText: 'Result uncertain — check the original decision',
      canEdit: false,
      canCancel: false,
      canConfirm: false,
      canPrepareAgain: false,
      canCheckAgain: local.originalDecision === 'approve' || local.originalDecision === 'cancel',
      isMuted: false,
      isBusy: false,
      hasSchedule: false,
      isReplayed: false
    };
  }

  if (state === 'pending') {
    return {
      phase: 'pending',
      statusText: 'Waiting for your confirmation',
      canEdit: true,
      canCancel: true,
      canConfirm: true,
      canPrepareAgain: false,
      canCheckAgain: false,
      isMuted: false,
      isBusy: false,
      hasSchedule: false,
      isReplayed: false
    };
  }

  return {
    phase: 'unknown_outcome',
    statusText: 'Status unavailable — nothing was assumed saved.',
    canEdit: false,
    canCancel: false,
    canConfirm: false,
    canPrepareAgain: true,
    canCheckAgain: false,
    isMuted: false,
    isBusy: false,
    hasSchedule: false,
    isReplayed: false
  };
}
