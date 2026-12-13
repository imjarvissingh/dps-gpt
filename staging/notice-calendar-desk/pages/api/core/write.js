// POST {action, input, clientRequestId?}: allow-listed dps_core_write actions of core-api-1.
import { route } from '../../../lib/ops/http.mjs';
import { dispatch } from '../../../lib/core/server.mjs';

export const config = { api: { bodyParser: { sizeLimit: '16kb' } } };
export default route({ POST: req => dispatch(req, 'write') });
