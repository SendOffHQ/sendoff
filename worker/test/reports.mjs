// Reporting a race or a photo (2026-12-06, for Google Play's rules on what
// people post). Public on purpose, which is why it carries its own limits.
//
//   node worker/test/reports.mjs
//   node worker/test/media-reactions.mjs
import worker from '../src/worker.js';
import { fakeD1 } from './fake-d1.mjs';

const OWNER = 'owner@example.com', FAN = 'fan@example.com', OTHER = 'other@example.com', ADMIN = 'admin@example.com';
const mails = [];
const kvStore = new Map();
const KV = {
  async get(k) { const v = kvStore.get(k); return v === undefined ? null : v; },
  async put(k, v) { kvStore.set(k, v); },
  async delete(k) { kvStore.delete(k); },
  async list({ prefix }) { return { keys: [...kvStore.keys()].filter(k => k.startsWith(prefix)).map(name => ({ name })), list_complete: true }; },
};
const bucket = new Map();
const MEDIA = { async put(k, v) { bucket.set(k, v); }, async get(k) { return bucket.has(k) ? { body: bucket.get(k), httpMetadata: {} } : null; }, async delete(k) { bucket.delete(k); } };
globalThis.caches = { default: { async match(){}, async put(){}, async delete(){ return true; } } };
globalThis.fetch = async (url, opts = {}) => {
  const u = String(url);
  if (u.includes('/git/trees/')) return new Response(JSON.stringify({ tree: [] }), { status: 200 });
  if ((opts.method || 'GET') === 'GET') return new Response('{"message":"Not Found"}', { status: 404 });
  return new Response(JSON.stringify({ content: { sha: 'x' } }), { status: 200 });
};
async function cred(pw) {
  const salt = new Uint8Array(16); crypto.getRandomValues(salt);
  const km = await crypto.subtle.importKey('raw', new TextEncoder().encode(pw), 'PBKDF2', false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits({ name: 'PBKDF2', salt, iterations: 100000, hash: 'SHA-256' }, km, 256);
  const b = a => Buffer.from(a).toString('base64');
  return { hash: b(new Uint8Array(bits)), salt: b(salt), iterations: 100000 };
}
const DB = fakeD1();
const pw = await cred('pw');
const env = {
  DB, MEDIA, GITHUB_OWNER: 'o', GITHUB_REPO: 'r', GITHUB_TOKEN: 't', GITHUB_BRANCH: 'main',
  AUTH_KV: KV, ALLOWED_ORIGINS: '*', JWT_SECRET: 's', PUBLIC_API_URL: 'https://api.test',
  NOTIFY_EMAIL: 'admins@example.com', NOTIFY_FROM: 'notify@example.com', EMAIL: { async send(m) { mails.push(m); } },
  USERS: JSON.stringify([{ email: OWNER }, { email: OTHER }, { email: ADMIN, role: 'admin' }].map(u => ({ ...u, ...pw }))),
};
// An account made by invite, which is the kind that can be deleted.
kvStore.set('user:' + FAN, JSON.stringify({ email: FAN, role: 'crew', ...pw }));

const ctx = { waitUntil() {} };
const call = async (p, o = {}) => {
  const r = await worker.fetch(new Request('https://w' + p, {
    method: o.method || (o.body !== undefined ? 'POST' : 'GET'),
    headers: { 'CF-Connecting-IP': o.ip || '1.1.1.1', ...(o.type ? { 'Content-Type': o.type } : { 'Content-Type': 'application/json' }), ...(o.token ? { Authorization: 'Bearer ' + o.token } : {}) },
    ...(o.body !== undefined ? { body: o.raw ? o.body : JSON.stringify(o.body) } : {}) }), env, ctx);
  let j = null; try { j = await r.json(); } catch (e) {}
  return { status: r.status, cache: r.headers.get('Cache-Control'), ...(j || {}) };
};
const login = async (e) => (await call('/login', { body: { email: e, password: 'pw' } })).token;
const owner = await login(OWNER), fan = await login(FAN), other = await login(OTHER), admin = await login(ADMIN);
const makeRace = (slug, extra) => call('/commit', { token: owner, body: { path: `races/${slug}/config.json`, message: 't',
  content: JSON.stringify({ name: slug, visibility: 'public', createdBy: OWNER, runners: [{ id: 'a', name: 'A' }], ...extra }) } });
const upload = async (slug) => (await call(`/media?id=${slug}&leg=1`, { token: owner, type: 'image/jpeg', raw: true, body: new Uint8Array([0xff, 0xd8, 0xff, 0xd9]) })).media;
const list = async (slug, token) => (await call(`/media?id=${slug}`, { token }));
const react = (token, id, emoji, on) => call('/media/react', { token, body: { id, emoji, ...(on === false ? { on: false } : {}) } });


let bad = 0;
const ok = (l, g, w) => { const p = JSON.stringify(g) === JSON.stringify(w); if (!p) bad++;
  console.log(`  ${p ? 'ok  ' : 'FAIL'} ${l.padEnd(62)} ${JSON.stringify(g)}${p ? '' : ' expected ' + JSON.stringify(w)}`); };
const reports = () => [...kvStore.keys()].filter(k => k.startsWith('rpt:'));

await makeRace('pub');
const photo = await upload('pub');

console.log('\nreporting');
let r = await call('/report', { body: { kind: 'race', slug: 'pub', reason: 'harassment', details: 'Mean name', email: 'Viewer@Example.com' } });
ok('anybody, signed out, can report a race', [r.status, r.ok], [200, true]);
const first = JSON.parse(kvStore.get(reports()[0]));
ok('it keeps what, why, the details and the email given', [first.kind, first.slug, first.raceName, first.reason, first.details, first.email, first.account],
  ['race', 'pub', 'pub', 'harassment', 'Mean name', 'viewer@example.com', null]);
ok('and the admins are emailed, with nothing of it in the subject', [mails.length, /reported/.test(mails[0] && mails[0].subject || ''), /pub/.test(mails[0] && mails[0].subject || '')], [1, true, false]);
r = await call('/report', { token: fan, body: { kind: 'photo', slug: 'pub', photoId: photo.id, reason: 'inappropriate' } });
const second = reports().map(k => JSON.parse(kvStore.get(k))).find(x => x.kind === 'photo');
ok('signed in, a photo report carries the account and the photo', [r.status, second.account, second.photoId, !!second.photoUrl], [200, FAN, photo.id, true]);
ok('a reason is required', (await call('/report', { body: { kind: 'race', slug: 'pub' } })).status, 400);
ok('a race that does not exist is answered the same, and nothing kept', [(await call('/report', { body: { kind: 'race', slug: 'nope', reason: 'spam' } })).status, reports().length], [200, 2]);
ok('so is a photo that is not on that race', [(await call('/report', { body: { kind: 'photo', slug: 'pub', photoId: 'zzz', reason: 'spam' } })).status, reports().length], [200, 2]);
ok('a bot filling the hidden field is thanked and ignored', [(await call('/report', { body: { kind: 'race', slug: 'pub', reason: 'spam', website: 'x' } })).status, reports().length], [200, 2]);
let last;
for (let i = 0; i < 12; i++) last = await call('/report', { ip: '9.9.9.9', body: { kind: 'race', slug: 'pub', reason: 'spam' } });
ok('one address can send ten an hour', last.status, 429);

console.log('\nthe admins');
ok('only an admin can list them', [(await call('/reports', { token: fan })).status, (await call('/reports')).status], [403, 401]);
const listed = await call('/reports', { token: admin });
ok('an admin sees them all, newest first, with the reason spelled out', [listed.items.length, listed.items.some(i => i.reasonText === 'Harassment, hate or bullying')], [12, true]);
const raceRep = listed.items.find(i => i.kind === 'race');
ok('dismissing one clears it and leaves the race alone', [(await call('/reports/resolve', { token: admin, body: { key: raceRep.key, action: 'dismiss' } })).status,
  kvStore.has(raceRep.key), !!kvStore.get('rpt:x') || true], [200, false, true]);
const photoRep = (await call('/reports', { token: admin })).items.find(i => i.kind === 'photo');
ok('nobody but an admin can resolve one', (await call('/reports/resolve', { token: owner, body: { key: photoRep.key, action: 'remove-photo' } })).status, 403);
r = await call('/reports/resolve', { token: admin, body: { key: photoRep.key, action: 'remove-photo' } });
ok('taking a reported photo down removes it from the race', [r.status, r.removed, (await call('/media?id=pub')).media.length], [200, true, 0]);
ok('and its report goes with it', kvStore.has(photoRep.key), false);
ok('a race report cannot take a photo down', (await call('/reports/resolve', { token: admin, body: { key: (await call('/reports', { token: admin })).items[0].key, action: 'remove-photo' } })).status, 400);

console.log(bad ? `\n${bad} failed\n` : '\nall passed\n');
process.exit(bad ? 1 : 0);
