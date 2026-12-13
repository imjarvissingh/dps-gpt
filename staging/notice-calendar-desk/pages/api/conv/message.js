// POST conversation-request -> conversation-response (conv-api-1).
// validate -> session -> server-derived scope -> deterministic parser -> closed registry -> validated envelope.
import { randomUUID } from 'node:crypto';
import { OpsError, route } from '../../../lib/ops/http.mjs';
import { rpc } from '../../../lib/ops/backend.mjs';
import { indiaToday, session } from '../../../lib/att/server.mjs';
import { validate, definitions } from '../../../lib/conv/schema.mjs';
import { isBareConfirm, parse } from '../../../lib/conv/parse.mjs';
import { Ask, lookup, run, visibleDepartments } from '../../../lib/conv/registry.mjs';

export const config = { api:{ bodyParser:{ sizeLimit:'16kb' } } };

const carried = slots => Object.fromEntries(Object.entries(slots ?? {}).filter(([k]) => Object.hasOwn(definitions.contextSlots.properties, k)));

async function converse(req) {
  const invalid = validate('conversation-request', req.body);
  if (invalid.length) throw new OpsError('invalid_request', 'Invalid request.', invalid.slice(0, 20).map(f => f.slice(0, 120)));
  const { message, clientRequestId, conversationId = randomUUID(), context = null } = req.body;
  const s = session(req, 'conv', 20);
  const ws = await rpc(req, 'dps_core_read', s.token, { p_session:s.secret, p_action:'workspaces', p:{} });
  if (ws.tenants.length > 1) throw new OpsError('forbidden', 'This account belongs to more than one organisation, so the assistant can’t tell which you mean. Use the workspace pages.');
  const ctx = { req, token:s.token, secret:s.secret, ws, message, requestId:clientRequestId };

  const today = indiaToday();
  let found = parse(message, { today, context });
  // A refusal or a typed “yes” is answered without reading any data.
  const needsNames = found.kind !== 'refused' && !isBareConfirm(message);
  if (needsNames) found = parse(message, { today, context, departments:await visibleDepartments(ctx) });

  const reply = fields => ({ conversationId, messageId:randomUUID(), status:'completed', assistantMessage:'', actionProposal:null, confirmation:null,
    result:null, links:[], sources:[], context:null, inference:{ mode:'deterministic', modelId:null }, error:null, ...fields });
  const askFor = (assistantMessage, action, slots, links = []) =>
    reply({ status:'clarification_required', assistantMessage, links, context:action ? { action, slots:carried(slots) } : null });

  const action = found.action;
  if (action) {
    const entry = lookup(action);
    if (!entry.allowed(ws)) throw new OpsError('forbidden', entry.refusal);
  }
  if (found.kind === 'refused' || found.kind === 'unsupported') return reply({ assistantMessage:found.question });
  if (found.kind === 'clarification') return askFor(found.question, action, found.slots);

  try {
    const { confirmation = null, ...out } = await run(ctx, action, found.slots);
    return reply({ ...out, actionProposal:{ action, input:found.slots }, confirmation,
      ...(confirmation && { status:'awaiting_confirmation' }) });
  } catch (e) {
    if (e instanceof Ask) return askFor(e.message, action, found.slots, e.links);
    throw e;
  }
}

export default route({
  async POST(req) {
    const body = await converse(req);
    const invalid = validate('conversation-response', body);
    if (invalid.length) {
      // Paths only: values can carry request content. Retrying is safe: the only write is an unconfirmed proposal.
      console.error('conv message response failed its contract:', invalid.slice(0, 5).map(f => f.split(' ')[0]).join(', '));
      throw new OpsError('service_unavailable', 'The assistant could not build a reliable answer. Nothing was published. Please try again.');
    }
    return body;
  }
});
