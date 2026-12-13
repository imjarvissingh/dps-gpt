// POST {action, input, clientRequestId?}: the dps_att_write actions of att-api-1 EXCEPT record_calculation / amend_calculation,
// which only the server-side engine run (calculate.js) may produce.
import { route } from '../../../lib/ops/http.mjs';
import { dispatch } from '../../../lib/att/server.mjs';

export const config = { api:{ bodyParser:{ sizeLimit:'16kb' } } };
export default route({ POST:req => dispatch(req, 'write') });
