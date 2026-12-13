// GET ?campusId=&month=YYYY-MM-01&format=csv|json: the monthly summary as the database authorizes it (month.read).
// CSV is built here from get_month with an explicit column list; no GPS, photo or evidence field exists in the source.
import { OpsError, setSessionCookie } from '../../../lib/ops/http.mjs';
import { errorCodes } from '../../../lib/ops/contract.mjs';
import { check, object, uuid, date } from '../../../lib/modules/validate.mjs';
import { rpc, session } from '../../../lib/att/server.mjs';
import { monthCsv } from '../../../lib/att/csv.mjs';

const query = object({ campusId:uuid, month:date, format:{ type:'string', enum:['csv', 'json'] } }, ['campusId', 'month']);

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'private, no-store, max-age=0');
  try {
    if (req.method !== 'GET') { res.setHeader('Allow', 'GET'); throw new OpsError('method_not_allowed', 'Method not allowed.'); }
    const q = { campusId:req.query.campusId, month:req.query.month, ...(req.query.format && { format:req.query.format }) };
    check(query, q, 'invalid_request');
    const s = session(req);
    const month = await rpc(req, 'dps_att_read', s.token, { p_session:s.secret, p_action:'get_month', p:{ campusId:q.campusId, month:q.month } });
    if (q.format === 'json') return res.status(200).json(month);
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', 'attachment; filename="synthetic-attendance-' + String(month.month).slice(0, 7) + '.csv"');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    return res.status(200).send(monthCsv(month));
  } catch (e) {
    const known = e instanceof OpsError;
    if (!known) console.error('att report failed:', e?.name ?? 'Error');
    if (known && e.code === 'unauthenticated') setSessionCookie(res, '', '', 0);
    res.setHeader('Content-Type', 'application/json');
    return res.status(known ? errorCodes[e.code] ?? e.status ?? 500 : 503).json({ status:'failed', error:known ? { code:e.code, message:e.message, ...(e.fields && { fields:e.fields }) } : { code:'service_unavailable', message:'The attendance service is unavailable. Please try again.' } });
  }
}
