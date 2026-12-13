// Request doubles for the attendance routes (GET with a query string, JSON POST). Not a test file.
export async function hit(handler, { method = 'POST', body, query = {}, cookie, headers } = {}) {
  const sent = new Map(); let payload, text;
  const req = { method, body:body === undefined ? body : JSON.parse(JSON.stringify(body)), query, cookies:cookie ? { '__Host-dpsops':cookie } : {}, socket:{ remoteAddress:'127.0.0.1' },
    headers:headers ?? { host:'localhost:3000', origin:'http://localhost:3000', 'content-type':'application/json' } };
  const res = { setHeader(k, v) { sent.set(k, v); }, status(c) { this.code = c; return this; }, json(d) { payload = d; return this; }, send(t) { text = t; return this; } };
  await handler(req, res);
  const set = sent.get('Set-Cookie');
  return { code:res.code, data:payload, text, headers:sent, cleared:set !== undefined && set.startsWith('__Host-dpsops=;') };
}
export const emp = n => 'e0000000-0000-4000-8000-00000000000' + n;
export const C1 = 'c0000000-0000-4000-8000-000000000001', C2 = 'c0000000-0000-4000-8000-000000000002', C3 = 'c0000000-0000-4000-8000-000000000003';
export const D = n => 'd0000000-0000-4000-8000-0000000000' + n;
