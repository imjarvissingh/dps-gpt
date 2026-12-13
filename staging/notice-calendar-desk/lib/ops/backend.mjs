import { OpsError } from './http.mjs';
import { testBackend, testAdapterRequested } from './test-adapter.mjs';

const unavailable = () => new OpsError('service_unavailable', 'The operations service is unavailable. Please try again.');

// Existing Notice Desk pattern: Supabase Auth password grant + PostgREST RPC with the user's own token.
// No service-role key anywhere.
const supabase = {
  mode:'supabase',
  async call(path, token, data) {
    const base = process.env.DPS_SUPABASE_URL, key = process.env.DPS_SUPABASE_PUBLISHABLE_KEY;
    if (!base || !key) throw new OpsError('service_unavailable', 'The operations service is not configured.');
    const headers = { apikey:key, 'Content-Type':'application/json', ...(token && { Authorization:'Bearer '+token }) };
    const response = await fetch(new URL(path, base), { method:'POST', cache:'no-store', redirect:'error', headers, body:JSON.stringify(data), signal:AbortSignal.timeout(8000) });
    return [response, await response.json().catch(() => null)];
  },
  async login(email, password) {
    const [r, s] = await this.call('/auth/v1/token?grant_type=password', undefined, { email, password });
    if (r.status === 429) throw new OpsError('rate_limited', 'Too many attempts. Please try again later.');
    if (!r.ok || !/^[\w.-]+$/.test(s?.access_token ?? '')) throw new OpsError('unauthenticated', 'Sign-in unsuccessful. Check your credentials.');
    return { token:s.access_token, ttl:Math.min(Number(s.expires_in) || 3600, 3600) };
  },
  async rpc(fn, token, args) {
    const [r, body] = await this.call('/rest/v1/rpc/'+fn, token, args);
    if (r.status === 401) throw new OpsError('unauthenticated', 'Your session ended. Sign in again.');
    if (!r.ok) throw sqlError(body?.code);
    if (!body || typeof body !== 'object') throw unavailable();
    return body;
  },
  async signOut(token) { await this.call('/auth/v1/logout?scope=local', token, {}).catch(() => {}); }
};

export function sqlError(code) {
  if (code === '23505' || code === '40001' || code === '40P01') return new OpsError('conflict', 'The record changed. Reload and try again.');
  if (/^(22|23)/.test(code ?? '')) return new OpsError('validation_failed', 'Check the submitted values.');
  if (code === '42501') return new OpsError('forbidden', 'This account cannot do that.');
  return unavailable();
}

export function backend(req) { return testAdapterRequested(req) ? testBackend : supabase; }

// Runs one RPC and turns the function's returned error object into an HTTP error.
export async function rpc(req, fn, token, args) {
  const out = await backend(req).rpc(fn, token, args);
  if (out?.error) throw new OpsError(out.error.code, out.error.message);
  return out;
}
