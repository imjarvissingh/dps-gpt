import { actions, requests, modelOutput, modelActions } from './schema.mjs';

export const statuses = {
  server:['clarification_required','draft_ready','awaiting_confirmation','completed','failed','inference_unavailable'],
  clientOnly:['idle','processing','executing']
};
export const errorCodes = {
  invalid_request:400, unauthenticated:401, forbidden:403, origin_rejected:403, not_found:404,
  method_not_allowed:405, conflict:409, confirmation_expired:410, validation_failed:422,
  rate_limited:429, inference_unavailable:503, service_unavailable:503
};
export const contract = { version:'f2a-1', statuses, errorCodes, requests, actions, model:{ output:modelOutput, inputs:modelActions } };
