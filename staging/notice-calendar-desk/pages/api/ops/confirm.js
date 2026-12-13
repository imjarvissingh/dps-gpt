import { check, route } from '../../../lib/ops/http.mjs';
import { requests } from '../../../lib/ops/schema.mjs';
import { rpc } from '../../../lib/ops/backend.mjs';
import { signedIn } from '../../../lib/ops/service.mjs';

export const config = { api:{ bodyParser:{ sizeLimit:'16kb' } } };

export default route({
  async GET(req) {
    const ctx = await signedIn(req);
    return rpc(req, 'dps_ops_read', ctx.token, { p_session:ctx.secret, p_action:'list_confirmations', p:{} });
  },
  async POST(req) {
    check(requests.confirm, req.body, 'invalid_request');
    const ctx = await signedIn(req);
    const { confirmationId, decision } = req.body;
    const out = await rpc(req, 'dps_ops_confirm', ctx.token, { p_session:ctx.secret, p_confirmation:confirmationId, p_decision:decision });
    return { status:'completed', result:out.result, confirmation:out.confirmation };
  }
});
