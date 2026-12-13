import { formatAnswer, interpretQuestion, validDate } from '../../lib/answer.mjs';
const COOKIE = '__Host-dpsdesk';
const draftFields = ['action','id','revision','title','body','category','audience','start','end','sourceUrl','requestKey'];
const noticeId = /^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/i;
function validRevision(value) {
  return Number.isInteger(value) && value > 0 && value <= 2147483647;
}
class HttpError extends Error { constructor(status,message) { super(message); this.status=status; } }
export const config = { api: { bodyParser: { sizeLimit: '12kb' } } };
function cleanError(response, body) {
  if (response.status === 401) return new HttpError(401,'Your session ended. Please sign in again.');
  if (response.status === 403 || body?.code === '42501') return new HttpError(403,'This account cannot make that change.');
  if (body?.code === '23505') return new HttpError(409,'This draft was already saved with different details. Refresh to see it, then start a new draft.');
  if (response.status === 409 || body?.code === '40001') return new HttpError(409,'The notice changed. Refresh and review the newest revision.');
  if (response.status === 429) return new HttpError(429,'Too many attempts. Please try again later.');
  if (response.status === 400 && /^2[23]/.test(body?.code ?? '')) return new HttpError(400,'Check the notice fields, date range and approved source link.');
  return new HttpError(502,'The notice desk could not reach its data service. Please try again.');
}
async function service(path, token, data) {
  const upstream = process.env.DPS_SUPABASE_URL;
  const key = process.env.DPS_SUPABASE_PUBLISHABLE_KEY;
  if (!upstream || !key) throw new HttpError(503,'The notice desk is not configured.');
  const headers = {apikey:key,'Content-Type':'application/json'};
  if (token) headers.Authorization='Bearer '+token;
  const response=await fetch(new URL(path,upstream),{method:'POST',cache:'no-store',headers,body:JSON.stringify(data),signal:AbortSignal.timeout(8000)});
  const body = await response.json().catch(()=>null);
  if (response.ok && (!body || typeof body !== 'object' || Array.isArray(body))) {
    throw new HttpError(502,'The notice desk received an invalid response from its data service.');
  }
  return [response,body];
}
async function rpc(fn,token,data) {
  const [r,b] = await service('/rest/v1/rpc/'+fn,token,data);
  if (!r.ok) throw cleanError(r,b);
  return b;
}
function cookie(res, token, age) {
  res.setHeader('Set-Cookie',COOKIE+'='+token+'; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age='+age);
}
function sameOrigin(req) {
  try { const u=new URL(req.headers.origin); return u.host === req.headers.host && (u.protocol === 'https:' || (!process.env.VERCEL && u.protocol === 'http:' && ['localhost','127.0.0.1'].includes(u.hostname))); }
  catch { return false; }
}
export default async function handler(req,res) {
  res.setHeader('Cache-Control','private, no-store, max-age=0');
  const token=req.cookies[COOKIE] || undefined;
  try {
    if (req.method === 'GET') {
      const {notice,revision} = req.query;
      if (notice === undefined && revision === undefined) return res.status(200).json(await rpc('dps_notice_list',token,{}));
      if (typeof notice !== 'string' || !noticeId.test(notice) || typeof revision !== 'string' ||
          !/^\d+$/.test(revision) || !validRevision(Number(revision))) throw new HttpError(400,'Invalid notice revision.');
      const scope = {p_mode:'desk',p_date:null,p_categories:null,p_notice:notice,p_revision:Number(revision)};
      const {notices} = await rpc('dps_notice_find',token,scope);
      return res.status(200).json({notices});
    }
    if (req.method !== 'POST') {res.setHeader('Allow','GET, POST'); return res.status(405).json({error:'Method not allowed.'});}
    if (!sameOrigin(req) || req.headers['content-type']?.split(';')[0] !== 'application/json') return res.status(403).json({error:'Request origin not allowed.'});
    const b=req.body;
    if (!b || typeof b!=='object' || Array.isArray(b)) return res.status(400).json({error:'Invalid request.'});
    if (b.action==='logout') { cookie(res,'',0); return res.status(200).json({ok:true}); }
    if (b.action==='login') {
      if (typeof b.email!=='string'||typeof b.password!=='string'||!b.email||!b.password||b.email.length>254||b.password.length>512) return res.status(400).json({error:'Enter your work email and password.'});
      const [r,s]=await service('/auth/v1/token?grant_type=password',undefined,{email:b.email.trim(),password:b.password});
      if (r.status===429) throw cleanError(r,s);
      if (!r.ok || !/^[\w.-]+$/.test(s.access_token??'')) throw new HttpError(401,'Sign-in unsuccessful. Check your credentials or ask the DPS GPT administrator.');
      const desk=await rpc('dps_notice_list',s.access_token,{});
      if (desk.role==='public') throw new HttpError(403,'This account has not been assigned a notice desk role.');
      cookie(res,s.access_token,Math.min(Number(s.expires_in)||3600,3600));
      return res.status(200).json({role:desk.role});
    }
    if (b.action==='ask') {
      if (typeof b.question!=='string'||!b.question.trim()||b.question.length>500) return res.status(400).json({error:'Enter a question of up to 500 characters.'});
      // The family preview uses an anonymous DB request, even for a signed-in staff member.
      const mode=b.mode==='staff'?'desk':'public';
      const query = interpretQuestion(b.question);
      if (query.fallback) return res.status(200).json(query.fallback);
      const {notices,hasMore}=await rpc('dps_notice_find',mode==='public'?undefined:token,{
        p_mode:mode,p_date:query.requested,p_categories:query.categories,p_notice:null,p_revision:null
      });
      return res.status(200).json(formatAnswer(query,notices,hasMore === true));
    }
    if (['draft','publish','retire'].includes(b.action)) {
      if (!token) throw new HttpError(401,'Sign in to manage notices.');
      const allowed = b.action==='draft' ? draftFields : ['action','id','revision'];
      const payload=Object.fromEntries(allowed.filter(key=>Object.hasOwn(b,key)).map(key=>[key,b[key]]));
      const isNew = b.action==='draft' && payload.id===undefined && payload.revision===undefined;
      if (!isNew && (typeof payload.id!=='string' || !noticeId.test(payload.id) || !validRevision(payload.revision))) throw new HttpError(400,'Invalid notice revision.');
      // A new draft needs a client-generated key so a retried create replays instead of duplicating.
      if (isNew && (typeof payload.requestKey!=='string' || !noticeId.test(payload.requestKey))) throw new HttpError(400,'Missing or invalid request key. Reload the page and try again.');
      if (!isNew) delete payload.requestKey;
      if (b.action==='draft' && ['title','body','category','audience'].some(key=>typeof payload[key]!=='string')) throw new HttpError(400,'Complete all required notice fields.');
      if (b.action==='draft' && (!validDate(payload.start) || !validDate(payload.end) || payload.start > payload.end)) {
        throw new HttpError(400,'Enter an effective start and end date in YYYY-MM-DD order.');
      }
      return res.status(200).json(await rpc('dps_notice_write',token,{p:payload}));
    }
    return res.status(400).json({error:'Unknown action.'});
  } catch (e) {
    if (e?.status) { if(e.status===401&&token)cookie(res,'',0); return res.status(e.status).json({error:e.message}); }
    return res.status(502).json({error:'The notice desk could not reach its data service. Please try again.'});
  }
}
