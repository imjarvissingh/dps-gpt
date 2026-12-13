// Minimal Next.js req/res doubles. Not a test file.
export async function call(handler, { method='POST', body, cookie, ip='127.0.0.1', headers } = {}) {
  const sent = new Map();
  const req = {
    method, body, query:{}, cookies:cookie ? { '__Host-dpsops':cookie } : {}, socket:{ remoteAddress:ip },
    headers:headers ?? { host:'localhost:3000', origin:'http://localhost:3000', 'content-type':'application/json' }
  };
  const res = {
    setHeader(name,value) { sent.set(name,value); },
    status(code) { this.code = code; return this; },
    json(data) { this.data = data; return this; }
  };
  await handler(req,res);
  const set = sent.get('Set-Cookie');
  return { code:res.code, data:res.data, headers:sent, cookie:set === undefined ? undefined : set.split(';')[0].split('=').slice(1).join('=') };
}
