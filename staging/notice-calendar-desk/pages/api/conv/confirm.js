// POST {confirmationId, decision} -> confirmation-response (conv-api-1). Only the stored proposal supplies arguments:
// no message is parsed here and nothing from the browser is passed on except the identifier and the decision.
import { OpsError, route } from '../../../lib/ops/http.mjs';
import { rpc } from '../../../lib/ops/backend.mjs';
import { session } from '../../../lib/att/server.mjs';
import { validate } from '../../../lib/conv/schema.mjs';

export const config = { api:{ bodyParser:{ sizeLimit:'16kb' } } };

export default route({
  async POST(req) {
    const invalid = validate('confirmation-request', req.body);
    if (invalid.length) throw new OpsError('invalid_request', 'Invalid request.', invalid.slice(0, 20).map(f => f.slice(0, 120)));
    const s = session(req, 'convc', 20);
    const { confirmationId, decision } = req.body;
    const out = await rpc(req, 'dps_conv_confirm', s.token, { p_session:s.secret, p_proposal:confirmationId, p_decision:decision });
    const body = { status:'completed', confirmation:out.confirmation, result:out.result };
    const broken = validate('confirmation-response', body);
    if (broken.length) {
      // The decision has already committed, so never say it did not happen. A retry returns the stored outcome.
      console.error('conv confirm response failed its contract after commit:', confirmationId, broken.slice(0, 5).map(f => f.split(' ')[0]).join(', '));
      throw new OpsError('service_unavailable', 'The decision was received but its result could not be verified. Retry is safe: nothing is published twice.');
    }
    return body;
  }
});
