// Browser-side transport for the frozen conv-api-1 contract.
// Ephemeral in-memory calls only; never writes to localStorage, sessionStorage, or IndexedDB.

export const CONV_ROUTES = Object.freeze({
  MESSAGE: '/api/conv/message',
  CONFIRM: '/api/conv/confirm'
});

export const MAX_MESSAGE_LENGTH = 500;

const ALLOWED_CONTEXT_ACTIONS = new Set([
  'nav.open_workspace',
  'att.my_schedule',
  'att.department_schedule',
  'att.schedule_history',
  'att.publish_schedule_change'
]);

const ALLOWED_CONTEXT_SLOTS = ['departmentId', 'start', 'end', 'effectiveFrom', 'effectiveTo', 'date'];

export const ERROR_MESSAGES = Object.freeze({
  invalid_request: 'The request could not be processed. Check the details and try again.',
  unauthenticated: 'Your session ended. Please sign in again.',
  forbidden: 'You do not have permission for this action.',
  origin_rejected: 'This request was blocked by origin protection. Reload the page and try again.',
  not_found: 'This review was not found.',
  method_not_allowed: 'This request method is not supported.',
  conflict: 'The schedule changed after this review was prepared. Nothing was published. Prepare the change again.',
  confirmation_expired: 'This review expired. Nothing was published. Prepare the change again.',
  validation_failed: 'Check the requested values and try again.',
  rate_limited: 'Too many requests right now. Wait a moment and try again.',
  inference_unavailable: 'The assistant is temporarily unavailable. Retry is safe.',
  service_unavailable: 'The service is temporarily unavailable. Retry is safe.'
});

const STATUS_TO_CODE = Object.freeze({
  400: 'invalid_request',
  401: 'unauthenticated',
  403: 'forbidden',
  404: 'not_found',
  405: 'method_not_allowed',
  409: 'conflict',
  410: 'confirmation_expired',
  422: 'validation_failed',
  429: 'rate_limited',
  503: 'service_unavailable'
});

export function newRequestId() {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  throw new Error('crypto.randomUUID is required');
}

export function sanitizeContext(context) {
  if (!context || typeof context !== 'object' || Array.isArray(context)) return undefined;
  if (!ALLOWED_CONTEXT_ACTIONS.has(context.action)) {
    return null;
  }
  const rawSlots = context.slots && typeof context.slots === 'object' && !Array.isArray(context.slots)
    ? context.slots
    : {};
  const slots = {};
  for (const key of ALLOWED_CONTEXT_SLOTS) {
    if (typeof rawSlots[key] === 'string' && rawSlots[key].trim() !== '') {
      slots[key] = rawSlots[key].trim();
    }
  }
  return { action: context.action, slots };
}

export function normalizeConvError(httpStatus, body) {
  const rawCode = body?.error?.code;
  const code = typeof rawCode === 'string' && Object.hasOwn(ERROR_MESSAGES, rawCode)
    ? rawCode
    : (STATUS_TO_CODE[httpStatus] ?? 'service_unavailable');
  const rawMsg = typeof body?.error?.message === 'string' ? body.error.message.trim() : '';
  const message = rawMsg && rawMsg.length <= 600 ? rawMsg : ERROR_MESSAGES[code];
  const fields = Array.isArray(body?.error?.fields)
    ? body.error.fields.filter(f => typeof f === 'string').slice(0, 20)
    : [];
  const retryable = httpStatus === 0 || httpStatus === 429 || httpStatus === 503 ||
    code === 'service_unavailable' || code === 'inference_unavailable' || code === 'rate_limited';
  return { code, message, fields, retryable, httpStatus };
}

