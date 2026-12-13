// POST {employeeId, workDate, reason}: attributable amendment of a day in a finalized month (HR with calc.record; never your own record).
import { route } from '../../../lib/ops/http.mjs';
import { amend } from '../../../lib/att/server.mjs';

export const config = { api:{ bodyParser:{ sizeLimit:'4kb' } } };
export default route({ POST:req => amend(req) });
