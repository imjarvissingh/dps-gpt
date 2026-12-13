import { randomBytes } from 'node:crypto';
import { OpsError, check, limit, readSessionCookie, route, setSessionCookie } from '../../../lib/ops/http.mjs';
import { backend, rpc } from '../../../lib/ops/backend.mjs';
import { requests } from '../../../lib/ops/schema.mjs';

export const config = { api:{ bodyParser:{ sizeLimit:'16kb' } } };
const anonymous = { authenticated:false };

async function revoke(req, session) {
  if (!session) return;
  try { await rpc(req, 'dps_ops_session', session.token, { p_op:'close', p_session:session.secret }); }
  catch (e) { if (e.code !== 'unauthenticated') throw e; } // an expired provider token is already unusable
  await backend(req).signOut(session.token);
}

export default route({
  async GET(req, res) {
    const session = readSessionCookie(req);
    if (!session) return anonymous;
    try {
      const user = await rpc(req, 'dps_ops_session', session.token, { p_op:'me', p_session:session.secret });
      return { authenticated:true, authMode:backend(req).mode, user };
    } catch (e) {
      if (e.code !== 'unauthenticated') throw e;
      setSessionCookie(res, '', '', 0);
      return anonymous;
    }
  },
  async POST(req, res) {
    if (req.body.action === 'logout') {
      check(requests.logout, req.body, 'invalid_request');
      // Clear the browser first so a failing database never leaves a shared device signed in.
      // A failed revocation still surfaces as 503 rather than a false success.
      setSessionCookie(res, '', '', 0);
      await revoke(req, readSessionCookie(req));
      return anonymous;
    }
    check(requests.login, req.body, 'invalid_request');
    const email = req.body.email.trim().toLowerCase();
    const peer = req.socket?.remoteAddress ?? 'unknown';
    // ponytail: peer address only; behind a reverse proxy every user shares it, so key on the
    // proxy's verified client address at deployment time.
    limit('login:'+peer, 30, 15*60_000);
    limit('login:'+peer+':'+email, 10, 15*60_000);
    // Shared device: whoever was signed in on this browser is signed out first.
    await revoke(req, readSessionCookie(req)).catch(() => {});
    setSessionCookie(res, '', '', 0);
    const { token, ttl } = await backend(req).login(email, req.body.password);
    const secret = randomBytes(32).toString('base64url');
    let user;
    try { user = await rpc(req, 'dps_ops_session', token, { p_op:'open', p_session:secret, p_ttl:ttl }); }
    catch (e) { await backend(req).signOut(token); throw e; }
    setSessionCookie(res, secret, token, ttl);
    return { authenticated:true, authMode:backend(req).mode, user };
  }
});
