import { check, route } from '../../../lib/ops/http.mjs';
import { requests } from '../../../lib/ops/schema.mjs';
import { perform, signedIn } from '../../../lib/ops/service.mjs';

export const config = { api:{ bodyParser:{ sizeLimit:'16kb' } } };

export default route({
  async POST(req) {
    check(requests.action, req.body, 'invalid_request');
    const ctx = await signedIn(req);
    const { action, input, clientRequestId } = req.body;
    return perform(req, ctx, action, input, { requestId:clientRequestId });
  }
});
