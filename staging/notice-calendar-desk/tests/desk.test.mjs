import { test } from 'node:test';
import assert from 'node:assert/strict';
import handler from '../pages/api/desk.js';

const id = '01000000-0000-4000-8000-000000000001';
const draft = {
  action:'draft', title:'Synthetic notice', body:'Test fixture', category:'general',
  audience:'public', start:'2070-01-01', end:'2070-01-02',
  requestKey:'0c000000-0000-4000-8000-000000000001'
};

async function request(body, options = {}) {
  const headers = new Map();
  const req = {
    method:'POST', body, query:{}, cookies:{'__Host-dpsdesk':'fixture-token'},
    headers:{host:'desk.example.test',origin:'https://desk.example.test','content-type':'application/json'},
    ...options
  };
  const res = {
    setHeader(name,value) { headers.set(name,value); },
    status(code) { this.code = code; return this; },
    json(data) { this.data = data; }
  };
  await handler(req,res);
  return {code:res.code,data:res.data,headers};
}

function service(t, respond) {
  const calls = [];
  const settings = { DPS_SUPABASE_URL:'https://fixture.invalid', DPS_SUPABASE_PUBLISHABLE_KEY:'fixture-key' };
  for (const [key,value] of Object.entries(settings)) {
    const previous = process.env[key];
    process.env[key] = value;
    t.after(() => {
      if (previous === undefined) delete process.env[key];
      else process.env[key] = previous;
    });
  }
  t.mock.method(globalThis,'fetch', async (url, options) => {
    calls.push({path:url.pathname,headers:options.headers,data:JSON.parse(options.body)});
    return respond();
  });
  return calls;
}

test('malformed mutations return 400 before contacting the data service', async t => {
  const calls = service(t, () => Response.json({}));
  for (const payload of [
    {action:'publish'}, {action:'retire',id,revision:0}, {...draft,id:''}, {...draft,revision:1},
    {...draft,id,revision:2147483648}, {...draft,start:'2070-02-30'}, {...draft,end:'2069-12-31'}
  ]) assert.equal((await request(payload)).code,400,JSON.stringify(payload));
  assert.equal(calls.length,0);
});

test('family Q&A requests a specific date and category anonymously', async t => {
  const calls = service(t, () => Response.json({notices:[{
    ...draft,id,revision:1,category:'timing'
  }]}));
  const result = await request({action:'ask',question:'School timings on 2070-01-01?',mode:'public'});
  assert.equal(result.code,200);
  assert.match(result.data.answer,/Synthetic notice/);
  assert.equal(result.data.sources[0].url,'/?notice='+id+'&revision=1#notice-'+id);
  assert.deepEqual(calls,[{
    path:'/rest/v1/rpc/dps_notice_find',
    headers:{apikey:'fixture-key','Content-Type':'application/json'},
    data:{p_mode:'public',p_date:'2070-01-01',p_categories:['timing'],p_notice:null,p_revision:null}
  }]);
});

const {requestKey} = draft;

test('a new draft requires a well-formed request key before contacting the data service', async t => {
  const calls = service(t, () => Response.json({}));
  for (const key of [undefined, '', 'not-a-uuid', 42, requestKey + 'x']) {
    assert.equal((await request({...draft, requestKey:key})).code,400,String(key));
  }
  assert.equal(calls.length,0);
});

test('the request key is forwarded for a new draft and stripped from edits', async t => {
  const calls = service(t, () => Response.json({id,revision:1,action:'draft'}));
  assert.equal((await request({...draft,requestKey})).code,200);
  assert.equal(calls[0].data.p.requestKey,requestKey);
  assert.equal((await request({...draft,id,revision:1,requestKey})).code,200);
  assert.equal(Object.hasOwn(calls[1].data.p,'requestKey'),false);
});

test('a replayed create returns the original notice unchanged', async t => {
  service(t, () => Response.json({id,revision:1,action:'draft',replayed:true}));
  const result = await request({...draft,requestKey});
  assert.equal(result.code,200);
  assert.deepEqual(result.data,{id,revision:1,action:'draft',replayed:true});
});

test('a reused key with a different payload is a 409 with its own message', async t => {
  service(t, () => Response.json({code:'23505',message:'Request key already used for a different notice'},{status:409}));
  const result = await request({...draft,requestKey});
  assert.equal(result.code,409);
  assert.match(result.data.error,/already saved with different details/);
});

test('a missing session returns 401 and an expired upstream session clears the cookie', async t => {
  const calls = service(t, () => Response.json({},{status:401}));
  assert.equal((await request(draft,{cookies:{}})).code,401);
  assert.equal(calls.length,0);
  const result = await request(undefined,{method:'GET'});
  assert.equal(result.code,401);
  assert.match(result.headers.get('Set-Cookie'),/HttpOnly; Secure; SameSite=Strict; Max-Age=0/);
  assert.equal(result.headers.get('Cache-Control'),'private, no-store, max-age=0');
});

test('Q&A discloses when the database found more than four eligible notices', async t => {
  const notices = Array.from({length:4},(_,i) => ({
    ...draft,id,revision:i+1,title:'Sample '+(i+1),category:'timing'
  }));
  service(t, () => Response.json({notices,hasMore:true}));
  const result = await request({action:'ask',question:'School timings on 2070-01-01?',mode:'public'});
  assert.equal(result.code,200);
  assert.match(result.data.answer,/Showing 4 notices\. More approved notices match/);
  assert.equal(result.data.sources.length,4);
});
