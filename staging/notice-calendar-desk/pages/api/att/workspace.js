// GET: the caller's authorized workspace (modules, tenant, campuses, per-grant capabilities) from dps_core_read('workspaces').
// A module-local adapter until the shared core routes exist (F6-E1); it takes nothing from the client.
import { route } from '../../../lib/ops/http.mjs';
import { rpc, session } from '../../../lib/att/server.mjs';

export default route({ GET:async req => {
  const s = session(req);
  return rpc(req, 'dps_core_read', s.token, { p_session:s.secret, p_action:'workspaces', p:{} });
} });
