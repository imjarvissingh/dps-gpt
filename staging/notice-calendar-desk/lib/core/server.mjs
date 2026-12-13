// F6-E1 core administration server helpers.
// Sessions, CSRF, rate limits and error mapping come from lib/ops/http.mjs;
// authorization is enforced in SQL by dps_core_read / dps_core_write.
import { OpsError, limit, readSessionCookie } from '../ops/http.mjs';
import { rpc } from '../ops/backend.mjs';
import { check, object, uuid } from '../modules/validate.mjs';
import { readActions, writeActions } from './schema.mjs';

export { rpc };

export const envelope = object(
  { action: { type: 'string', minLength: 1, maxLength: 40 }, input: { type: 'object' }, clientRequestId: uuid },
  ['action']
);

export function session(req, bucket = 'core', max = 120) {
  const s = readSessionCookie(req);
  if (!s) throw new OpsError('unauthenticated', 'Sign in to continue.');
  limit(bucket + ':' + s.secret.slice(0, 24), max, 60_000);
  return s;
}

const TABLES = {
  read:  { fn: 'dps_core_read',  specs: Object.fromEntries(Object.entries(readActions).map(([k, v]) => [k, v.input])) },
  write: { fn: 'dps_core_write', specs: Object.fromEntries(Object.entries(writeActions).map(([k, v]) => [k, v.input])) }
};

export async function dispatch(req, kind) {
  check(envelope, req.body, 'invalid_request');
  const { action, input = {}, clientRequestId } = req.body;
  const table = TABLES[kind];
  if (!Object.hasOwn(table.specs, action)) throw new OpsError('invalid_request', 'Unknown configuration operation.');
  check(table.specs[action], input);
  const s = session(req);
  const args = { p_session: s.secret, p_action: action, p: input };
  if (kind === 'write') args.p_request = clientRequestId ?? null;
  return rpc(req, table.fn, s.token, args);
}
