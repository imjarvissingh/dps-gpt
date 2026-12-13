// POST {action, input}: the seven dps_att_read actions of att-api-1. The session is the cookie; nothing else identifies the caller.
import { route } from '../../../lib/ops/http.mjs';
import { dispatch } from '../../../lib/att/server.mjs';

export const config = { api:{ bodyParser:{ sizeLimit:'16kb' } } };
export default route({ POST:req => dispatch(req, 'read') });
