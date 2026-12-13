// POST {action, input, clientRequestId?}: the migration-008 read model (overview, schedule_impact, scope_employees, calc_state)
// and the atomic publish_schedule_change. Allow-listed names only.
import { route } from '../../../lib/ops/http.mjs';
import { dispatch } from '../../../lib/att/server.mjs';
import { xWrite } from '../../../lib/att/x-schema.mjs';

export const config = { api:{ bodyParser:{ sizeLimit:'16kb' } } };
export default route({ POST:req => dispatch(req, Object.hasOwn(xWrite, req.body?.action) ? 'xwrite' : 'xread') });
