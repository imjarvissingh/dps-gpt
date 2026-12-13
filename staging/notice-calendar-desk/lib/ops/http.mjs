import { errorCodes } from './contract.mjs';
import { validate } from './schema.mjs';

export class OpsError extends Error {
  constructor(code, message, fields) { super(message); this.code = code; this.status = errorCodes[code] ?? 500; this.fields = fields; }
}
export function check(schema, value, code = 'validation_failed') {
  const fields = validate(schema, value);
  if (fields.length) throw new OpsError(code, 'Check the highlighted fields.', fields.slice(0,20));
}

// ponytail: in-memory fixed window, correct for one server process only; move to the database
// or the reverse proxy before running more than one instance.
const windows = globalThis.__dpsOpsLimits ??= new Map();
export function limit(key, max, windowMs, now = Date.now()) {
  if (windows.size > 5000) for (const [k,w] of windows) if (w.until <= now) windows.delete(k);
  let w = windows.get(key);
  if (!w || w.until <= now) windows.set(key, w = { count:0, until:now+windowMs });
  if (++w.count > max) throw new OpsError('rate_limited', 'Too many attempts. Please try again later.');
}

const COOKIE = '__Host-dpsops';
export function setSessionCookie(res, secret, token, age) {
  res.setHeader('Set-Cookie', COOKIE+'='+(secret ? secret+'~'+token : '')+'; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age='+age);
}
export function readSessionCookie(req) {
  const [secret, token] = String(req.cookies?.[COOKIE] ?? '').split('~');
  return secret && token && /^[\w-]{32,}$/.test(secret) && /^[\w.-]+$/.test(token) ? { secret, token } : null;
}
function sameOrigin(req) {
  try {
    const u = new URL(req.headers.origin);
    return u.host === req.headers.host && (u.protocol === 'https:' || (!process.env.VERCEL && u.protocol === 'http:' && ['localhost','127.0.0.1'].includes(u.hostname)));
  } catch { return false; }
}

// Wraps a route: method allowlist, CSRF checks, no-store, and sanitised error mapping.
export function route(methods) {
  return async function handler(req, res) {
    res.setHeader('Cache-Control', 'private, no-store, max-age=0');
    try {
      const run = methods[req.method];
      if (!run) { res.setHeader('Allow', Object.keys(methods).join(', ')); throw new OpsError('method_not_allowed', 'Method not allowed.'); }
      if (req.method !== 'GET') {
        if (!sameOrigin(req) || req.headers['content-type']?.split(';')[0] !== 'application/json') throw new OpsError('origin_rejected', 'Request origin not allowed.');
        if (!req.body || typeof req.body !== 'object' || Array.isArray(req.body)) throw new OpsError('invalid_request', 'Invalid request.');
      }
      return res.status(200).json(await run(req, res));
    } catch (e) {
      const known = e instanceof OpsError;
      // Class name only: messages from lower layers can carry request content.
      if (!known) console.error('ops route failed:', e?.name ?? 'Error');
      if (known && e.code === 'unauthenticated') setSessionCookie(res, '', '', 0);
      const error = known ? { code:e.code, message:e.message, ...(e.fields && { fields:e.fields }) }
        : { code:'service_unavailable', message:'The operations service is unavailable. Please try again.' };
      return res.status(known ? e.status : 503).json({ status:'failed', error });
    }
  };
}
