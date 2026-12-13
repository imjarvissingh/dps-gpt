/**
 * Presentation adapter for School Operations Demo frozen backend contract (f2a-1).
 * Connects same-origin routes:
 *   - GET/POST /api/ops/session
 *   - POST /api/ops/chat
 *   - POST /api/ops/action
 *   - GET/POST /api/ops/confirm
 *   - POST /api/desk (public notices only)
 *
 * Never stores tokens, session data, or report bodies in browser-local durable storage (F0D-03).
 */

import { CHAT_STATES, ERROR_COPY, makeUuid, sanitizeText } from './types.js';

const ROUTES = Object.freeze({
  SESSION: '/api/ops/session',
  CHAT: '/api/ops/chat',
  ACTION: '/api/ops/action',
  CONFIRM: '/api/ops/confirm',
  DESK: '/api/desk',
  PUBLIC_ASK: '/api/public/ask'
});

export function createOpsAdapter({
  fetchImpl = typeof fetch === 'function' ? fetch : null,
  onUnauthenticated = null
} = {}) {
  async function requestJson(url, options = {}) {
    if (!fetchImpl) {
      return {
        ok: false,
        httpStatus: 503,
        data: {
          status: CHAT_STATES.FAILED,
          error: { code: 'service_unavailable', message: ERROR_COPY.service_unavailable }
        }
      };
    }

    try {
      const res = await fetchImpl(url, {
        credentials: 'same-origin',
        cache: 'no-store',
        ...options,
        headers: {
          ...(options.body ? { 'Content-Type': 'application/json' } : {}),
          ...(options.headers || {})
        }
      });
      const data = await res.json().catch(() => null);
      // A 401 from the session route is a failed sign-in or "not signed in", never an expired session; reacting to
      // it reset the page state and swallowed the wrong-password message (F4-D finding).
      if (res.status === 401 && url !== ROUTES.SESSION && typeof onUnauthenticated === 'function') {
        onUnauthenticated(data);
      }
      return { ok: res.ok, httpStatus: res.status, data };
    } catch {
      return {
        ok: false,
        httpStatus: 0,
        data: {
          status: CHAT_STATES.FAILED,
          error: { code: 'network_error', message: ERROR_COPY.network_error }
        }
      };
    }
  }

  function normalizeError(httpStatus, data) {
    const code =
      data?.error?.code ||
      (httpStatus === 401
        ? 'unauthenticated'
        : httpStatus === 403
          ? 'forbidden'
          : httpStatus === 404
            ? 'not_found'
            : httpStatus === 409
              ? 'conflict'
              : httpStatus === 410
                ? 'confirmation_expired'
                : httpStatus === 422
                  ? 'validation_failed'
                  : httpStatus === 429
                    ? 'rate_limited'
                    : httpStatus === 503
                      ? 'service_unavailable'
                      : 'invalid_request');
    const message = data?.error?.message || ERROR_COPY[code] || ERROR_COPY.service_unavailable;
    const retryable = httpStatus === 0 || httpStatus === 429 || httpStatus === 503 || code === 'inference_unavailable';
    return {
      code,
      message,
      fields: Array.isArray(data?.error?.fields) ? data.error.fields : [],
      retryable
    };
  }

  async function getSession() {
    const { ok, httpStatus, data } = await requestJson(ROUTES.SESSION, { method: 'GET' });
    if (!ok || !data) {
      return { authenticated: false, error: normalizeError(httpStatus, data) };
    }
    return data;
  }

  async function login({ email, password }) {
    const { ok, httpStatus, data } = await requestJson(ROUTES.SESSION, {
      method: 'POST',
      body: JSON.stringify({
        action: 'login',
        email: sanitizeText(email, 254),
        password: String(password ?? '')
      })
    });
    if (!ok || !data?.authenticated) {
      return { authenticated: false, error: normalizeError(httpStatus, data) };
    }
    return data;
  }

  async function logout() {
    const { ok, httpStatus, data } = await requestJson(ROUTES.SESSION, {
      method: 'POST',
      body: JSON.stringify({ action: 'logout' })
    });
    return ok || httpStatus === 401 ? { authenticated: false } : { authenticated: true, error: normalizeError(httpStatus, data) };
  }

  async function sendChat({ message, clientRequestId, conversationId, departmentId }) {
    const clean = sanitizeText(message);
    const reqId = clientRequestId || makeUuid();
    if (!clean) {
      return {
        status: CHAT_STATES.FAILED,
        error: { code: 'validation_failed', message: 'Please enter a message before sending.', retryable: false }
      };
    }

    const payload = {
      message: clean,
      clientRequestId: reqId,
      ...(conversationId ? { conversationId } : {}),
      ...(departmentId ? { departmentId } : {})
    };

    const { ok, httpStatus, data } = await requestJson(ROUTES.CHAT, {
      method: 'POST',
      body: JSON.stringify(payload)
    });

    if (!ok || !data) {
      return {
        status: CHAT_STATES.FAILED,
        clientRequestId: reqId,
        error: normalizeError(httpStatus, data)
      };
    }

    return {
      ...data,
      clientRequestId: reqId,
      error: data.error ? normalizeError(httpStatus, data) : null
    };
  }

  async function runAction({ action, input, clientRequestId }) {
    const reqId = clientRequestId || makeUuid();
    const { ok, httpStatus, data } = await requestJson(ROUTES.ACTION, {
      method: 'POST',
      body: JSON.stringify({
        action,
        input: input || {},
        clientRequestId: reqId
      })
    });

    if (!ok || !data) {
      return {
        status: CHAT_STATES.FAILED,
        clientRequestId: reqId,
        error: normalizeError(httpStatus, data)
      };
    }

    return {
      ...data,
      clientRequestId: reqId,
      error: data.error ? normalizeError(httpStatus, data) : null
    };
  }

  async function getConfirmations() {
    const { ok, httpStatus, data } = await requestJson(ROUTES.CONFIRM, { method: 'GET' });
    if (!ok || !data) {
      return { pending: [], recent: [], error: normalizeError(httpStatus, data) };
    }
    return {
      pending: Array.isArray(data.pending) ? data.pending : [],
      recent: Array.isArray(data.recent) ? data.recent : [],
      error: null
    };
  }

  async function decideConfirmation({ confirmationId, decision }) {
    const { ok, httpStatus, data } = await requestJson(ROUTES.CONFIRM, {
      method: 'POST',
      body: JSON.stringify({ confirmationId, decision })
    });

    if (!ok || !data) {
      return {
        status: CHAT_STATES.FAILED,
        httpStatus,
        error: normalizeError(httpStatus, data)
      };
    }

    return {
      status: data.status || CHAT_STATES.COMPLETED,
      result: data.result || null,
      confirmation: data.confirmation || null,
      error: data.error ? normalizeError(httpStatus, data) : null
    };
  }

  async function askPublicNoticeDesk(question) {
    const q = sanitizeText(question, 500);
    if (!q) {
      return { ok: false, error: { code: 'validation_failed', message: 'Enter a question up to 500 characters.' } };
    }
    const { ok, httpStatus, data } = await requestJson(ROUTES.DESK, {
      method: 'POST',
      body: JSON.stringify({ action: 'ask', question: q })
    });
    if (!ok || !data) {
      return {
        ok: false,
        httpStatus,
        error: {
          code: httpStatus === 503 ? 'service_unavailable' : 'invalid_request',
          message: data?.error || 'The public notice service is currently unavailable.'
        }
      };
    }
    return { ok: true, data };
  }

  async function askPublicKnowledge(question, category = null) {
    const q = sanitizeText(question, 500);
    if (!q) {
      return { ok: false, error: { code: 'validation_failed', message: 'Enter a question up to 500 characters.' } };
    }
    const { ok, httpStatus, data } = await requestJson(ROUTES.PUBLIC_ASK, {
      method: 'POST',
      body: JSON.stringify({ question: q, ...(category ? { category } : {}) })
    });
    if (!ok || !data) {
      return {
        ok: false,
        httpStatus,
        error: {
          code: 'service_unavailable',
          message: data?.error || 'Public knowledge service is temporarily unavailable.'
        }
      };
    }
    return { ok: true, data };
  }

  return {
    getSession,
    login,
    logout,
    sendChat,
    runAction,
    getConfirmations,
    decideConfirmation,
    askPublicNoticeDesk,
    askPublicKnowledge
  };
}
