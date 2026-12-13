// POST {campusId, departmentId?, from, to, offset?}: reviewer-triggered recalculation of one bounded batch of employees.
import { route } from '../../../lib/ops/http.mjs';
import { calculate } from '../../../lib/att/server.mjs';

export const config = { api:{ bodyParser:{ sizeLimit:'4kb' } } };
export default route({ POST:req => calculate(req) });
