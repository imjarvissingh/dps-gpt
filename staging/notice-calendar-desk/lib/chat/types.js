/**
 * Shared frontend constants, branding config, and safe formatting helpers.
 * No raw HTML rendering; all text is treated as untrusted Unicode.
 */

export const CHAT_STATES = Object.freeze({
  IDLE: 'idle',
  PROCESSING: 'processing',
  CLARIFICATION_REQUIRED: 'clarification_required',
  DRAFT_READY: 'draft_ready',
  AWAITING_CONFIRMATION: 'awaiting_confirmation',
  EXECUTING: 'executing',
  COMPLETED: 'completed',
  FAILED: 'failed',
  INFERENCE_UNAVAILABLE: 'inference_unavailable'
});

export const WORKSPACES = Object.freeze({
  PUBLIC: 'public',
  STAFF: 'staff',
  LEADERSHIP: 'leadership'
});

export const LEADERSHIP_ROLES = Object.freeze(['administrator', 'vice_principal', 'principal']);

export const BRANDING = Object.freeze({
  productName: 'School Operations Demo',
  subtitle: 'School Operations Assistant',
  noticeDeskHref: '/desk.html',
  publicHref: '/public',
  chatHref: '/chat'
});

export const ERROR_COPY = Object.freeze({
  unauthenticated: 'Your session has ended. Please sign in to continue.',
  forbidden: 'You do not have permission to view or perform this action.',
  origin_rejected: 'Request origin was rejected by the server.',
  not_found: 'The requested record was not found within your scope.',
  conflict: 'This item changed or was superseded. Refreshing state—please review again.',
  confirmation_expired: 'This confirmation preview expired (10-minute limit). Please draft again.',
  validation_failed: 'Please check the highlighted fields and try again.',
  invalid_request: 'Invalid request format. Please check your input.',
  rate_limited: 'Too many requests. Please wait a moment and try again.',
  service_unavailable: 'The service is temporarily unavailable. You can safely retry.',
  inference_unavailable:
    'The assistant model is unavailable and rules could not interpret that message. Use the manual report form below.',
  network_error: 'Could not reach the server. Your input is preserved—you can safely retry.'
});

export function makeUuid() {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  // Fallback RFC4122 v4-like UUID for older environments
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
    const r = (Math.random() * 16) | 0;
    const v = c === 'x' ? r : (r & 0x3) | 0x8;
    return v.toString(16);
  });
}

export function getIstDateString(date = new Date()) {
  try {
    return new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Asia/Kolkata',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit'
    }).format(date);
  } catch {
    return date.toISOString().slice(0, 10);
  }
}

export function sanitizeText(value, maxLen = 2000) {
  return String(value ?? '').replace(/\u0000/g, '').trim().slice(0, maxLen);
}

export function hasLeadershipRole(user) {
  return Boolean(
    user?.departments?.some((d) => LEADERSHIP_ROLES.includes(d.role))
  );
}
