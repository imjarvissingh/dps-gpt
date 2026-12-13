// TEST ADAPTER - NOT AUTHENTICATION FOR REAL USE.
// Fictional accounts against a disposable local PostgreSQL via psql, so the slice can run without a
// Supabase instance. It replaces only login and transport; the same SQL functions enforce permissions.
// Refuses to run on Vercel or for a non-loopback client, including one that a tunnel or reverse proxy
// announces in a forwarding header. A proxy that adds no header cannot be detected, so never expose a
// server with this adapter enabled.
// A production build (`next start`) is refused unless the operator also sets
// DPS_OPS_TEST_ADAPTER_ALLOW_PRODUCTION_BUILD to the exact acknowledgement below, and then the server
// socket itself must be a loopback interface. That lets synthetic-data acceptance exercise the real
// production bundle on one machine without making the adapter reachable from a network.
import { execFile } from 'node:child_process';
import { createHmac, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { OpsError } from './http.mjs';
import { sqlError } from './backend.mjs';

// after the six ops accounts and are seeded by scripts/seed_synthetic_f6.sql.
const accounts = Object.fromEntries(['maintenance','teacher','admin','vice','principal','nomember',
  'attteacher','attadmin','attsupport','attdriver','deptreviewer','hr','scheduleadmin','leadership','unused15','unused16','unused17','productadmin','hrb','attteacherb','tbteacher','tbhr','instadmin','tbinstadmin','multihr']
  .map((name,i) => [name+'@example.test', 'a0000000-0000-4000-8000-'+String(i+1).padStart(12,'0')]));
const signingKey = globalThis.__dpsOpsTestKey ??= randomBytes(32);
const sign = body => createHmac('sha256', signingKey).update(body).digest('base64url');
const FUNCTIONS = new Set(['dps_ops_session','dps_ops_read','dps_ops_prepare','dps_ops_confirm',
  'dps_att_read','dps_att_write','dps_attm_read','dps_attm_write','dps_core_read','dps_core_write','dps_conv_prepare','dps_conv_confirm']);
// The one function an anonymous caller may reach, run as the database role `anon` with no identity.
const ANON_FUNCTIONS = new Set();

export const PRODUCTION_ACK = 'loopback-synthetic-acceptance';

export function testAdapterRequested(req) {
  if (process.env.DPS_OPS_TEST_ADAPTER !== '1' || process.env.VERCEL) return false;
  const local = a => ['127.0.0.1','::1','::ffff:127.0.0.1'].includes(a);
  if (process.env.NODE_ENV === 'production' && (process.env.DPS_OPS_TEST_ADAPTER_ALLOW_PRODUCTION_BUILD !== PRODUCTION_ACK || !local(req?.socket?.localAddress))) return false;
  const h = req?.headers ?? {};
  // Next itself fills x-forwarded-for with the socket address, so check values, not presence.
  const claimed = [h['x-forwarded-for'], h['x-real-ip'], h['cf-connecting-ip']].filter(Boolean).join(',');
  return local(req?.socket?.remoteAddress) && !h.forwarded && (!claimed || claimed.split(',').every(a => local(a.trim())));
}

function claims(token) {
  const [body, mac] = String(token).split('.');
  const good = mac && mac.length === sign(body).length && timingSafeEqual(Buffer.from(mac), Buffer.from(sign(body)));
  const data = good ? JSON.parse(Buffer.from(body, 'base64url')) : null;
  if (!data || data.exp < Date.now()) throw new OpsError('unauthenticated', 'Your session ended. Sign in again.');
  return data;
}

function psql(sql, vars) {
  const database = process.env.DPS_OPS_TEST_DATABASE;
  if (!database || !/(_qa|_test)$/.test(database)) throw new OpsError('service_unavailable', 'Set DPS_OPS_TEST_DATABASE to a disposable *_qa or *_test database.');
  const args = ['-X','-q','-At','-v','ON_ERROR_STOP=1','-v','VERBOSITY=sqlstate','-h','127.0.0.1',
    '-p', process.env.DPS_TESTDB_PORT || '55471', '-d', database,
    ...Object.entries(vars).flatMap(([k,v]) => ['-v', k+'='+v]), '-f', '-'];
  return new Promise((resolve, reject) => {
    const child = execFile('psql', args, { timeout:8000, maxBuffer:4e6 }, (error, stdout, stderr) => {
      if (error) return reject(sqlError(/ERROR:\s+([0-9A-Z]{5})/.exec(stderr)?.[1]));
      resolve(stdout.trim().split('\n').at(-1));
    });
    child.stdin.end(sql);
  });
}

export const testBackend = {
  mode:'test-adapter',
  async login(email, password) {
    const expected = process.env.DPS_OPS_TEST_PASSWORD ?? '';
    const ok = expected.length >= 12 && password.length === expected.length && timingSafeEqual(Buffer.from(password.padEnd(512)), Buffer.from(expected.padEnd(512)));
    if (!ok || !Object.hasOwn(accounts, email)) throw new OpsError('unauthenticated', 'Sign-in unsuccessful. Check your credentials.');
    const body = Buffer.from(JSON.stringify({ sub:accounts[email], session_id:randomUUID(), exp:Date.now()+3600e3 })).toString('base64url');
    return { token:body+'.'+sign(body), ttl:3600 };
  },
  async rpc(fn, token, args) {
    const anon = ANON_FUNCTIONS.has(fn);
    const who = anon ? null : claims(token);
    const entries = Object.entries(args).filter(([,v]) => v !== undefined && v !== null);
    if (!(FUNCTIONS.has(fn) || anon) || !entries.every(([k]) => /^p[a-z_]*$/.test(k))) throw new OpsError('invalid_request', 'Unknown operation.');
    const vars = anon ? {} : { sub:who.sub, claims:JSON.stringify({ sub:who.sub, session_id:who.session_id }) };
    for (const [k,v] of entries) vars[k] = typeof v === 'object' ? JSON.stringify(v) : String(v);
    // :'name' is psql's own literal quoting, so values are never concatenated into SQL.
    const out = await psql(
      `begin;\nset local role ${anon ? 'anon' : 'authenticated'};\n` +
      (anon ? '' : "select set_config('request.jwt.claim.sub', :'sub', true), set_config('request.jwt.claims', :'claims', true) \\g /dev/null\n") +
      `select public.${fn}(${entries.map(([k]) => `${k} => :'${k}'`).join(', ')});\ncommit;\n`, vars);
    return JSON.parse(out);
  },
  async signOut() {}
};
