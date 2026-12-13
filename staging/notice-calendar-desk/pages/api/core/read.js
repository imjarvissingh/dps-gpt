// POST {action, input}: allow-listed dps_core_read actions of core-api-1.
import { route } from '../../../lib/ops/http.mjs';
import { dispatch } from '../../../lib/core/server.mjs';

export const config = { api: { bodyParser: { sizeLimit: '16kb' } } };
export default route({ POST: req => dispatch(req, 'read') });
