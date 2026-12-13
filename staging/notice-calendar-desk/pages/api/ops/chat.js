import { randomUUID } from 'node:crypto';
import { check, limit, route } from '../../../lib/ops/http.mjs';
import { actions, requests } from '../../../lib/ops/schema.mjs';
import { interpret } from '../../../lib/ops/ai-gateway.mjs';
import { matchConversationalIntent } from '../../../lib/ops/rules.mjs';
import { indiaToday, perform, signedIn } from '../../../lib/ops/service.mjs';

export const config = { api:{ bodyParser:{ sizeLimit:'16kb' } } };

export default route({
  async POST(req) {
    check(requests.chat, req.body, 'invalid_request');
    const ctx = await signedIn(req);
    limit('chat:'+ctx.user.userId, 20, 60_000);
    const { message, clientRequestId, conversationId = randomUUID(), departmentId } = req.body;
    const base = { conversationId, messageId:randomUUID() };
    const conv = matchConversationalIntent(message);
    if (conv) {
      return {
        ...base, status:'completed', assistantMessage:conv.reply,
        actionProposal:null, confirmation:null, result:null, sources:[],
        inference:{ mode:'deterministic', modelId:null }, error:null
      };
    }
    const found = await interpret(message, { today:indiaToday() });
    const { inference } = found;
    const say = (status, assistantMessage, error = null) =>
      ({ ...base, status, assistantMessage, actionProposal:null, confirmation:null, result:null, sources:[], inference, error });

    if (found.unavailable) {
      const text = 'The assistant model is not available and I could not read that as a command. Use the report form, or try “show pending tasks”.';
      return say('inference_unavailable', text, { code:'inference_unavailable', message:text });
    }
    if (found.question) return say('clarification_required', found.question);

    const spec = actions[found.action];
    // The department comes from the signed-in request, never from the model. It decides where a NEW draft or task is
    // filed. It is not merged into reads: a read with no department already covers every department the user
    // belongs to (SQL enforces that), whereas merging narrowed a principal's school-wide overview to one department.
    const input = departmentId && spec.kind !== 'read' && spec.input.properties.departmentId ? { ...found.input, departmentId } : found.input;
    try {
      const out = await perform(req, ctx, found.action, input, {
        requestId:clientRequestId, source:{ message, departmentId:departmentId ?? null }, inference });
      return { ...base, ...out, inference };
    } catch (e) {
      if (e.code === 'validation_failed') return say('clarification_required', e.message);
      throw e;
    }
  }
});
