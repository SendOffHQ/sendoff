// Deleting your own account (2026-12-04), which both app stores require.
// What must hold: the password is asked for again; a paid subscription stops
// it; the races you made go with it, but only the ones you were shown; you
// come off other people's rosters and their races stay; everything kept per
// account goes; and every session the account had ends at once.
//
//   node worker/test/self-delete.mjs
import worker from '../src/worker.js';
import { fakeD1 } from './fake-d1.mjs';

const ME = 'me@example.com', OTHER = 'other@example.com';
const kv = new Map();
const KV = { async get(k){return kv.has(k)?kv.get(k):null;}, async put(k,v){kv.set(k,v);},
             async delete(k){kv.delete(k);},
             async list({prefix}){return {keys:[...kv.keys()].filter(k=>k.startsWith(prefix)).map(name=>({name}))};} };
globalThis.caches = { default: { async match(){return undefined;}, async put(){}, async delete(){return true;} } };
globalThis.fetch = async (url, opts = {}) => {
  if (String(url).includes('/git/trees/')) return new Response(JSON.stringify({ tree: [] }), { status: 200 });
  if ((opts.method || 'GET') === 'GET') return new Response('{"message":"Not Found"}', { status: 404 });
  return new Response(JSON.stringify({ content: { sha: 'x' } }), { status: 200 });
};
async function cred(pw){
  const salt=new Uint8Array(16); crypto.getRandomValues(salt);
  const km=await crypto.subtle.importKey('raw',new TextEncoder().encode(pw),'PBKDF2',false,['deriveBits']);
  const bits=await crypto.subtle.deriveBits({name:'PBKDF2',salt,iterations:100000,hash:'SHA-256'},km,256);
  const b=a=>Buffer.from(a).toString('base64');
  return { hash:b(new Uint8Array(bits)), salt:b(salt), iterations:100000 };
}
kv.set('user:' + ME, JSON.stringify({ ...await cred('pw'), plan: 'pro' }));
kv.set('user:' + OTHER, JSON.stringify({ ...await cred('pw'), plan: 'pro' }));
kv.set('profile:' + ME, JSON.stringify({ email: ME, displayName: 'Me' }));
const env = { DB: fakeD1(), GITHUB_OWNER:'o', GITHUB_REPO:'r', GITHUB_TOKEN:'t', GITHUB_BRANCH:'main',
  AUTH_KV: KV, ALLOWED_ORIGINS:'*', JWT_SECRET:'s' };
const call = (p, o = {}) => worker.fetch(new Request('https://w' + p, {
  method: o.method || (o.body ? 'POST' : 'GET'),
  headers: { 'Content-Type':'application/json', ...(o.token ? { Authorization: 'Bearer ' + o.token } : {}) },
  ...(o.body ? { body: JSON.stringify(o.body) } : {}) }), env, { waitUntil(){} });
const login = async (e) => (await (await call('/login', { body: { email: e, password: 'pw' } })).json()).token;
const make = (token, slug, by, people = []) => call('/commit', { token, body: { path: `races/${slug}/config.json`, message: 't',
  content: JSON.stringify({ name: slug.toUpperCase(), visibility: 'private', createdBy: by, people, courseType: 'segments',
    course: { segments: [{ fromAid: 'Start', toAid: 'Finish', distanceMi: 10 }] },
    startTime: '2026-10-03T12:00:00Z', runners: [{ id: 'pat', name: 'Pat' }] }) } });
const j = async (r) => [r.status, await r.json().catch(() => null)];

let bad = 0;
const ok = (l, g, w) => { const p = JSON.stringify(g) === JSON.stringify(w); if (!p) bad++;
  console.log(`  ${p?'ok  ':'FAIL'} ${l.padEnd(62)} ${JSON.stringify(g)}${p?'':' expected '+JSON.stringify(w)}`); };

let me = await login(ME);
const other = await login(OTHER);
await make(me, 'mine', ME);
await make(other, 'theirs', OTHER);
await call('/access/add', { token: other, body: { slug: 'theirs', email: ME, role: 'crew' } });

console.log('\nwhat it says will go');
let [st, pv] = await j(await call('/account/delete-me', { token: me }));
ok('the races made, by name, and how many rosters', [st, pv.racesMade, pv.racesOn, pv.paidSubscription],
  [200, [{ slug: 'mine', name: 'MINE' }], 1, false]);

console.log('\nasking without the right password');
ok('is refused', (await call('/account/delete-me', { token: me, body: { password: 'nope', races: ['mine'] } })).status, 403);
ok('and nothing went', [kv.has('user:' + ME), (await call('/get?path=races/mine/config.json', { token: me })).status], [true, 200]);

console.log('\nwith a paid subscription running');
kv.set('billing:' + ME, JSON.stringify({ status: 'active', customerId: 'cus_1' }));
ok('the preview says so', (await j(await call('/account/delete-me', { token: me })))[1].paidSubscription, true);
ok('and it is refused until cancelled', (await call('/account/delete-me', { token: me, body: { password: 'pw', races: ['mine'] } })).status, 409);
kv.set('billing:' + ME, JSON.stringify({ status: 'canceled', customerId: 'cus_1' }));

console.log('\na race made since the list was shown');
await make(me, 'newer', ME);
[st, pv] = await j(await call('/account/delete-me', { token: me, body: { password: 'pw', races: ['mine'] } }));
ok('is not deleted unseen: the new list comes back', [st, pv.racesMade.map(r => r.slug).sort()], [409, ['mine', 'newer']]);
ok('and nothing went', [kv.has('user:' + ME), (await call('/get?path=races/newer/config.json', { token: me })).status], [true, 200]);

console.log('\ndeleting it');
[st, pv] = await j(await call('/account/delete-me', { token: me, body: { password: 'pw', races: ['mine', 'newer'] } }));
ok('goes', [st, pv.racesDeleted, pv.rostersLeft], [200, 2, 1]);
ok('the account and everything kept for it', ['user:', 'profile:', 'billing:'].map(k => kv.has(k + ME)), [false, false, false]);
ok('and the Stripe customer\'s link to it', kv.has('stripecust:cus_1'), false);
ok('the races made are gone for everybody', [(await call('/get?path=races/mine/config.json', { token: other })).status,
  (await call('/get?path=races/newer/config.json', { token: other })).status], [404, 404]);
const theirs = JSON.parse(kv.get('acl:theirs'));
ok('somebody else\'s race stays, without them on it', [theirs.createdBy, theirs.people.map(p => p.email)], [OTHER, []]);

console.log('\nits sessions');
ok('the old session is refused at once', (await call('/account/delete-me', { token: me })).status, 401);
ok('and the password no longer signs in', (await call('/login', { body: { email: ME, password: 'pw' } })).status, 401);

console.log(bad ? `\n${bad} failed\n` : '\nall passed\n');
process.exit(bad ? 1 : 0);
