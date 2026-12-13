// GET: caller's authorized workspace (modules, tenant, campuses, capabilities) from dps_core_read('workspaces').
import { route } from '../../../lib/ops/http.mjs';
import { rpc, session } from '../../../lib/core/server.mjs';

export default route({
  GET: async req => {
    const s = session(req);
    return rpc(req, 'dps_core_read', s.token, { p_session: s.secret, p_action: 'workspaces', p: {} });
  }
});