export function createConvClient({
  fetchImpl = typeof fetch === 'function' ? fetch : null,
  onUnauthenticated = null
} = {}) {
  async function postJson(path, payload) {
    if (!fetchImpl) {
      return {
        ok: false,
        httpStatus: 503,
        data: {
          status: 'failed',
          error: { code: 'service_unavailable', message: ERROR_MESSAGES.service_unavailable, fields: [], retryable: true, httpStatus: 503 }
        }
      };
    }

    try {
      const res = await fetchImpl(path, {
        method: 'POST',
        credentials: 'same-origin',
        cache: 'no-store',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(payload)
      });
      const body = await res.json().catch(() => null);
      if (res.status === 401 && typeof onUnauthenticated === 'function') {
        onUnauthenticated(body);
      }
      if (!res.ok || body?.status === 'failed') {
        return {
          ok: false,
          httpStatus: res.status,
          data: {
            status: 'failed',
            error: normalizeConvError(res.status, body)
          }
        };
      }
      if (!body || typeof body !== 'object') {
        return {
          ok: false,
          httpStatus: res.status || 503,
          data: {
            status: 'failed',
            error: normalizeConvError(503, null)
          }
        };
      }
      return { ok: true, httpStatus: res.status, data: body };
    } catch {
      return {
        ok: false,
        httpStatus: 0,
        data: {
          status: 'failed',
          error: normalizeConvError(0, null)
        }
      };
    }
  }

  async function sendMessage({ message, context, clientRequestId, conversationId } = {}) {
    const reqId = clientRequestId || newRequestId();
    const hasMessage = message !== undefined && message !== null;
    const trimmedMessage = hasMessage ? String(message).trim() : '';

    if (hasMessage && !trimmedMessage && !context) {
      return {
        ok: false,
        httpStatus: 400,
        clientRequestId: reqId,
        data: {
          status: 'failed',
          error: { code: 'validation_failed', message: 'Enter a message before sending.', fields: ['message'], retryable: false, httpStatus: 400 }
        }
      };
    }

    if (trimmedMessage.length > MAX_MESSAGE_LENGTH) {
      return {
        ok: false,
        httpStatus: 400,
        clientRequestId: reqId,
        data: {
          status: 'failed',
          error: { code: 'validation_failed', message: `Keep your message within ${MAX_MESSAGE_LENGTH} characters.`, fields: ['message'], retryable: false, httpStatus: 400 }
        }
      };
    }

    const cleanContext = context ? sanitizeContext(context) : undefined;
    if (context && cleanContext === null) {
      return {
        ok: false,
        httpStatus: 400,
        clientRequestId: reqId,
        data: {
          status: 'failed',
          error: { code: 'invalid_request', message: ERROR_MESSAGES.invalid_request, fields: ['context'], retryable: false, httpStatus: 400 }
        }
      };
    }

    if (!trimmedMessage && !cleanContext) {
      return {
        ok: false,
        httpStatus: 400,
        clientRequestId: reqId,
        data: {
          status: 'failed',
          error: { code: 'validation_failed', message: 'Enter a message before sending.', fields: ['message'], retryable: false, httpStatus: 400 }
        }
      };
    }

    const payload = {
      clientRequestId: reqId,
      ...(trimmedMessage ? { message: trimmedMessage } : {}),
      ...(conversationId ? { conversationId } : {}),
      ...(cleanContext ? { context: cleanContext } : {})
    };

    const res = await postJson(CONV_ROUTES.MESSAGE, payload);
    return { ...res, clientRequestId: reqId };
  }

  async function confirmProposal({ confirmationId, decision } = {}) {
    if (!confirmationId || (decision !== 'approve' && decision !== 'cancel')) {
      return {
        ok: false,
        httpStatus: 400,
        data: {
          status: 'failed',
          error: { code: 'invalid_request', message: ERROR_MESSAGES.invalid_request, fields: ['confirmationId', 'decision'], retryable: false, httpStatus: 400 }
        }
      };
    }

    // Minimal confirmation payload: only { confirmationId, decision }.
    return postJson(CONV_ROUTES.CONFIRM, { confirmationId, decision });
  }

  return { sendMessage, confirmProposal };
}
