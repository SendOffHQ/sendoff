// Cloudflare Worker: race-dashboard auth proxy.
//
// Endpoints (all under whatever base path you mount the worker at):
//
//   Auth & users
//     POST /login            { email, password }                      → { token, email, role, expiresAt }
//     POST /accept-invite    { token, password }                      → { token, email, expiresAt, slug, role }
//     POST /change-password  { currentPassword, newPassword }          → { ok: true, token, expiresAt }  (session required;
//                                                                        ends every earlier session, hence the new token)
//     POST /reset-link       { email }                                 → { url, token } (admin only)
//     GET  /reset-info?token=...                                        → { email }
//     POST /reset-password   { token, newPassword }                     → { token, email, role, expiresAt }
//     POST /account-invite   { email }                                 → { url, token } (admin only)
//     GET  /account-invite-info?token=...                               → { email }
//     POST /accept-account-invite { token, password }                   → { token, email, role, expiresAt }
//     GET  /accounts                                                    → { accounts, pendingInvites } (admin only)
//     POST /account/delete   { email }                                  → { ok: true } (admin only, KV accounts)
//     GET  /account/delete-me                                           → { racesMade, racesOn, paidSubscription } (your own)
//     POST /account/delete-me { password, races: [slugs] }              → { ok, racesDeleted } (your own; races from the preview)
//     GET  /billing                                                     → { enabled, canSubscribe, canManage, plan, subscription }
//     POST /billing/checkout { interval: "month"|"year" }               → { url } (Stripe Checkout; off unless BILLING is set)
//     POST /billing/portal                                              → { url } (Stripe customer portal)
//     POST /stripe/webhook   (Stripe, signed)                           → "ok" (only with STRIPE_WEBHOOK_SECRET)
//     GET  /account-races?email=...                                     → { races } (admin only)
//
//   Race file IO (session required; reads honour share-token query)
//     POST /commit           { path, content, sha?, message }         → GitHub PUT response (writer ACL enforced)
//     GET  /get?path=...     [?t=<share-token>]                       → GitHub Contents response (reader ACL enforced)
//
//   Access management (session required; creator/editor only)
//     POST /invite           { slug, email, role }                    → { url, token, expiresAt }
//         role is crew | racer | pacer | viewer. The first three can write;
//         viewer is read-only. "editor" is still accepted and means crew.
//     POST /share-link       { slug, role: 'view'|'edit',
//                              expiresAt? }                            → { url, token, expiresAt? }
//     POST /access/add       { slug, email, role }                    → { people, editors, viewers }
//     POST /access/remove    { slug, email }                          → { people, editors, viewers }
//     POST /share/revoke     { token }                                 → { ok: true }
//     POST /ai-crew          { slug, runnerId | "*", label? }         → { token, url, expiresAt } (Pro; "*" crews every racer)
//     GET  /ai-crew?slug=...                                           → { aiCrew: [...] }
//     POST /ai-crew/revoke   { token }                                 → { ok: true }
//     POST /mcp/<token>      MCP (JSON-RPC) for an AI invited as crew   → see src/ai-crew.js
//     GET  /access?slug=...                                            → { people, editors, viewers, shareLinks, teamCanInvite }
//     POST /access/team-invite { slug, allowed }                       → { teamCanInvite }
//     GET  /profile[?email=&slug=]                                     → { profile, own }
//     POST /profile          { firstName, lastName, displayName, targets, phaseTargets, notes } → { profile }
//         Your own by default. A teammate's only via a race you can write
//         and they are on. Writing is always your own.
//         Creator only. Off by default: without it, only the creator can
//         invite, add, remove, or hand out share links.
//
//   Race listing for logged-in users
//     GET  /my-races                                                   → { races: [...] }
//     GET  /next-race-id                                               → { id: "000042" }
//     POST /race/delete      { slug, reason? }                         → { ok, deleted, mailed? } (creator, or site admin with a reason)
//     POST /race/visibility  { slug, visibility }                      → { slug, visibility, changed } (creator or admin)
//
//   Misc
//     GET  /health                                                     → { ok: true }
//
// Env vars (`wrangler secret put` for sensitive values):
//   GITHUB_TOKEN     PAT with Contents: Read and write on the hub repo
//   GITHUB_OWNER     e.g. "jpdupree"
//   GITHUB_REPO      e.g. "race-dashboard"
//   GITHUB_BRANCH    e.g. "main"
//   JWT_SECRET       random string, used to sign session tokens (HS256)
//   USERS            JSON array: [{ email|username, hash, salt, iterations, role? }]
//                    Generate hash/salt with admin/hash.html (PBKDF2-SHA256).
//   ALLOWED_ORIGINS  optional, comma-separated list. Defaults to "*".
//   PUBLIC_BASE_URL  optional, used for building invite/share URLs (e.g. https://jpdupree.github.io/race-dashboard).
//                    Defaults to deriving from the first allowed origin.
//
// KV bindings (set in wrangler.toml: optional):
//   AUTH_KV          stores invite tokens, share tokens, and dynamically created users.
//                    Without it, /login still works with USERS env var and ACL still works,
//                    but invite & share-link endpoints return 503.
//
// Session JWTs are HS256, 7 days, and end early when the account's password is
// changed or reset (see currentSessionEpoch). Share-token sessions are scoped
// to a single race and role.

const SESSION_HOURS = 168; // 7 days
const PBKDF2_DEFAULT_ITERATIONS = 100000;
const INVITE_TTL_DAYS = 14;
const SHARE_TTL_DAYS_DEFAULT = 30;
const RESET_TTL_DAYS = 2;

// The Durable Object class, re-exported because Cloudflare looks for it on the
// worker's entry module. Inert unless wrangler.toml declares the binding, which
// it does not by default: see the commented block there.
export { RaceHub } from './race-hub.js';
import { RaceHub as _RaceHub } from './race-hub.js';
import * as aiCrew from './ai-crew.js';
import * as billing from './billing.js';
import { nameProblems } from './moderation.js';

// ---------- live push ----------
// Off unless the RACE_HUB binding exists. A worker without it runs exactly the
// code it ran before, and every call below is a no-op.
function liveEnabled(env) {
  return !!(env && env.RACE_HUB);
}

// The object for one race, addressed by slug so every socket for that race
// meets in the same place wherever it connects from.
function raceHub(env, slug) {
  return env.RACE_HUB.get(env.RACE_HUB.idFromName(slug));
}

// A watcher asking to be told about a race.
//
// Public races only, for now. A private race's watchers are the people on its
// access list, and checking that on a socket upgrade is a separate piece of
// work; until it is done, an unlisted race keeps polling, which already works.
async function handleLive(req, env) {
  if (!liveEnabled(env)) return new Response('Live push is not enabled', { status: 501 });
  const slug = new URL(req.url).searchParams.get('race') || '';
  if (!slug || slug.includes('/')) return new Response('Missing race', { status: 400 });

  const cfg = await loadRaceConfigNow(env, slug);
  if (!cfg) return new Response('Race not found', { status: 404 });
  if (cfg.visibility !== 'public') {
    return new Response('Live push is public races only for now', { status: 403 });
  }
  return raceHub(env, slug).fetch(req);
}

// Told after a write has landed, from the same place the Discord announcement
// goes: after the response, where it cannot cost a crew member anything.
async function publishChange(env, path) {
  if (!liveEnabled(env)) return;
  try {
    const slug = racePathSlug(path);
    // config.json as well as data.json, and this used to be data.json alone.
    //
    // A split woke every open page at once and a settings change woke nothing,
    // which made an edit take up to two minutes to appear: the pages re-read
    // the config at most once a minute, and that check only runs when a poll
    // happens to fire, which for a race that has not started yet is every
    // thirty seconds. Somebody setting drop bags the week of a race and
    // telling their crew to look had no way to know it had worked.
    //
    // Cheap to add, because the reason the config is cached at all is that it
    // changes when somebody edits the race rather than when somebody presses a
    // button. Rare writes are exactly the ones worth pushing.
    const file = path.endsWith('/data.json') ? 'data.json'
               : path.endsWith('/config.json') ? 'config.json'
               : null;
    if (!slug || !file) return;
    await publishToRace(env, slug, file);
  } catch (e) {
    // A watcher who misses a nudge falls back to the poll that is still
    // running underneath. Never worth failing a write over.
  }
}

// The nudge itself, for anything a race's open pages should go and re-read:
// data.json, config.json, or 'media' when a photo is added or taken away.
//
// Photos were on a timer of their own, every open race page asking for the
// list once a minute whether anything had changed or not. Told instead, a page
// asks once per photo, which for any crew that is not uploading a photo a
// minute is fewer requests as well as a faster photo. The pages keep a slow
// timer underneath, for a socket that has quietly died.
//
// Which file, and nothing about what in it changed. The page already knows
// how to read a race; this tells it that reading again is worth doing, and
// which read is the one that matters. A client that predates the field
// re-reads its splits instead, which is what it did before.
async function publishToRace(env, slug, file) {
  if (!liveEnabled(env) || !slug) return;
  try {
    const cfg = await loadRaceConfigNow(env, slug);
    if (!cfg || cfg.visibility !== 'public') return;
    await raceHub(env, slug).fetch('https://race-hub/publish', {
      method: 'POST',
      body: JSON.stringify({ type: 'changed', slug, file, at: new Date().toISOString() })
    });
  } catch (e) { /* the timer underneath covers a missed nudge */ }
}

// ---------- CORS ----------
function corsHeaders(env, req) {
  const allowed = (env.ALLOWED_ORIGINS || '*').split(',').map(s => s.trim()).filter(Boolean);
  const origin = req.headers.get('Origin') || '';
  let allowOrigin = '*';
  if (allowed[0] !== '*') {
    allowOrigin = allowed.includes(origin) ? origin : allowed[0];
  }
  return {
    'Access-Control-Allow-Origin': allowOrigin,
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    // If-None-Match is here for callers that do their own revalidation, which
    // in a browser is a preflighted request without it. A browser revalidating
    // out of its own HTTP cache does not need it: that header is added by the
    // browser, not the page, and is not subject to this list.
    'Access-Control-Allow-Headers': 'Content-Type, Authorization, If-None-Match',
    // ETag is not a CORS-safelisted response header, so without this a page on
    // another origin reads null off a response that plainly has one. Nothing
    // in the app depends on reading it, but measuring whether the published
    // copy is working does.
    'Access-Control-Expose-Headers': 'ETag',
    'Access-Control-Max-Age': '86400',
    'Vary': 'Origin'
  };
}

function json(data, init, env, req) {
  return new Response(JSON.stringify(data), {
    ...(init || {}),
    headers: {
      ...((init && init.headers) || {}),
      'Content-Type': 'application/json',
      ...corsHeaders(env, req)
    }
  });
}

// ---------- base64 helpers ----------
function bytesToBase64(bytes) {
  let s = '';
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s);
}
function base64ToBytes(s) {
  const bin = atob(s);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return bytes;
}
function bytesToBase64Url(bytes) {
  return bytesToBase64(bytes).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
function base64UrlToBytes(s) {
  s = s.replace(/-/g, '+').replace(/_/g, '/');
  while (s.length % 4) s += '=';
  return base64ToBytes(s);
}

// UTF-8 string → base64 (for GitHub PUT content)
function utf8ToBase64(s) {
  const enc = new TextEncoder();
  return bytesToBase64(enc.encode(s));
}
function base64ToUtf8(b64) {
  const bytes = base64ToBytes(b64.replace(/\s/g, ''));
  return new TextDecoder('utf-8').decode(bytes);
}

function randomToken(bytes) {
  const buf = new Uint8Array(bytes || 24);
  crypto.getRandomValues(buf);
  return bytesToBase64Url(buf);
}

function normalizeEmail(s) {
  return String(s || '').trim().toLowerCase();
}

// ---------- PBKDF2 password verification + hashing ----------
async function deriveBits(password, saltBytes, iterations) {
  const enc = new TextEncoder();
  const keyMaterial = await crypto.subtle.importKey(
    'raw', enc.encode(password), 'PBKDF2', false, ['deriveBits']
  );
  return crypto.subtle.deriveBits(
    { name: 'PBKDF2', salt: saltBytes, iterations: iterations || PBKDF2_DEFAULT_ITERATIONS, hash: 'SHA-256' },
    keyMaterial, 256
  );
}

async function verifyPassword(password, hashB64, saltB64, iterations) {
  const salt = base64ToBytes(saltB64);
  const expected = base64ToBytes(hashB64);
  const bits = await deriveBits(password, salt, iterations);
  const actual = new Uint8Array(bits);
  if (actual.length !== expected.length) return false;
  let diff = 0;
  for (let i = 0; i < actual.length; i++) diff |= actual[i] ^ expected[i];
  return diff === 0;
}

async function hashPassword(password) {
  const saltBytes = new Uint8Array(16);
  crypto.getRandomValues(saltBytes);
  const iterations = PBKDF2_DEFAULT_ITERATIONS;
  const bits = await deriveBits(password, saltBytes, iterations);
  return {
    hash: bytesToBase64(new Uint8Array(bits)),
    salt: bytesToBase64(saltBytes),
    iterations
  };
}

// ---------- HS256 JWT ----------
async function hmacKey(secret) {
  const enc = new TextEncoder();
  return crypto.subtle.importKey(
    'raw', enc.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' }, false, ['sign', 'verify']
  );
}

async function signJwt(payload, secret) {
  const header = { alg: 'HS256', typ: 'JWT' };
  const enc = new TextEncoder();
  const headerB64 = bytesToBase64Url(enc.encode(JSON.stringify(header)));
  const payloadB64 = bytesToBase64Url(enc.encode(JSON.stringify(payload)));
  const data = headerB64 + '.' + payloadB64;
  const key = await hmacKey(secret);
  const sig = await crypto.subtle.sign('HMAC', key, enc.encode(data));
  return data + '.' + bytesToBase64Url(new Uint8Array(sig));
}

async function verifyJwt(token, secret) {
  if (!token) return null;
  const parts = token.split('.');
  if (parts.length !== 3) return null;
  const enc = new TextEncoder();
  const data = parts[0] + '.' + parts[1];
  try {
    const key = await hmacKey(secret);
    const sig = base64UrlToBytes(parts[2]);
    const ok = await crypto.subtle.verify('HMAC', key, sig, enc.encode(data));
    if (!ok) return null;
    const payload = JSON.parse(new TextDecoder().decode(base64UrlToBytes(parts[1])));
    if (payload.exp && payload.exp < Date.now()) return null;
    return payload;
  } catch (e) { return null; }
}

async function requireAuth(req, env) {
  const h = req.headers.get('authorization') || '';
  const token = h.replace(/^Bearer\s+/i, '');
  const session = await verifyJwt(token, env.JWT_SECRET);
  // A token signed before the account's password was last changed or reset is
  // no longer a session. One with no epoch at all was issued before epochs
  // existed and is left to run out its seven days.
  if (session && session.email && typeof session.ep === 'number') {
    const current = await currentSessionEpoch(env, session.email);
    if (current !== null && session.ep < current) return null;
  }
  return session;
}

// ---------- ending sessions ----------
// A session is a signed token and nothing is stored for it, so until this it
// could not be taken back: a password changed because somebody else had it
// left that somebody signed in for up to seven days. Each account now has a
// session epoch, a number on its user record, carried in every token as `ep`
// and raised whenever the password is changed or reset. A token with an older
// number is refused.
//
// Every request with a session goes through requireAuth, and KV reads are
// counted against a daily allowance, so the number is remembered per isolate
// for five minutes rather than read each time: a crew page polls every few
// seconds for a day and a half, and a read a minute for each of them is a
// large share of that allowance. Those five minutes, plus the time KV takes
// to carry a write to another location, are how long an old token can
// outlive a password change.
const SESSION_EPOCH_CACHE_MS = 5 * 60 * 1000;
const sessionEpochs = new Map();   // email -> { epoch, at }

function rememberSessionEpoch(email, epoch) {
  // Bounded, so a flood of made-up addresses cannot grow it without limit.
  if (sessionEpochs.size > 5000) sessionEpochs.clear();
  sessionEpochs.set(normalizeEmail(email), { epoch, at: Date.now() });
}

// The account's epoch as it stands, or null when it cannot be read. Null is
// answered as "allow": the token is still signed and unexpired, and refusing
// every session because KV is briefly out of reach would sign the whole crew
// out in the middle of a race.
async function currentSessionEpoch(env, email) {
  email = normalizeEmail(email);
  const hit = sessionEpochs.get(email);
  if (hit && Date.now() - hit.at < SESSION_EPOCH_CACHE_MS) return hit.epoch;
  if (!env.AUTH_KV) return 0;
  let epoch = 0;
  try {
    const raw = await env.AUTH_KV.get('user:' + email);
    if (raw) { try { epoch = +JSON.parse(raw).sessionEpoch || 0; } catch (e) { epoch = 0; } }
    // A deleted account (wipeAccount leaves this for eight days, longer than
    // any token lives): every session it had is over at once.
    else if (await env.AUTH_KV.get('gone:' + email) !== null) epoch = Number.MAX_SAFE_INTEGER;
  } catch (e) {
    return hit ? hit.epoch : null;
  }
  rememberSessionEpoch(email, epoch);
  return epoch;
}

// ---------- user lookup ----------
// Users come from two places:
//   - USERS env var (admin-managed, baked in at deploy)
//   - AUTH_KV at key user:<email> (dynamically created via invite acceptance)
// Users come from two places. AUTH_KV (user:<email>) is checked FIRST so a
// changed password: written to KV: overrides the baked-in USERS env var.
// USERS is the bootstrap set; KV is the live store.
async function lookupUser(env, email) {
  email = normalizeEmail(email);
  if (!email) return null;
  if (env.AUTH_KV) {
    const raw = await env.AUTH_KV.get('user:' + email);
    if (raw) {
      try {
        const u = JSON.parse(raw);
        return { email, hash: u.hash, salt: u.salt, iterations: u.iterations,
                 role: u.role || 'crew', plan: u.plan || DEFAULT_PLAN,
                 paidPlan: u.paidPlan || null,
                 earlyAccess: u.earlyAccess !== false,
                 sessionEpoch: +u.sessionEpoch || 0, source: 'kv' };
      } catch (e) {}
    }
  }
  let envUsers = [];
  try { envUsers = JSON.parse(env.USERS || '[]'); } catch (e) { envUsers = []; }
  const envUser = envUsers.find(u => normalizeEmail(u.email || u.username) === email);
  if (envUser) {
    return {
      email,
      hash: envUser.hash,
      salt: envUser.salt,
      iterations: envUser.iterations,
      role: envUser.role || 'crew',
      source: 'env'
    };
  }
  return null;
}

// Merge into whatever is already stored rather than replacing it. Every writer
// below used to reconstruct the record from the handful of fields it happened
// to care about, so changing a password silently dropped createdAt, and would
// have dropped a plan the moment one existed.
async function putUserRecord(env, email, changes) {
  email = normalizeEmail(email);
  let existing = {};
  const raw = await env.AUTH_KV.get('user:' + email);
  if (raw) { try { existing = JSON.parse(raw) || {}; } catch (e) { existing = {}; } }
  const next = Object.assign({}, existing, changes, { email });
  if (!next.role) next.role = 'crew';
  if (!next.plan) next.plan = DEFAULT_PLAN;
  // Everyone signing up while these are free keeps them. See ROADMAP.md.
  if (next.earlyAccess === undefined) next.earlyAccess = true;
  await env.AUTH_KV.put('user:' + email, JSON.stringify(next));
  return next;
}

async function createUserInKv(env, email, password, role) {
  if (!env.AUTH_KV) throw new Error('AUTH_KV is not configured');
  email = normalizeEmail(email);
  const existing = await lookupUser(env, email);
  if (existing) throw new Error('User already exists');
  const { hash, salt, iterations } = await hashPassword(password);
  // The same address signing up again within the week: the new account
  // starts past every token the deleted one had.
  const gone = await env.AUTH_KV.get('gone:' + email);
  await putUserRecord(env, email, {
    hash, salt, iterations, role: role || 'crew', createdAt: new Date().toISOString(),
    ...(gone !== null ? { sessionEpoch: (+gone || 0) + 1 } : {})
  });
  if (gone !== null) { await env.AUTH_KV.delete('gone:' + email); rememberSessionEpoch(email, (+gone || 0) + 1); }
}

// ---------- the database, written to but not yet read ----------
// Every write that lands in git also lands here. Reads still come from git, so
// nothing below can change what anybody sees: a bug here is invisible until
// the reads move over, which is the whole point of doing it in this order.
//
// It never fails a request. If the mirror throws, the git write has already
// succeeded and the caller is told it worked, because it did. What the mirror
// costs when it is wrong is a row that disagrees, and there is an admin page
// that compares the two.
// `content` is stored exactly as it was written, not re-serialized, so the
// bytes and the sha beside them describe the same thing.
async function mirrorToD1(env, path, content, actor, sha) {
  if (!env.DB) return { skipped: 'no DB binding' };
  const slug = racePathSlug(path);
  if (!slug) return { skipped: 'not a race path' };
  try {
    if (path.endsWith('/config.json')) {
      const cfg = JSON.parse(content);
      const acl = (await readAcl(env, slug)) || aclFromConfig(cfg);
      const stmts = [
        env.DB.prepare(
          `INSERT INTO races (slug, name, location, start_time, visibility, created_by,
                              config, config_sha, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, datetime('now'))
           ON CONFLICT(slug) DO UPDATE SET
             name=excluded.name, location=excluded.location, start_time=excluded.start_time,
             visibility=excluded.visibility, created_by=excluded.created_by,
             config=excluded.config, config_sha=excluded.config_sha,
             updated_at=excluded.updated_at`
        ).bind(slug, cfg.name || '', cfg.location || null, cfg.startTime || null,
               cfg.visibility || 'public', acl.createdBy || '', content, sha || null),
        env.DB.prepare('DELETE FROM race_people WHERE slug = ?').bind(slug)
      ];
      for (const person of (acl.people || [])) {
        stmts.push(env.DB.prepare(
          'INSERT INTO race_people (slug, email, role) VALUES (?, ?, ?)'
        ).bind(slug, person.email, person.role));
      }
      await env.DB.batch(stmts);
      return { wrote: 'race', people: (acl.people || []).length };
    }

    if (path.endsWith('/data.json')) {
      const data = JSON.parse(content);
      // The race row has to exist first, because legs reference it. A data
      // write can arrive before its config on a brand new race, which is why
      // this inserts rather than assuming.
      const stmts = [env.DB.prepare(
        `INSERT INTO races (slug, name, created_by, config, data, data_sha, updated_at)
         VALUES (?, '', '', '{}', ?, ?, datetime('now'))
         ON CONFLICT(slug) DO UPDATE SET
           data=excluded.data, data_sha=excluded.data_sha, updated_at=excluded.updated_at`
      ).bind(slug, content, sha || null)];

      // Only the legs that actually moved. This used to write one statement
      // per leg on the roster, on every press, which put a hard ceiling on
      // roster size: D1's free plan allows fifty queries per invocation, so
      // three runners on a sixteen-leg course was the edge and four was over.
      // A press changes one leg, so comparing against what is already stored
      // turns that into a constant.
      //
      // The previous document is the right thing to compare against because it
      // is what the legs table was written from, and both go in the same
      // atomic batch, so they cannot have drifted apart. If it will not parse,
      // prev stays empty and every leg is written, which is what this did
      // before: slower, and never wrong.
      let prev = {};
      try {
        const before = (await env.DB.prepare('SELECT data FROM races WHERE slug = ?')
          .bind(slug).all()).results[0];
        for (const runner of (JSON.parse((before && before.data) || '{}').runners || [])) {
          for (const leg of ((runner && runner.legs) || [])) {
            if (runner.id && leg && leg.index != null) {
              prev[`${runner.id}\u0000${leg.index}`] = JSON.stringify(leg);
            }
          }
        }
      } catch (e) { prev = {}; }

      let n = 0;
      for (const runner of (data.runners || [])) {
        if (!runner || !runner.id) continue;
        for (const leg of (runner.legs || [])) {
          if (!leg || leg.index == null) continue;
          // Unchanged since the last write, so there is nothing to say about
          // it. The row it would have written is the row already there.
          if (prev[`${runner.id}\u0000${leg.index}`] === JSON.stringify(leg)) continue;
          n++;
          stmts.push(env.DB.prepare(
            `INSERT INTO legs (slug, runner_id, idx, start_time, end_time, calories,
                               fluid_oz, sodium_mg, intake_estimated, notes, issues, raw,
                               actor, updated_at)
             VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?, datetime('now'))
             ON CONFLICT(slug, runner_id, idx) DO UPDATE SET
               start_time=excluded.start_time, end_time=excluded.end_time,
               calories=excluded.calories, fluid_oz=excluded.fluid_oz,
               sodium_mg=excluded.sodium_mg, intake_estimated=excluded.intake_estimated,
               notes=excluded.notes, issues=excluded.issues, raw=excluded.raw,
               actor=excluded.actor, updated_at=excluded.updated_at`
          ).bind(slug, runner.id, leg.index,
                 leg.startTime || null, leg.endTime || null,
                 leg.calories == null ? null : leg.calories,
                 leg.fluidOz == null ? null : leg.fluidOz,
                 leg.sodiumMg == null ? null : leg.sodiumMg,
                 leg.intakeEstimated ? 1 : 0,
                 leg.notes || null,
                 leg.issues ? JSON.stringify(leg.issues) : null,
                 JSON.stringify(leg), actor || null));
        }
      }
      // A leg the app has dropped must go here too, or a deleted split lives on.
      const keep = [];
      for (const runner of (data.runners || [])) {
        for (const leg of (runner.legs || [])) {
          if (runner.id && leg && leg.index != null) keep.push(`${runner.id}\u0000${leg.index}`);
        }
      }
      stmts.push(env.DB.prepare(
        `DELETE FROM legs WHERE slug = ? AND (runner_id || char(0) || idx) NOT IN
         (SELECT value FROM json_each(?))`).bind(slug, JSON.stringify(keep)));
      await env.DB.batch(stmts);
      return { wrote: 'legs', legs: n };
    }
    return { skipped: 'not mirrored' };
  } catch (e) {
    // git has the write and the mirror does not. That was harmless while git
    // was the read path. Once reads come from here it is the worst failure in
    // the system: the crew are told the split landed, and the dashboard goes
    // on showing the old one for as long as nothing else is written.
    //
    // So a mirror that could not keep up stands down. Dropping the sha makes
    // the row unservable, reads fall through to git, and git is right. It
    // heals on the next successful write. If this fails too then D1 is not
    // answering at all, and a read gets nothing from it either, which lands in
    // the same place by a different road.
    const reason = e && e.message ? e.message : String(e);
    try { await standDown(env, path); } catch (e2) { /* see above */ }
    return { error: reason, stoodDown: true };
  }
}

// Makes a race's mirrored document unservable without deleting anything. The
// typed rows and the document stay for the admin check to compare against;
// only the sha goes, and the sha is what a read requires.
async function standDown(env, path) {
  const slug = racePathSlug(path);
  if (!slug || !env.DB) return;
  const col = path.endsWith('/config.json') ? 'config_sha'
            : path.endsWith('/data.json')   ? 'data_sha' : null;
  if (!col) return;
  await env.DB.prepare(`UPDATE races SET ${col} = NULL WHERE slug = ?`).bind(slug).run();
}

// ---------- plans and entitlements ----------
// One table, mirrored in lib/race-core.js for the UI. This one is the gate;
// the copy in the client only decides which buttons to draw. Getting the
// client's wrong shows somebody a button that fails. Getting this one wrong is
// a hole.
//
// Nothing is charged for yet. Every account is created on `pro` with
// `earlyAccess` set, deliberately, so the machinery can be exercised long
// before there is a checkout. An account is moved to `free` by an admin, which
// is how you test what a free account sees.
const PLANS = {
  free: {
    label: 'Free',
    maxRunnersPerRace: 1,
    maxCrewPerRace: 2,
    privateRaces: false,
    shareLinks: false,
    // An AI invited as crew. Pro because every call it makes is a worker
    // request against the same daily allowance a race's spectators draw on,
    // and an assistant asked "how am I doing" every few minutes for thirty
    // hours is a lot of them.
    aiCrew: false,
    // True on both, on purpose. The pricing plan puts offline logging in Pro
    // and nothing gates it yet, so today every account has it. It is named
    // here so the crew screens can say which it is from the entitlement rather
    // than from somebody's memory of what the plan says this month.
    //
    // Flipping this to false is the act of gating it, and see GRANDFATHERED
    // below: it goes into that list in the same commit or the promise breaks
    // quietly for everybody who signed up while it was free.
    offlineLogging: true
  },
  pro: {
    label: 'Pro',
    maxRunnersPerRace: null,     // null means no cap
    maxCrewPerRace: null,
    privateRaces: true,
    shareLinks: true,
    aiCrew: true,
    offlineLogging: true
  }
};
const DEFAULT_PLAN = 'pro';

// The promise in ROADMAP.md: four things ship free today that the pricing plan
// puts in Pro, and anyone using them before that changes keeps them. This is
// that promise, as one line of code. It grants capabilities and never lifts the
// scale caps, because the caps were never given away.
//
// Two of the four, not four. The promise also covers offline logging and
// role-based permissions, and neither is here because neither is gated by plan
// yet, so there is nothing to restore. Gating either one means adding it to
// this list in the same change. Leaving it for afterwards breaks the promise
// for every account that signed up while it was free, and does it quietly.
const GRANDFATHERED = ['privateRaces', 'shareLinks'];

function entitlementsFor(user) {
  // A plan paid for through Stripe (billing.js) wins over the one an admin
  // set, and stops counting the moment the subscription does: the admin's
  // plan is what is left underneath, untouched by either.
  const paid = !!(user && user.paidPlan && PLANS[user.paidPlan]);
  const plan = paid ? user.paidPlan : (user && PLANS[user.plan]) ? user.plan : DEFAULT_PLAN;
  const out = Object.assign({ plan }, PLANS[plan], paid ? { paid: true } : {});
  if (user && user.earlyAccess) {
    for (const k of GRANDFATHERED) out[k] = true;
    out.earlyAccess = true;
  }
  return out;
}

// Entitlements of whoever owns the race, not whoever is writing to it. A crew
// member on Pro must not be able to raise a free account's race past its caps
// by editing it.
async function raceOwnerEntitlements(env, raceCfg) {
  const owner = raceCfg && raceCfg.createdBy;
  if (!owner) return entitlementsFor(null);
  const user = await lookupUser(env, owner);
  return entitlementsFor(user);
}

// A cap is checked against what is being asked for, never against what is
// already stored. A race that is over its cap because the plan changed under it
// keeps working; it just cannot grow. Bricking somebody's race on the morning
// of it, over billing, would be indefensible.
function overCap(cap, wanted, existing) {
  if (cap == null) return false;
  if (wanted <= cap) return false;
  return wanted > Math.max(cap, existing);
}

// ---------- profiles ----------
// What a person brings to any race: what they aim to take in per hour, and the
// notes a crew would otherwise be told out loud at the trailhead and forget by
// mile 30. Kept per account rather than per race, because a runner's stomach
// does not reset between events.
//
// Stored under its own KV key rather than on the user record, which holds the
// password hash. A teammate is allowed to read your fuel defaults; nothing
// should put them one field away from your credentials.
const PROFILE_NOTES_MAX = 2000;

function emptyProfile(email) {
  return { email, firstName: '', lastName: '', displayName: '',
           targets: {}, phaseTargets: [], notes: '', updatedAt: null };
}

// What to call somebody, given what they have filled in.
//
// displayName is what they chose their crew should see and wins outright: a
// person who typed "Dupree" there means Dupree, not Jason Dupree. First and
// last stand in when it is blank, which is what stops a roster falling back to
// an email address for anybody who filled in their name but not a nickname.
//
// Returns '' when there is nothing, rather than a guess off the address. The
// callers all already treat blank as "no name" and show the address; inventing
// "jdupree" from an address and presenting it as a person's name is worse than
// showing the address, which is at least visibly an address.
function profileName(p) {
  if (!p) return '';
  const chosen = (p.displayName || '').trim();
  if (chosen) return chosen;
  return [p.firstName, p.lastName].map(v => (v || '').trim()).filter(Boolean).join(' ');
}

async function loadProfile(env, email) {
  email = normalizeEmail(email);
  if (!email || !env.AUTH_KV) return emptyProfile(email);
  const raw = await env.AUTH_KV.get('profile:' + email);
  if (!raw) return emptyProfile(email);
  try {
    const p = JSON.parse(raw);
    return {
      email,
      firstName: typeof p.firstName === 'string' ? p.firstName : '',
      lastName: typeof p.lastName === 'string' ? p.lastName : '',
      displayName: typeof p.displayName === 'string' ? p.displayName : '',
      targets: (p.targets && typeof p.targets === 'object' && !Array.isArray(p.targets)) ? p.targets : {},
      phaseTargets: Array.isArray(p.phaseTargets) ? p.phaseTargets : [],
      notes: typeof p.notes === 'string' ? p.notes : '',
      updatedAt: p.updatedAt || null
    };
  } catch (e) { return emptyProfile(email); }
}

// Per-hour numbers only, and only sane ones. A profile is written by its owner
// and read by their crew, so a bad number here would show up as a target
// nobody set, and a huge object would be a way to fill the namespace.
function cleanTargets(input) {
  const out = {};
  if (!input || typeof input !== 'object' || Array.isArray(input)) return out;
  for (const key of Object.keys(input).slice(0, 24)) {
    if (!/^[A-Za-z0-9_]{1,40}PerHour$/.test(key)) continue;
    const n = Number(input[key]);
    if (!Number.isFinite(n) || n < 0 || n > 100000) continue;
    out[key] = n;
  }
  return out;
}

// Hour-banded targets: "250 cal/hr for the first six hours, 180 after". Sorted
// and de-duplicated on the way in so every reader can assume the bands are in
// order and can take the last one whose start hour has passed.
function cleanPhaseTargets(input) {
  if (!Array.isArray(input)) return [];
  const seen = new Set();
  const bands = [];
  for (const raw of input.slice(0, 12)) {
    if (!raw || typeof raw !== 'object') continue;
    const fromHour = Number(raw.fromHour);
    if (!Number.isFinite(fromHour) || fromHour < 0 || fromHour > 240) continue;
    const h = Math.round(fromHour * 4) / 4;   // quarter-hour resolution
    if (seen.has(h)) continue;
    seen.add(h);
    bands.push({ fromHour: h, label: typeof raw.label === 'string' ? raw.label.slice(0, 60) : '',
                 targets: cleanTargets(raw.targets) });
  }
  return bands.sort((a, b) => a.fromHour - b.fromHour);
}

// ---------- GitHub Contents API helpers ----------
async function githubGet(env, path) {
  const url = `https://api.github.com/repos/${env.GITHUB_OWNER}/${env.GITHUB_REPO}/contents/${ghPath(path)}?ref=${encodeURIComponent(env.GITHUB_BRANCH || 'main')}`;
  const res = await fetch(url, {
    headers: {
      Authorization: `token ${env.GITHUB_TOKEN}`,
      Accept: 'application/vnd.github.v3+json',
      'User-Agent': 'race-dashboard-proxy'
    }
  });
  return res;
}

// Reads coalesced in the edge cache.
//
// Watching a race is a poll, and every poll of a race file costs two GitHub
// calls: one to read the race config for the access check, and one for the
// file itself. Six polls a minute across two files is 1,440 calls an hour per
// open dashboard, and GitHub allows 5,000, so three or four people watching
// the same race was the whole budget. Cached, a hundred people watching one
// race cost what one person costs.
//
// The window is deliberately shorter than any poll interval, and a write
// purges the paths it touched, so the only staleness left is between readers
// during the same three seconds. The purge is per-colo, which is what the
// short window is really for: a reader somewhere else can still be up to
// CACHE_TTL_S behind.
//
// The access check is not cached. It re-runs against the cached config on
// every single request, so this changes how often GitHub is asked, never who
// is allowed to see the answer.
const CACHE_TTL_S = 3;

function readCacheKey(env, path) {
  const owner = env.GITHUB_OWNER, repo = env.GITHUB_REPO;
  const branch = env.GITHUB_BRANCH || 'main';
  return new Request(
    `https://race-read-cache.invalid/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/` +
    `${encodeURIComponent(branch)}/${encodeURIComponent(path)}`);
}

// Same contract as githubGet, plus a short shared cache. Only 200s are cached:
// a cached 404 is the exact failure that made creating a race break.
async function githubGetShared(env, path) {
  let cache = null;
  try { cache = caches.default; } catch (e) { /* no cache here, go direct */ }
  const key = cache ? readCacheKey(env, path) : null;
  if (cache) {
    const hit = await cache.match(key);
    if (hit) return hit;
  }
  const res = await githubGet(env, path);
  if (cache && res.status === 200) {
    const body = await res.clone().text();
    const cacheable = new Response(body, {
      status: 200,
      headers: { 'Content-Type': 'application/json', 'Cache-Control': `max-age=${CACHE_TTL_S}` }
    });
    try { await cache.put(key, cacheable.clone()); } catch (e) { /* best effort */ }
    return cacheable;
  }
  return res;
}

async function purgeReadCache(env, path) {
  try { await caches.default.delete(readCacheKey(env, path)); } catch (e) { /* best effort */ }
}

async function githubGetJson(env, path) {
  const res = await githubGet(env, path);
  if (res.status === 404) return { sha: null, data: null, missing: true };
  if (!res.ok) {
    const text = await res.text();
    throw new Error(`GET ${path} ${res.status}: ${text.slice(0, 200)}`);
  }
  const j = await res.json();
  // `text` is the file as it is stored. Callers that only want the object use
  // `data`; the backfill needs the bytes, because the sha beside them
  // describes those and not a re-serialization of them.
  const text = base64ToUtf8(j.content);
  return { sha: j.sha, data: JSON.parse(text), text, missing: false };
}

// Every commit this worker makes lands in a public repository, so the message
// is published. It used to carry the address of whoever made the change, which
// meant a crew logging splits wrote their address into a public commit for
// every press. Four people's addresses ended up in 191 of them before anyone
// noticed, because the addresses had been taken out of the race files and
// nobody thought to look at the messages that changed them.
//
// So no message goes out with an address in it, and the check lives here
// rather than at each call site: a caller composing "accept invite for
// someone@example.com" should not be able to publish it by accident, and the
// next call site somebody adds should not have to remember this.
//
// Who did what is recorded in the database instead, which is where an audit
// trail belongs and where it is not world readable.
const EMAILISH = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g;
function commitMessage(raw) {
  return String(raw == null ? '' : raw).replace(EMAILISH, '[redacted]');
}

async function githubPutJson(env, path, data, sha, message, actor) {
  const url = `https://api.github.com/repos/${env.GITHUB_OWNER}/${env.GITHUB_REPO}/contents/${ghPath(path)}`;
  const body = {
    // `actor` is no longer written into the message; see commitMessage above.
    message: commitMessage(message),
    branch: env.GITHUB_BRANCH || 'main',
    content: utf8ToBase64(JSON.stringify(data, null, 2) + '\n')
  };
  if (sha) body.sha = sha;
  const res = await fetch(url, {
    method: 'PUT',
    headers: {
      Authorization: `token ${env.GITHUB_TOKEN}`,
      Accept: 'application/vnd.github.v3+json',
      'Content-Type': 'application/json',
      'User-Agent': 'race-dashboard-proxy'
    },
    body: JSON.stringify(body)
  });
  if (!res.ok) {
    const text = await res.text();
    throw new Error(`PUT ${path} ${res.status}: ${text.slice(0, 200)}`);
  }
  return res.json();
}

// Optimistic-concurrency mutator: GET, apply, PUT, retry on a sha conflict.
// `missing` decides what an absent file means, since a race config that is not
// there is an error while the hub manifest simply starts empty.
async function mutateJsonAt(env, path, mutate, message, actor, onMissing) {
  for (let attempt = 0; attempt < 4; attempt++) {
    const r = await githubGetJson(env, path);
    if (r.missing && onMissing === 'throw') throw new Error(`"${path}" not found`);
    const next = mutate(r.missing ? null : r.data) || r.data;
    try {
      await githubPutJson(env, path, next, r.sha, message, actor);
      return next;
    } catch (err) {
      if (!/\b409\b/.test(err.message)) throw err;
    }
  }
  throw new Error(`Too many sha conflicts updating ${path}`);
}

// Applies a change to a race's access list. It used to be a commit to
// config.json, which is how the roster came to be published in the first
// place; it is a KV write now. The mutate function still receives and returns
// a config-shaped object, so the callers below read the same as they always
// did.
async function mutateRaceConfig(env, slug, mutate, message, actor) {
  const cfg = await loadRaceConfigNow(env, slug);
  if (!cfg) throw new Error(`Race not found: ${slug}`);
  const next = mutate(Object.assign({}, cfg)) || cfg;
  await writeAcl(env, slug, aclFromConfig(next));
  return next;
}

// ---------- path / ACL helpers ----------
// The three files a race is made of, and nothing else.
//
// This used to accept any name under races/<slug>/, and that is how an unlisted
// race could still be published. config.json and data.json go to the database,
// course.gpx of a non-public race goes to the bucket, and a file with a fourth
// name fell through all three of those into the public repository with its
// bytes intact. Nothing in the app writes one, so this takes nothing away from
// anybody; what it changes is that "an unlisted race is not published" is now a
// property of the race rather than a list of filenames that happened to be
// handled one by one.
//
// A whitelist and not a rule about visibility, deliberately: what a race is
// made of is the same whoever can see it.
//
// Course files are the one family: course.gpx, and since loops could have
// courses of their own, course-<id>.gpx for each loop. Same rules, every one.
const RACE_FILES = new Set(['config.json', 'data.json', 'course.gpx']);
const COURSE_FILE = /^course(-[a-z0-9]{1,8})?\.gpx$/;
// What a race's address may be: letters, digits, hyphens and underscores.
// Anything else never names a race. It used to be "anything but a slash",
// and a slug like evil.html# reached GitHub as a path cut short at the #, so
// a race's course file could be written as races/evil.html and served from
// the site; .. climbed out of races/ the same way. Found in review,
// 2026-11-12. Every lookup by slug goes through validSlug, and every GitHub
// address through ghPath, which encodes each part of the path on its own.
const SLUG_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{0,119}$/;
function validSlug(slug) { return typeof slug === 'string' && SLUG_RE.test(slug); }
function ghPath(path) { return String(path).split('/').map(encodeURIComponent).join('/'); }
function racePathParts(path) {
  const m = /^races\/([^/]+)\/([^/]+)$/.exec(String(path || ''));
  return m && validSlug(m[1]) ? { slug: m[1], file: m[2] } : null;
}
function isRacePath(path) {
  const m = racePathParts(path);
  return !!m && (RACE_FILES.has(m.file) || COURSE_FILE.test(m.file));
}
function isCoursePath(path) {
  const m = racePathParts(path);
  return !!m && COURSE_FILE.test(m.file);
}
function courseFileName(path) { return String(path).split('/').pop(); }
// Every course file a race has: its own, and one for each loop that names one.
function courseFilesOf(cfg) {
  const loops = (cfg && cfg.course && Array.isArray(cfg.course.loops)) ? cfg.course.loops : [];
  return [...new Set(['course.gpx', ...loops.map(l => l && l.gpx).filter(n => COURSE_FILE.test(String(n || '')))])];
}
function racePathSlug(path) {
  const m = /^races\/([^/]+)\//.exec(String(path || ''));
  return m && validSlug(m[1]) ? m[1] : null;
}

// Where an unlisted race's course lives in the bucket.
//
// It used to be course/<slug>/<file>, and the bucket is the one the photos
// are served from at a public hostname: anybody who knew or guessed the slug
// (a sequence number and the race's name) could fetch the coordinates of a
// race somebody had deliberately kept off the hub, with no check at all.
// Found in review, 2026-11-12. It is now pc/<key>/<file>, where the key is
// 32 random hex characters kept in KV under coursekey:<slug>, so the address
// cannot be worked out from anything public and the read still goes through
// /get and its access check. Old objects move the first time they are read
// or written, and migrateLegacyCourses sweeps up the rest.
const COURSE_KEY = (slug) => `coursekey:${slug}`;
const legacyCourseKey = (slug, name) => `course/${slug}/${name}`;
async function coursePrefix(env, slug, create) {
  if (!env.AUTH_KV || !validSlug(slug)) return null;
  let key = await env.AUTH_KV.get(COURSE_KEY(slug));
  if (!key && create) {
    const b = new Uint8Array(16); crypto.getRandomValues(b);
    key = [...b].map(x => x.toString(16).padStart(2, '0')).join('');
    await env.AUTH_KV.put(COURSE_KEY(slug), key);
  }
  return key ? `pc/${key}/` : null;
}
async function putPrivateCourse(env, slug, name, text) {
  const prefix = await coursePrefix(env, slug, true);
  if (!prefix) throw new Error('No key store for a private course');
  await env.MEDIA.put(prefix + name, text, { httpMetadata: { contentType: 'application/gpx+xml' } });
  try { await env.MEDIA.delete(legacyCourseKey(slug, name)); } catch (e) {}
}
// The stored course, or null. One still at its old address is moved as it is
// found, so it stops being reachable from outside the moment anybody reads it.
async function getPrivateCourse(env, slug, name) {
  const prefix = await coursePrefix(env, slug, false);
  if (prefix) {
    const obj = await env.MEDIA.get(prefix + name);
    if (obj) return obj;
  }
  const old = await env.MEDIA.get(legacyCourseKey(slug, name));
  if (!old) return null;
  const text = await old.text();
  try { await putPrivateCourse(env, slug, name, text); } catch (e) { /* still served below */ }
  return { etag: old.etag || '', size: old.size || text.length, async text() { return text; } };
}
async function deletePrivateCourse(env, slug, name) {
  const prefix = await coursePrefix(env, slug, false);
  if (prefix) { try { await env.MEDIA.delete(prefix + name); } catch (e) {} }
  try { await env.MEDIA.delete(legacyCourseKey(slug, name)); } catch (e) {}
}
// Everything a race has in private course storage, named in its config or not.
async function deleteAllPrivateCourses(env, slug, names) {
  const prefix = await coursePrefix(env, slug, false);
  const keys = new Set();
  for (const n of names || []) { keys.add(legacyCourseKey(slug, n)); if (prefix) keys.add(prefix + n); }
  for (const pre of [prefix, `course/${slug}/`]) {
    if (!pre || typeof env.MEDIA.list !== 'function') continue;
    try {
      const listed = await env.MEDIA.list({ prefix: pre });
      for (const o of (listed && listed.objects) || []) keys.add(o.key);
    } catch (e) { /* the named ones still go */ }
  }
  for (const key of keys) { try { await env.MEDIA.delete(key); } catch (e) {} }
  if (env.AUTH_KV) { try { await env.AUTH_KV.delete(COURSE_KEY(slug)); } catch (e) {} }
}
// Courses still at their old, guessable address, moved a batch at a time from
// the cron until none are left. A flag in KV says when that is, so the bucket
// is not listed every five minutes for ever.
const COURSE_MIGRATED = 'migrated:course-keys-v1';
async function migrateLegacyCourses(env) {
  if (!env.MEDIA || !env.AUTH_KV || typeof env.MEDIA.list !== 'function') return { moved: 0, done: false };
  if (await env.AUTH_KV.get(COURSE_MIGRATED)) return { moved: 0, done: true };
  const listed = await env.MEDIA.list({ prefix: 'course/', limit: 50 });
  const objects = (listed && listed.objects) || [];
  let moved = 0;
  for (const o of objects) {
    const m = /^course\/([^/]+)\/([^/]+)$/.exec(o.key);
    if (!m || !validSlug(m[1]) || !COURSE_FILE.test(m[2])) continue;
    const obj = await env.MEDIA.get(o.key);
    if (!obj) continue;
    await putPrivateCourse(env, m[1], m[2], await obj.text());
    moved++;
  }
  const done = objects.length === 0 || (!listed.truncated && moved === objects.length);
  if (done) await env.AUTH_KV.put(COURSE_MIGRATED, new Date().toISOString());
  return { moved, done };
}

// ---------- the access list ----------
// Who owns a race and who is on it, kept in KV rather than in the race config.
//
// The config is a file in a public repository, published by Pages, so anything
// in it is readable by anyone who asks for the URL. A roster is a list of
// people's email addresses. It was being published for every race, private or
// not, which is a thing nobody agreed to.
//
// KV rather than D1 on purpose. KV is already load-bearing here, so this adds
// no new way for the app to fail; D1 would, and a fortnight before a race is
// the wrong time to put access control on a dependency that has never carried
// anything. It moves to D1 with the rest of the data afterwards.
//
// Races written before this keep their roster in the config, so a missing KV
// entry falls back to the file and is copied across the first time it is read.
const ACL_KEY = slug => 'acl:' + slug;

// Which runner record belongs to which account. Set on the settings page so
// racer mode knows whose splits it is looking at, and published in the config
// until now for exactly the reason the roster was: nobody thought about the
// file being world readable.
function runnerLinksFromConfig(cfg) {
  const out = {};
  for (const r of ((cfg && cfg.runners) || [])) {
    const email = normalizeEmail(r && r.email);
    if (r && r.id && email) out[r.id] = email;
  }
  return out;
}

// Which crew look after which runner, on a race with several: the crew page
// shows somebody only the runners they are assigned to. Addresses again, so
// kept where the runner links are and never in the file. { runnerId: [email] }
function runnerCrewFromConfig(cfg) {
  const out = {};
  for (const r of ((cfg && cfg.runners) || [])) {
    if (!r || !r.id || !Array.isArray(r.crew)) continue;
    const emails = [...new Set(r.crew.map(normalizeEmail).filter(Boolean))].slice(0, 50);
    if (emails.length) out[r.id] = emails;
  }
  return out;
}
function cleanRunnerCrew(v) {
  const out = {};
  if (!v || typeof v !== 'object' || Array.isArray(v)) return out;
  for (const [id, list] of Object.entries(v)) {
    if (!Array.isArray(list)) continue;
    const emails = [...new Set(list.map(normalizeEmail).filter(Boolean))];
    if (emails.length) out[id] = emails;
  }
  return out;
}
// The file's runners with their addresses taken out: the account link and the
// crew assigned to them both live in KV.
// Also where a racer's colour is checked. Every page writes it into a style
// attribute, and a colour picker only produces #rrggbb, so anything else is
// not a colour and is not stored. The pages check again when they read.
const HEX_COLOR = /^#(?:[0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/i;
function runnersWithoutAddresses(runners) {
  return (runners || []).map(r => {
    if (!r || typeof r !== 'object') return r;
    const badColor = r.color != null && !(typeof r.color === 'string' && HEX_COLOR.test(r.color));
    if (r.email === undefined && r.crew === undefined && !badColor) return r;
    const copy = Object.assign({}, r); delete copy.email; delete copy.crew;
    if (badColor) delete copy.color;
    return copy;
  });
}
// A racer's id goes into attributes and selectors on every page. The app
// makes one from letters and digits; one carrying markup is refused.
function badRunnerId(runners) {
  return (Array.isArray(runners) ? runners : []).some(r => r && r.id != null && /[<>"'&`]/.test(String(r.id)));
}

function aclFromConfig(cfg) {
  return {
    createdBy: normalizeEmail(cfg && cfg.createdBy) || null,
    people: racePeople(cfg),
    teamCanInvite: !!(cfg && cfg.teamCanInvite),
    runnerEmails: runnerLinksFromConfig(cfg),
    runnerCrew: runnerCrewFromConfig(cfg),
    joined: cleanJoined(cfg && cfg.joined)
  };
}

// Who has joined a race by their own doing: accepted an invite to it, or
// opened it while signed in. The person who made it always has.
//
// Being on a race's access list is something done to a person: anybody who
// owns a race can type anybody's address into it. That used to be enough to
// read the person's profile and names through the race, and to put the race
// on their public profile. Found in review, 2026-11-12. What a race learns
// about a person, and what a person's public profile says about a race, now
// wait for the person to have turned up.
//
// Kept with the access list, as a list of addresses, so it is never in a file
// anybody can read, and it holds only people still on the race or still
// linked to one of its runners: taken off and put back on, a person has to
// turn up again.
function cleanJoined(v) {
  return Array.isArray(v) ? [...new Set(v.map(normalizeEmail).filter(Boolean))] : [];
}
function hasJoined(raceCfg, email) {
  email = normalizeEmail(email);
  if (!raceCfg || !email) return false;
  if (normalizeEmail(raceCfg.createdBy) === email) return true;
  return Array.isArray(raceCfg.joined) && raceCfg.joined.includes(email);
}

// Written the first time and not again, because KV writes have a small daily
// allowance and a race page reads its config every minute. The caller has
// already looked at the access list it loaded and found the person had not
// joined; this reads the stored one once more so that a copy a moment out of
// date does not turn every read into a write, and remembers for a minute that
// it has done so, which covers the time KV takes to show a write everywhere.
const joinNoted = new Map();   // slug + ' ' + email -> when, per isolate
async function markJoined(env, slug, email) {
  email = normalizeEmail(email);
  if (!env.AUTH_KV || !slug || !email) return;
  const key = slug + ' ' + email;
  if (Date.now() - (joinNoted.get(key) || 0) < 60 * 1000) return;
  const acl = await readAcl(env, slug);
  if (!acl) return;
  if (joinNoted.size > 5000) joinNoted.clear();
  joinNoted.set(key, Date.now());
  if (acl.joined.includes(email)) return;
  // writeAcl keeps it only if the stored list still has them on the race.
  await writeAcl(env, slug, Object.assign({}, acl, { joined: [...acl.joined, email] }));
}

// null means KV holds no access list for this race. A throw means KV could not
// be asked, and the two must never be confused: "no access list" is read by
// everything above as "this race has no owner and no crew", which is a silent,
// total lockout of a race that is perfectly fine. KV has a daily allowance, and
// the day it runs out is the day nobody can write their own race.
async function readAcl(env, slug) {
  if (!env.AUTH_KV) return null;
  let raw;
  try {
    raw = await env.AUTH_KV.get(ACL_KEY(slug));
  } catch (e) {
    throw Object.assign(new Error(`Could not read the access list: ${e && e.message || e}`),
      { aclUnavailable: true });
  }
  try {
    if (!raw) return null;
    const a = JSON.parse(raw);
    return {
      createdBy: normalizeEmail(a.createdBy) || null,
      people: Array.isArray(a.people)
        ? a.people.filter(p => p && p.email).map(p => ({
            email: normalizeEmail(p.email),
            role: RACE_ROLES.includes(p.role) ? p.role : 'viewer'
          }))
        : [],
      teamCanInvite: !!a.teamCanInvite,
      runnerEmails: (a.runnerEmails && typeof a.runnerEmails === 'object') ? a.runnerEmails : {},
      runnerCrew: cleanRunnerCrew(a.runnerCrew),
      joined: cleanJoined(a.joined)
    };
  } catch (e) {
    // Stored and unparseable. Unlike the read failing, this will not fix
    // itself, and treating it as a read failure would wedge the race forever.
    return null;
  }
}

// The same access list, out of the mirror. race_people and races.created_by are
// written from the KV copy on every config write, so this is a real second copy
// rather than a guess, and it is the answer when KV cannot be asked.
//
// It does not carry runnerEmails: those live only in KV, and a runner's account
// link going missing for one request costs a picker its options, which is a
// long way from locking the crew out of the race.
async function aclFromD1(env, slug) {
  if (!env.DB || !slug) return null;
  const race = (await env.DB.prepare('SELECT created_by FROM races WHERE slug = ?')
    .bind(slug).all()).results[0];
  if (!race) return null;
  const people = (await env.DB.prepare('SELECT email, role FROM race_people WHERE slug = ?')
    .bind(slug).all()).results || [];
  const createdBy = normalizeEmail(race.created_by) || null;
  if (!createdBy && !people.length) return null;
  return {
    createdBy,
    people: people.filter(p => p && p.email).map(p => ({
      email: normalizeEmail(p.email),
      role: RACE_ROLES.includes(p.role) ? p.role : 'viewer'
    })),
    teamCanInvite: false,
    runnerEmails: {},
    runnerCrew: {},
    // Not mirrored. With KV out of reach nobody but the creator counts as
    // having joined, which hides names for a while and gives nothing away.
    joined: []
  };
}

async function writeAcl(env, slug, acl) {
  if (!env.AUTH_KV) throw new Error('Access control requires AUTH_KV');
  const stored = {
    createdBy: normalizeEmail(acl.createdBy) || null,
    people: (acl.people || []).map(p => ({ email: normalizeEmail(p.email), role: p.role })),
    teamCanInvite: !!acl.teamCanInvite,
    runnerEmails: acl.runnerEmails || {},
    runnerCrew: cleanRunnerCrew(acl.runnerCrew),
    updatedAt: new Date().toISOString()
  };
  // Only for somebody still on the race or still linked to a runner on it, so
  // taking a person off also forgets that they had joined. See hasJoined.
  const here = new Set([...stored.people.map(p => p.email),
    ...Object.values(stored.runnerEmails).map(normalizeEmail)]);
  stored.joined = cleanJoined(acl.joined).filter(e => here.has(e));
  // And what markJoined remembers about this race goes with them, or a person
  // put back on within the minute could open the race and not be counted.
  for (const key of joinNoted.keys()) {
    if (key.startsWith(slug + ' ') && !stored.joined.includes(key.slice(slug.length + 1))) joinNoted.delete(key);
  }
  await env.AUTH_KV.put(ACL_KEY(slug), JSON.stringify(stored));
  await mirrorAclToD1(env, slug, stored);
}

// The roster's copy in D1, which aclFromD1 reads when KV cannot answer. Kept
// in step here, at the one place every roster change goes through.
//
// It used to be refreshed only as a side effect of a config write, reading
// the roster out of KV at that moment. Once race writes went to D1 that came
// out wrong twice over: a new race's config is stored before its roster
// reaches KV, so its row said nobody created it and nobody was on it; and an
// invite or a role change touches KV and no config at all, so the copy went
// stale from the first change. Either way the fallback that exists for a KV
// outage would have answered with the wrong people, or with none.
//
// Best effort, after KV has taken the write: KV is the authority and the
// change is true whatever happens here. A race with no row yet (one from
// before the mirror) gets its people and no creator, which aclFromD1 treats
// as nothing, exactly as before.
async function mirrorAclToD1(env, slug, acl) {
  if (!env.DB || !slug) return;
  try {
    const stmts = [
      env.DB.prepare('UPDATE races SET created_by = ? WHERE slug = ?').bind(acl.createdBy || '', slug),
      env.DB.prepare('DELETE FROM race_people WHERE slug = ?').bind(slug)
    ];
    for (const person of (acl.people || [])) {
      if (!person || !person.email) continue;
      stmts.push(env.DB.prepare('INSERT INTO race_people (slug, email, role) VALUES (?, ?, ?)')
        .bind(slug, person.email, person.role));
    }
    await env.DB.batch(stmts);
  } catch (e) { /* the admin page is what says the two disagree */ }
}

// Put the access list back onto the config, so every caller below reads the
// same shape it always did whether the roster is in KV or still in the file.
function withAcl(cfg, acl) {
  if (!cfg || !acl) return cfg;
  const out = Object.assign({}, cfg);
  out.createdBy = acl.createdBy;
  out.teamCanInvite = acl.teamCanInvite;
  out.joined = cleanJoined(acl.joined);
  setRacePeople(out, acl.people);
  const links = acl.runnerEmails || {};
  const crew = acl.runnerCrew || {};
  out.runners = (cfg.runners || []).map(r => {
    if (!r || !r.id || (!links[r.id] && !crew[r.id])) return r;
    const add = {};
    if (links[r.id]) add.email = links[r.id];
    if (crew[r.id]) add.crew = crew[r.id].slice();
    return Object.assign({}, r, add);
  });
  return out;
}

// The config as the rest of the worker wants it: the file, plus the access
// list, from KV when it is there and from the file itself when it is not. A
// race read for the first time since this shipped has its roster copied into
// KV, so the migration happens by being used.
async function attachAcl(env, slug, cfg) {
  if (!cfg) return cfg;
  let stored = null;
  try {
    stored = await readAcl(env, slug);
  } catch (err) {
    // KV could not be asked. The file cannot answer either: a config stored
    // since the roster moved has had createdBy taken out of it, so falling
    // through to it would say this race belongs to nobody and refuse its own
    // crew. The mirror holds the same roster, so it answers instead.
    const mirrored = await aclFromD1(env, slug).catch(() => null);
    if (mirrored) return withAcl(cfg, mirrored);
    // Nothing can say who is on this race. Refusing the request is the only
    // honest answer left; pretending the roster is empty locks everybody out
    // and looks exactly like a permission decision.
    throw err;
  }
  if (stored) return withAcl(cfg, stored);
  const fromFile = aclFromConfig(cfg);
  // A file from before the access list moved never said who had joined, and
  // a file is not where that is allowed to come from.
  fromFile.joined = [];
  if (env.AUTH_KV && (fromFile.createdBy || fromFile.people.length)) {
    try { await writeAcl(env, slug, fromFile); } catch (e) { /* read still works */ }
  }
  return withAcl(cfg, fromFile);
}

// Git and only git. Every caller goes through loadRaceConfigNow below instead,
// which falls back to this; it is left separate because that fallback is a
// real one and not a formality, for the races that predate the mirror.
async function loadRaceConfig(env, slug) {
  if (!validSlug(slug)) return null;
  const r = await githubGetJson(env, `races/${slug}/config.json`);
  return r.missing ? null : attachAcl(env, slug, r.data);
}

// The same, off the shared read cache. Reads only. handleCommit deliberately
// keeps the uncached one: it reads the config to carry the ACL fields across a
// write, and acting on a roster three seconds out of date is not a trade worth
// making to save one API call.
// The stored config, parsed, or null to mean "ask git". Shares its rules with
// readFromD1 below: off unless READ_FROM_D1 says true, and a row that cannot
// stand behind its own answer is not an answer.
//
// `force` is the caller that decides something on the answer: whether a race
// exists, who may write it. For that caller a database that could not be asked
// is not "no such race", and the two used to come back as the same null. A
// race made since writes moved to D1 has nothing in git, so the fallback then
// said it did not exist, and "does not exist" is what opens the path that
// creates a race and writes whoever asked in as its owner. Found in review,
// 2026-11-12. The read path keeps the quiet null: it falls through to git and
// at worst answers 404 for a moment.
async function mirroredConfig(env, slug, force) {
  if (!validSlug(slug)) return null;
  if ((!d1Enabled(env) && !force) || !env.DB || !slug) return null;
  let r;
  try {
    r = (await env.DB.prepare(
      'SELECT config, config_sha FROM races WHERE slug = ?').bind(slug).all()).results[0];
  } catch (e) {
    if (!force) return null;
    throw Object.assign(
      new Error(`Could not read the race just now: ${e && e.message ? e.message : e}`),
      { raceUnavailable: true, status: 503 });
  }
  if (!r || !r.config || r.config === '{}' || !r.config_sha) return null;
  try { return JSON.parse(r.config); } catch (e) { return null; }
}

// The config as it stands. Deliberately uncached: it carries the ACL fields
// across a write, and acting on a roster three seconds out of date is not a
// trade worth making to save one API call.
//
// The mirror comes first once git stops being written, and getting this
// backwards is not a small bug. A race created after the flip has no config in
// git at all, so a git-only lookup finds nothing, and every write to it by
// anyone but the session that made it is answered "Race not found". That is a
// race the crew cannot work.
//
// It was named ForWrite and used only on the write path, which is how the same
// 404 came back on 2026-09-13 from a direction nobody had looked: a race
// created that morning, opened by its own creator, and Manage access answered
// "Race not found". Reading the roster is not a write, so it had kept the
// git-only loader, and so had invites, share links, team-invite, teammate
// profiles and the live push. Every one of them is the same sentence about the
// same race. There is no read of a race's roster or visibility that wants the
// git-only answer once git has stopped being written, so the name no longer
// says "for a write" and the git-only loader below it is for callers that
// genuinely mean the archive.
//
// Forced past d1Enabled on purpose. D1 is where race writes go whatever
// READ_FROM_D1 says, and reading a stale config from git here would mean
// checking a write against a roster or visibility that has since changed.
async function loadRaceConfigNow(env, slug) {
  if (!validSlug(slug)) return null;
  const m = await mirroredConfig(env, slug, true);
  if (m) return attachAcl(env, slug, m);
  return loadRaceConfig(env, slug);
}

async function loadRaceConfigShared(env, slug) {
  if (!validSlug(slug)) return null;
  // The ACL check runs on every read, including reads of data.json, so this is
  // the second of the two GitHub calls a single poll used to cost. Serving it
  // from the mirror is most of the point of serving reads from the mirror at
  // all; leaving it here would mean flipping the flag and saving nothing.
  const mirroredCfg = await mirroredConfig(env, slug);
  if (mirroredCfg) return attachAcl(env, slug, mirroredCfg);
  const res = await githubGetShared(env, `races/${slug}/config.json`);
  if (res.status === 404) return null;
  if (!res.ok) return null;
  try {
    const j = await res.clone().json();
    return attachAcl(env, slug, JSON.parse(base64ToUtf8(j.content)));
  } catch (e) { return null; }
}

// GitHub's Contents API is not read-after-write consistent, and the wizard
// makes that worse than a coin flip. Reserving a race number GETs
// races/<slug>/config.json to check the folder is free, which caches a 404 for
// that exact URL; the wizard then writes the file and, a moment later, writes
// data.json. Authorising that second write re-reads the same URL and is served
// the cached miss, so a race the same session just created comes back "Race
// not found". Public or private makes no difference: the write order is the
// same either way.
//
// So a creation leaves a note behind. This is not a permission of its own. It
// records only "this session created this slug just now", which is exactly
// what the config read would have said had it been current, and it is reachable
// only by having already made the config.json write that the code above
// permits. Without AUTH_KV it does nothing and the old 404 stands.
const CREATION_GRANT_TTL = 900;   // 15 minutes, far longer than any wizard run

async function noteRaceCreated(env, slug, email) {
  if (!env.AUTH_KV || !slug || !email) return;
  try {
    await env.AUTH_KV.put('created:' + slug,
      JSON.stringify({ email: normalizeEmail(email), at: Date.now() }),
      { expirationTtl: CREATION_GRANT_TTL });
  } catch (e) { /* the grant is an optimisation; losing it only costs a retry */ }
}

async function createdBySession(env, slug, email) {
  if (!env.AUTH_KV || !slug || !email) return false;
  let raw;
  try { raw = await env.AUTH_KV.get('created:' + slug); }
  catch (e) {
    // The note could not be read, which is not the same as there being none.
    // 503 has the wizard's write held and retried; "Race not found" told the
    // person who had just made the race that it did not exist.
    throw Object.assign(
      new Error(`Could not read the race just now: ${e && e.message ? e.message : e}`),
      { raceUnavailable: true, status: 503 });
  }
  if (!raw) return false;
  try { return normalizeEmail(JSON.parse(raw).email) === normalizeEmail(email); }
  catch (e) { return false; }
}

// Access is a role per person. Crew, Racer and Pacer all work the board during
// a race, so all three can write; Viewer is the read-only seat. The distinction
// between the three writing roles is not about permission, it is about who a
// person is, which is what makes a roster readable and what the per-person
// defaults will hang off later.
const RACE_ROLES = ['crew', 'racer', 'pacer', 'viewer'];
const WRITING_ROLES = new Set(['owner', 'crew', 'racer', 'pacer']);

// Races written before roles existed carry editors[] and viewers[]. Rather than
// migrate every config on disk, they are read as the roles they always meant:
// an editor was crew, a viewer was a viewer.
function racePeople(raceCfg) {
  if (!raceCfg) return [];
  if (Array.isArray(raceCfg.people)) {
    return raceCfg.people
      .filter(p => p && p.email)
      .map(p => ({
        email: normalizeEmail(p.email),
        role: RACE_ROLES.includes(p.role) ? p.role : 'viewer'
      }));
  }
  return [
    ...(raceCfg.editors || []).map(e => ({ email: normalizeEmail(e), role: 'crew' })),
    ...(raceCfg.viewers || []).map(v => ({ email: normalizeEmail(v), role: 'viewer' }))
  ].filter(p => p.email);
}

// Writes the roster, and keeps editors[]/viewers[] in step with it. A phone
// still running a cached copy of the old client reads those two arrays to
// decide whether to show an editing UI, and a crew member handed a read-only
// screen at mile 40 because their browser had not refreshed yet is a real
// failure, not a cosmetic one. The worker itself only ever trusts people[].
function setRacePeople(cfg, people) {
  const seen = new Set();
  const clean = [];
  for (const p of people) {
    const email = normalizeEmail(p.email);
    if (!email || seen.has(email)) continue;
    seen.add(email);
    clean.push({ email, role: RACE_ROLES.includes(p.role) ? p.role : 'viewer' });
  }
  cfg.people = clean;
  cfg.editors = clean.filter(p => p.role !== 'viewer').map(p => p.email);
  cfg.viewers = clean.filter(p => p.role === 'viewer').map(p => p.email);
  return cfg;
}

function roleForRace(raceCfg, email) {
  if (!raceCfg) return null;
  email = normalizeEmail(email);
  if (!email) return null;
  if (normalizeEmail(raceCfg.createdBy) === email) return 'owner';
  const p = racePeople(raceCfg).find(x => x.email === email);
  return p ? p.role : null;
}

function canEditRace(raceCfg, email) {
  return WRITING_ROLES.has(roleForRace(raceCfg, email));
}

// A site admin may read and work any race, whether or not they are on it.
//
// Asked for on 2026-09-24, and it is a real widening rather than a convenience:
// before this, support meant asking somebody to add you to their own race, so
// a person who could not reach their race could not be helped at all, and an
// admin who took a race off the hub lost it. It is deliberately not a role on
// the race: it is never granted, never appears in a roster, and the race's
// owner cannot revoke it.
//
// Off with ADMIN_RACE_ACCESS="false", which is the whole of switching it back.
// Default on, because the deployment that wants it is the one running today and
// a flag nobody has set should not be the reason support does not work.
//
// The privacy page says this in as many words. If that stops being true, that
// page is the thing to fix first.
function adminRaceAccess(env) {
  return String(env.ADMIN_RACE_ACCESS || '').toLowerCase() !== 'false';
}
function asSiteAdmin(env, session) {
  return !!session && session.role === 'admin' && adminRaceAccess(env);
}
function canViewRace(raceCfg, email) {
  if (!raceCfg) return false;
  if (raceCfg.visibility === 'public') return true;
  return roleForRace(raceCfg, email) !== null;
}

// ---------- handlers ----------
// Wrong passwords are counted, per account and per client address, and past
// the limit a sign-in is refused before the password is looked at. It used to
// be unlimited, so a password could be guessed as fast as the worker answered.
//
// Only failures are counted, so signing in costs no KV write, and the limits
// are far above what a tired person mistyping at an aid station gets through:
// ten for one account, thirty from one address (a crew can share a hotspot),
// in a quarter of an hour. Each failure restarts that quarter of an hour, and
// a sign-in that works clears the account's count. Without AUTH_KV there is
// nowhere to count and nothing is limited.
const LOGIN_FAILS_PER_ACCOUNT = 10;
const LOGIN_FAILS_PER_ADDRESS = 30;
const LOGIN_FAIL_WINDOW_S = 15 * 60;
const loginFailKey = (kind, v) => `loginfail:${kind}:${String(v).slice(0, 200)}`;

async function loginFails(env, key) {
  try { return parseInt((await env.AUTH_KV.get(key)) || '0', 10) || 0; }
  catch (e) { return 0; }
}

async function handleLogin(req, env) {
  let body;
  try { body = await req.json(); }
  catch (e) { return json({ error: 'Invalid JSON' }, { status: 400 }, env, req); }
  const email = normalizeEmail(body && (body.email || body.username));
  const password = body && body.password;
  if (!email || !password) {
    return json({ error: 'email and password required' }, { status: 400 }, env, req);
  }
  // Checked before the password, or a guess that happened to be right would
  // still get in and the limit would only ever slow down the wrong ones.
  const address = req.headers.get('CF-Connecting-IP');
  const accountKey = loginFailKey('a', email);
  const limits = !env.AUTH_KV ? []
    : [[accountKey, LOGIN_FAILS_PER_ACCOUNT],
       ...(address ? [[loginFailKey('ip', address), LOGIN_FAILS_PER_ADDRESS]] : [])];
  let accountFails = 0;
  for (const [key, max] of limits) {
    const seen = await loginFails(env, key);
    if (key === accountKey) accountFails = seen;
    if (seen >= max) {
      return json({
        error: 'Too many wrong passwords. Wait 15 minutes and try again.',
        code: 'too_many_attempts', retryAfterSec: LOGIN_FAIL_WINDOW_S
      }, { status: 429, headers: { 'Retry-After': String(LOGIN_FAIL_WINDOW_S) } }, env, req);
    }
  }
  const failed = async () => {
    for (const [key, max] of limits) {
      try { await countAndLimit(env, key, max, LOGIN_FAIL_WINDOW_S); } catch (e) { /* still a 401 */ }
    }
    return json({ error: 'Invalid credentials' }, { status: 401 }, env, req);
  };
  const user = await lookupUser(env, email);
  // Always run a hash check to avoid timing leaks for invalid emails.
  if (!user) {
    await verifyPassword(password, 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=', 'AAAAAAAAAAAAAAAAAAAAAA==', PBKDF2_DEFAULT_ITERATIONS).catch(() => {});
    return failed();
  }
  const ok = await verifyPassword(password, user.hash, user.salt, user.iterations);
  if (!ok) return failed();
  if (accountFails) { try { await env.AUTH_KV.delete(accountKey); } catch (e) { /* it expires on its own */ } }
  const exp = Date.now() + SESSION_HOURS * 3600 * 1000;
  const token = await signJwt({ sub: email, email, role: user.role, ep: user.sessionEpoch || 0, exp }, env.JWT_SECRET);
  return json({ token, email, username: email, role: user.role, expiresAt: exp }, {}, env, req);
}

// ---------- sign in with Google ----------
// Another way to prove you own an address, not another kind of account. The
// page gets a signed ID token from Google, this checks Google signed it for
// SendOff and vouches for the address, and then issues exactly the session a
// password would have. Accounts are still made by invite: an address with no
// account gets told so, not a new account.
//
// GOOGLE_CLIENT_ID (wrangler.toml) is the OAuth client the tokens must be
// for. It is not a secret; Google publishes it in the button on every page.
// Unset, this is off and the button is not drawn.
//
// The link between a Google identity and an address is kept under its own
// key, glink:<email>, and deliberately not on the user record. Accounts in
// the USERS bootstrap list have no KV record, and lookupUser reads KV first:
// a record holding only a link would shadow the real account, losing its
// password and its role, which for the admin is the whole admin.
const GOOGLE_ISSUERS = ['accounts.google.com', 'https://accounts.google.com'];
const GOOGLE_CERTS_URL = 'https://www.googleapis.com/oauth2/v3/certs';
let googleCerts = null;   // { keys, at }, per isolate: Google rotates them daily

async function googleKeys(force) {
  if (!force && googleCerts && Date.now() - googleCerts.at < 3600 * 1000) return googleCerts.keys;
  const res = await fetch(GOOGLE_CERTS_URL);
  if (!res.ok) throw new Error('Could not reach Google to check the sign-in');
  const j = await res.json();
  googleCerts = { keys: j.keys || [], at: Date.now() };
  return googleCerts.keys;
}

function b64urlBytes(s) {
  const b64 = String(s).replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((String(s).length + 3) % 4);
  return Uint8Array.from(atob(b64), c => c.charCodeAt(0));
}

// The claims, if and only if Google signed this token for this client, it is
// current, and Google vouches for the address. Anything else throws.
async function verifyGoogleIdToken(env, token) {
  const parts = String(token || '').split('.');
  if (parts.length !== 3) throw new Error('Not a Google sign-in token');
  let header, claims;
  try {
    header = JSON.parse(new TextDecoder().decode(b64urlBytes(parts[0])));
    claims = JSON.parse(new TextDecoder().decode(b64urlBytes(parts[1])));
  } catch (e) { throw new Error('Not a Google sign-in token'); }
  if (header.alg !== 'RS256' || !header.kid) throw new Error('Not a Google sign-in token');
  let jwk = (await googleKeys(false)).find(k => k.kid === header.kid);
  if (!jwk) jwk = (await googleKeys(true)).find(k => k.kid === header.kid);
  if (!jwk) throw new Error('Google sign-in could not be checked');
  const key = await crypto.subtle.importKey('jwk', { kty: jwk.kty, n: jwk.n, e: jwk.e, alg: 'RS256', ext: true },
    { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['verify']);
  const ok = await crypto.subtle.verify('RSASSA-PKCS1-v1_5', key, b64urlBytes(parts[2]),
    new TextEncoder().encode(parts[0] + '.' + parts[1]));
  if (!ok) throw new Error('Google sign-in could not be checked');
  const now = Date.now() / 1000;
  if (!GOOGLE_ISSUERS.includes(claims.iss)) throw new Error('Not a Google sign-in token');
  if (claims.aud !== env.GOOGLE_CLIENT_ID) throw new Error('That sign-in was for a different site');
  if (!(claims.exp > now - 60)) throw new Error('That Google sign-in has expired. Try again.');
  if (claims.iat && claims.iat > now + 300) throw new Error('Google sign-in could not be checked');
  if (!(claims.email_verified === true || claims.email_verified === 'true') || !claims.email) {
    throw new Error('Google has not verified the address on that account');
  }
  if (!claims.sub) throw new Error('Google sign-in could not be checked');
  return claims;
}

async function handleAuthProviders(req, env) {
  return json({ google: env.GOOGLE_CLIENT_ID || null,
                facebook: facebookOn(env) ? String(env.FACEBOOK_APP_ID) : null }, {}, env, req);
}

async function handleLoginGoogle(req, env) {
  if (!env.GOOGLE_CLIENT_ID) return json({ error: 'Google sign-in is not set up' }, { status: 404 }, env, req);
  let body;
  try { body = await req.json(); } catch (e) { return json({ error: 'Invalid JSON' }, { status: 400 }, env, req); }
  let claims;
  try { claims = await verifyGoogleIdToken(env, body && body.credential); }
  catch (e) { return json({ error: e.message || 'Google sign-in could not be checked' }, { status: 401 }, env, req); }
  const email = normalizeEmail(claims.email);
  const user = await lookupUser(env, email);
  if (!user) {
    return json({ error: `There is no SendOff account for ${email} yet. SendOff is invite only while it is in beta: request one, or accept your invite first.`,
                  code: 'no_account', email }, { status: 403 }, env, req);
  }
  // The first Google sign-in links that Google identity to the account. A
  // later one from a different Google identity with the same address, which
  // happens when a Workspace address is reissued to somebody new, is refused
  // rather than handed the old owner's races.
  if (env.AUTH_KV) {
    const raw = await env.AUTH_KV.get('glink:' + email);
    let link = null;
    try { link = raw ? JSON.parse(raw) : null; } catch (e) { link = null; }
    if (link && link.sub && link.sub !== claims.sub) {
      return json({ error: `A different Google account is already linked to ${email}. Sign in with your password.` },
        { status: 403 }, env, req);
    }
    if (!link) await env.AUTH_KV.put('glink:' + email, JSON.stringify({ sub: claims.sub, linkedAt: new Date().toISOString() }));
  }
  const exp = Date.now() + SESSION_HOURS * 3600 * 1000;
  const token = await signJwt({ sub: email, email, role: user.role, ep: user.sessionEpoch || 0, exp }, env.JWT_SECRET);
  return json({ token, email, username: email, role: user.role, expiresAt: exp, via: 'google' }, {}, env, req);
}

// ---------- sign in with Facebook ----------
// The same idea as Google above: another way to prove an address, never a way
// to make an account. The page gets a user access token from Facebook's SDK;
// this asks Facebook whether that token is valid and was issued to SendOff's
// app, then asks for the address on it, and issues the usual session.
//
// Unlike Google's, a Facebook token cannot be checked from public keys: the
// question "was this issued to my app" is answered by debug_token, which needs
// an app token, which needs the app secret. So:
//   FACEBOOK_APP_ID      wrangler.toml, public (the page's SDK needs it)
//   FACEBOOK_APP_SECRET  a worker secret, set with `wrangler secret put`
// Either missing, this is off and the button is not drawn.
//
// Facebook does not always have an address to give: an account made with a
// phone number, or somebody who declines the email permission. Those are told
// to use their password rather than matched on anything weaker.
// The link lives under fblink:<email>, for the reason Google's does.
const FB_GRAPH = (env) => `https://graph.facebook.com/${env.FACEBOOK_GRAPH_VERSION || 'v23.0'}`;
const facebookOn = (env) => !!(env.FACEBOOK_APP_ID && env.FACEBOOK_APP_SECRET);

async function hmacHex(key, message) {
  const k = await crypto.subtle.importKey('raw', new TextEncoder().encode(key),
    { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const sig = await crypto.subtle.sign('HMAC', k, new TextEncoder().encode(message));
  return [...new Uint8Array(sig)].map(b => b.toString(16).padStart(2, '0')).join('');
}

// { id, email } for a token Facebook says is valid and was issued to this
// app. Anything else throws. The app secret goes to Facebook and nowhere else.
async function verifyFacebookToken(env, userToken) {
  if (typeof userToken !== 'string' || !/^[A-Za-z0-9]{20,1000}$/.test(userToken)) {
    throw new Error('Not a Facebook sign-in token');
  }
  const appToken = `${env.FACEBOOK_APP_ID}|${env.FACEBOOK_APP_SECRET}`;
  let dbg;
  try {
    const r = await fetch(`${FB_GRAPH(env)}/debug_token?` + new URLSearchParams({ input_token: userToken, access_token: appToken }));
    dbg = ((await r.json()) || {}).data || {};
  } catch (e) { throw new Error('Could not reach Facebook to check the sign-in'); }
  if (!dbg.is_valid) throw new Error('That Facebook sign-in is not valid. Try again.');
  if (String(dbg.app_id) !== String(env.FACEBOOK_APP_ID)) throw new Error('That sign-in was for a different site');
  if (dbg.expires_at && dbg.expires_at * 1000 < Date.now()) throw new Error('That Facebook sign-in has expired. Try again.');
  if (!dbg.user_id) throw new Error('Facebook sign-in could not be checked');
  let me;
  try {
    const r = await fetch(`${FB_GRAPH(env)}/me?` + new URLSearchParams({
      fields: 'id,email', access_token: userToken, appsecret_proof: await hmacHex(env.FACEBOOK_APP_SECRET, userToken) }));
    me = await r.json();
  } catch (e) { throw new Error('Could not reach Facebook to check the sign-in'); }
  if (!me || String(me.id) !== String(dbg.user_id)) throw new Error('Facebook sign-in could not be checked');
  return { id: String(me.id), email: me.email || null };
}

async function handleLoginFacebook(req, env) {
  if (!facebookOn(env)) return json({ error: 'Facebook sign-in is not set up' }, { status: 404 }, env, req);
  let body;
  try { body = await req.json(); } catch (e) { return json({ error: 'Invalid JSON' }, { status: 400 }, env, req); }
  let who;
  try { who = await verifyFacebookToken(env, body && body.accessToken); }
  catch (e) { return json({ error: e.message || 'Facebook sign-in could not be checked' }, { status: 401 }, env, req); }
  if (!who.email) {
    return json({ error: 'Facebook did not share an email address, so there is no account to match it to. Sign in with your password.',
                  code: 'no_email' }, { status: 403 }, env, req);
  }
  const email = normalizeEmail(who.email);
  const user = await lookupUser(env, email);
  if (!user) {
    return json({ error: `There is no SendOff account for ${email} yet. SendOff is invite only while it is in beta: request one, or accept your invite first.`,
                  code: 'no_account', email }, { status: 403 }, env, req);
  }
  if (env.AUTH_KV) {
    const raw = await env.AUTH_KV.get('fblink:' + email);
    let link = null;
    try { link = raw ? JSON.parse(raw) : null; } catch (e) { link = null; }
    if (link && link.id && link.id !== who.id) {
      return json({ error: `A different Facebook account is already linked to ${email}. Sign in with your password.` },
        { status: 403 }, env, req);
    }
    if (!link) await env.AUTH_KV.put('fblink:' + email, JSON.stringify({ id: who.id, linkedAt: new Date().toISOString() }));
  }
  const exp = Date.now() + SESSION_HOURS * 3600 * 1000;
  const token = await signJwt({ sub: email, email, role: user.role, ep: user.sessionEpoch || 0, exp }, env.JWT_SECRET);
  return json({ token, email, username: email, role: user.role, expiresAt: exp, via: 'facebook' }, {}, env, req);
}

// ---------- sign-in methods ----------
// What the Account box shows and changes: which Google and Facebook accounts
// can sign in as the signed-in person, connecting one, and taking one off.
// Only ever the caller's own account. A password always exists, so taking a
// link off can never leave somebody with no way in.
//
// Connecting runs the same check a sign-in does and the same rule: the Google
// or Facebook account has to carry this account's address. One that is
// already linked is replaced only by being taken off first, so a stray tap on
// the wrong Google account does not quietly swap who can sign in.
const LINKS = {
  google:   { key: 'glink:',  idField: 'sub', label: 'Google' },
  facebook: { key: 'fblink:', idField: 'id',  label: 'Facebook' },
};
async function readLink(env, provider, email) {
  const raw = await env.AUTH_KV.get(LINKS[provider].key + email);
  try { return raw ? JSON.parse(raw) : null; } catch (e) { return null; }
}

async function handleAuthLinks(req, env) {
  const session = await requireAuth(req, env);
  if (!session || !session.email) return json({ error: 'Unauthorized' }, { status: 401 }, env, req);
  if (!env.AUTH_KV) return json({ error: 'Sign-in methods need the AUTH_KV binding' }, { status: 503 }, env, req);
  const email = normalizeEmail(session.email);
  const out = { email, password: true };
  // Only what the page needs to draw: whether, and since when. Not the
  // Google or Facebook identifier itself.
  for (const provider of Object.keys(LINKS)) {
    const link = await readLink(env, provider, email);
    out[provider] = link ? { linkedAt: link.linkedAt || null } : null;
  }
  out.available = { google: !!env.GOOGLE_CLIENT_ID, facebook: facebookOn(env) };
  return json(out, {}, env, req);
}

async function handleAuthLinkConnect(req, env, provider) {
  const session = await requireAuth(req, env);
  if (!session || !session.email) return json({ error: 'Unauthorized' }, { status: 401 }, env, req);
  if (!env.AUTH_KV) return json({ error: 'Sign-in methods need the AUTH_KV binding' }, { status: 503 }, env, req);
  const on = provider === 'google' ? !!env.GOOGLE_CLIENT_ID : facebookOn(env);
  if (!on) return json({ error: `${LINKS[provider].label} sign-in is not set up` }, { status: 404 }, env, req);
  let body;
  try { body = await req.json(); } catch (e) { return json({ error: 'Invalid JSON' }, { status: 400 }, env, req); }
  let who;
  try {
    if (provider === 'google') {
      const c = await verifyGoogleIdToken(env, body && body.credential);
      who = { id: c.sub, email: c.email };
    } else {
      who = await verifyFacebookToken(env, body && body.accessToken);
    }
  } catch (e) {
    // 400, not 401: the session is fine, the Google or Facebook token is not,
    // and the page treats a 401 as "signed out".
    return json({ error: e.message || `${LINKS[provider].label} could not be checked` }, { status: 400 }, env, req);
  }
  const email = normalizeEmail(session.email);
  if (!who.email) {
    return json({ error: `${LINKS[provider].label} did not share an email address, so it cannot be matched to this account.`,
                  code: 'no_email' }, { status: 403 }, env, req);
  }
  if (normalizeEmail(who.email) !== email) {
    return json({ error: `That ${LINKS[provider].label} account is for ${normalizeEmail(who.email)}, not ${email}. Connect one that uses ${email}.`,
                  code: 'wrong_email' }, { status: 403 }, env, req);
  }
  const link = await readLink(env, provider, email);
  const field = LINKS[provider].idField;
  if (link && link[field] && link[field] !== who.id) {
    return json({ error: `A different ${LINKS[provider].label} account is connected already. Disconnect it first.`,
                  code: 'other_linked' }, { status: 409 }, env, req);
  }
  const linkedAt = (link && link.linkedAt) || new Date().toISOString();
  if (!link) await env.AUTH_KV.put(LINKS[provider].key + email, JSON.stringify({ [field]: who.id, linkedAt }));
  return json({ ok: true, [provider]: { linkedAt } }, {}, env, req);
}

async function handleAuthLinkRemove(req, env) {
  const session = await requireAuth(req, env);
  if (!session || !session.email) return json({ error: 'Unauthorized' }, { status: 401 }, env, req);
  if (!env.AUTH_KV) return json({ error: 'Sign-in methods need the AUTH_KV binding' }, { status: 503 }, env, req);
  let body;
  try { body = await req.json(); } catch (e) { return json({ error: 'Invalid JSON' }, { status: 400 }, env, req); }
  const provider = body && body.provider;
  if (!Object.prototype.hasOwnProperty.call(LINKS, provider)) {
    return json({ error: 'provider must be google or facebook' }, { status: 400 }, env, req);
  }
  await env.AUTH_KV.delete(LINKS[provider].key + normalizeEmail(session.email));
  return json({ ok: true, [provider]: null }, {}, env, req);
}

// ---------- usernames ----------
// A handle on an account, like @jason. Never a way to sign in: a way to name a
// person who is not in the room, so they can be found, added to a race, and
// later followed. Kept apart from the profile record, which is rewritten
// whole on every profile save, under two keys:
//   handle:<email>   { username, findable, setAt, changedAt }
//   uname:<lower>    { email }  the index, one per name, unique by case
//                    { held: true, by }  a name just given up, kept back for
//                    USERNAME_HOLD_DAYS so nobody else can take it and pose as
//                    the person who had it. KV expires it.
// A search returns a username and a display name, never an address, and only
// for people who have left "let people find me" on.
const HANDLE_KEY = (email) => 'handle:' + normalizeEmail(email);
const UNAME_KEY = (name) => 'uname:' + String(name).toLowerCase();
const USERNAME_HOLD_DAYS = 30;
const USERNAME_CHANGE_DAYS = 30;
const USERNAME_SEARCH_PER_HOUR = 120;
const USERNAME_ADDS_PER_DAY = 20;
const RESERVED_USERNAMES = new Set(['admin', 'administrator', 'root', 'system', 'support', 'help',
  'info', 'mail', 'email', 'www', 'api', 'app', 'staff', 'team', 'official', 'sendoff', 'sendoffhq',
  'sendoff_hq', 'crew', 'racer', 'racers', 'race', 'races', 'hub', 'pit', 'settings', 'profile',
  'account', 'login', 'signin', 'signup', 'logout', 'about', 'privacy', 'terms', 'roadmap',
  'security', 'abuse', 'billing', 'moderator', 'mod', 'owner', 'null', 'undefined', 'me', 'you',
  'everyone', 'anonymous', 'guest', 'test']);

function usernameProblem(name) {
  if (typeof name !== 'string') return 'A username is required.';
  if (name.length < 3 || name.length > 20) return 'A username is 3 to 20 characters.';
  if (!/^[A-Za-z0-9_.]+$/.test(name)) return 'Use letters, numbers, underscores and full stops only.';
  if (name.startsWith('.') || name.endsWith('.') || name.includes('..')) {
    return 'A full stop cannot start or end a username, or sit next to another.';
  }
  if (RESERVED_USERNAMES.has(name.toLowerCase())) return 'That username is kept back. Pick another.';
  return null;
}
async function loadHandle(env, email) {
  const raw = await env.AUTH_KV.get(HANDLE_KEY(email));
  let h = null;
  try { h = raw ? JSON.parse(raw) : null; } catch (e) { h = null; }
  return { username: null, findable: true, setAt: null, changedAt: null, ...(h || {}) };
}
async function readUnameIndex(env, name) {
  const raw = await env.AUTH_KV.get(UNAME_KEY(name));
  try { return raw ? JSON.parse(raw) : null; } catch (e) { return null; }
}
function nextChangeAt(h) {
  if (!h.changedAt) return null;
  const t = Date.parse(h.changedAt) + USERNAME_CHANGE_DAYS * 864e5;
  return t > Date.now() ? new Date(t).toISOString() : null;
}
// Free for this account to take: unused, or held for this account itself.
function unameFreeFor(idx, email) {
  if (!idx) return true;
  if (idx.held) return normalizeEmail(idx.by) === email;
  return normalizeEmail(idx.email) === email;
}
// Give a name back, kept from anyone else for a while.
async function holdUsername(env, name, email) {
  await env.AUTH_KV.put(UNAME_KEY(name), JSON.stringify({ held: true, by: normalizeEmail(email) }),
    { expirationTtl: USERNAME_HOLD_DAYS * 86400 });
}
async function countAndLimit(env, key, max, ttl) {
  const seen = parseInt((await env.AUTH_KV.get(key)) || '0', 10);
  if (seen >= max) return false;
  await env.AUTH_KV.put(key, String(seen + 1), { expirationTtl: ttl });
  return true;
}
const handleView = (h) => ({ username: h.username || null, findable: h.findable !== false, nextChangeAt: nextChangeAt(h) });
const unameUnauthorized = (env, req) => json({ error: 'Unauthorized' }, { status: 401 }, env, req);
const unameNoKv = (env, req) => json({ error: 'Usernames need the AUTH_KV binding' }, { status: 503 }, env, req);

async function handleUsernameGet(req, env) {
  const session = await requireAuth(req, env);
  if (!session || !session.email) return unameUnauthorized(env, req);
  if (!env.AUTH_KV) return unameNoKv(env, req);
  return json(handleView(await loadHandle(env, session.email)), {}, env, req);
}

async function handleUsernameCheck(req, env) {
  const session = await requireAuth(req, env);
  if (!session || !session.email) return unameUnauthorized(env, req);
  if (!env.AUTH_KV) return unameNoKv(env, req);
  const name = (new URL(req.url).searchParams.get('name') || '').trim().replace(/^@/, '');
  const problem = usernameProblem(name);
  if (problem) return json({ ok: false, reason: problem }, {}, env, req);
  const idx = await readUnameIndex(env, name);
  if (!unameFreeFor(idx, normalizeEmail(session.email))) return json({ ok: false, reason: 'That username is taken.' }, {}, env, req);
  return json({ ok: true }, {}, env, req);
}

async function handleUsernameSet(req, env) {
  const session = await requireAuth(req, env);
  if (!session || !session.email) return unameUnauthorized(env, req);
  if (!env.AUTH_KV) return unameNoKv(env, req);
  let body;
  try { body = await req.json(); } catch (e) { return json({ error: 'Invalid JSON' }, { status: 400 }, env, req); }
  const email = normalizeEmail(session.email);
  const h = await loadHandle(env, email);
  const wanted = typeof (body && body.username) === 'string' ? body.username.trim().replace(/^@/, '') : '';
  const current = h.username || '';
  const now = new Date().toISOString();

  // The same name in different capitals is a correction, not a change.
  if (wanted && current && wanted.toLowerCase() === current.toLowerCase()) {
    const problem = usernameProblem(wanted);
    if (problem) return json({ error: problem, field: 'username' }, { status: 400 }, env, req);
    const next = { ...h, username: wanted };
    await env.AUTH_KV.put(HANDLE_KEY(email), JSON.stringify(next));
    return json(handleView(next), {}, env, req);
  }
  if (!wanted && !current) return json(handleView(h), {}, env, req);

  // Picking the first one is free; after that, one change per window, and
  // giving a name up counts as a change.
  if (current) {
    const wait = nextChangeAt(h);
    if (wait) {
      return json({ error: `You can change your username again on ${wait.slice(0, 10)}.`, code: 'too_soon', nextChangeAt: wait },
        { status: 429 }, env, req);
    }
  }
  if (wanted) {
    const problem = usernameProblem(wanted);
    if (problem) return json({ error: problem, field: 'username' }, { status: 400 }, env, req);
    const idx = await readUnameIndex(env, wanted);
    if (!unameFreeFor(idx, email)) return json({ error: 'That username is taken.', field: 'username', code: 'taken' }, { status: 409 }, env, req);
    await env.AUTH_KV.put(UNAME_KEY(wanted), JSON.stringify({ email }));
  }
  if (current) await holdUsername(env, current, email);
  const next = { ...h, username: wanted || null, setAt: h.setAt || now, changedAt: current ? now : h.changedAt };
  await env.AUTH_KV.put(HANDLE_KEY(email), JSON.stringify(next));
  return json(handleView(next), {}, env, req);
}

async function handleUsernameFindable(req, env) {
  const session = await requireAuth(req, env);
  if (!session || !session.email) return unameUnauthorized(env, req);
  if (!env.AUTH_KV) return unameNoKv(env, req);
  let body;
  try { body = await req.json(); } catch (e) { return json({ error: 'Invalid JSON' }, { status: 400 }, env, req); }
  const h = await loadHandle(env, session.email);
  const next = { ...h, findable: !!(body && body.findable) };
  await env.AUTH_KV.put(HANDLE_KEY(session.email), JSON.stringify(next));
  return json(handleView(next), {}, env, req);
}

// The beginning of a username in, up to ten people out: their username and
// the name on their profile. Signed in only, and counted, so it is a way to
// find a person and not a way to list everyone.
async function handleUserSearch(req, env) {
  const session = await requireAuth(req, env);
  if (!session || !session.email) return unameUnauthorized(env, req);
  if (!env.AUTH_KV) return unameNoKv(env, req);
  const q = String(new URL(req.url).searchParams.get('q') || '').trim().replace(/^@/, '').toLowerCase();
  if (q.length < 2 || !/^[a-z0-9_.]+$/.test(q)) return json({ results: [] }, {}, env, req);
  if (!await countAndLimit(env, 'usrl:' + normalizeEmail(session.email), USERNAME_SEARCH_PER_HOUR, 3600)) {
    return json({ error: 'That is a lot of searching. Try again in a while.' }, { status: 429 }, env, req);
  }
  const listed = await env.AUTH_KV.list({ prefix: UNAME_KEY(q), limit: 40 });
  const results = [];
  for (const k of listed.keys) {
    if (results.length >= 10) break;
    const idx = await readUnameIndex(env, k.name.slice('uname:'.length));
    if (!idx || idx.held || !idx.email) continue;
    const h = await loadHandle(env, idx.email);
    if (!h.username || h.findable === false) continue;
    results.push({ username: h.username, displayName: profileName(await loadProfile(env, idx.email)) || '' });
  }
  return json({ results }, {}, env, req);
}

// A findable username to the address behind it, for the worker's own use.
// Never sent back to a page.
async function emailForUsername(env, name) {
  const clean = String(name || '').trim().replace(/^@/, '');
  if (!/^[A-Za-z0-9_.]{3,20}$/.test(clean)) return null;
  const idx = await readUnameIndex(env, clean);
  if (!idx || idx.held || !idx.email) return null;
  const h = await loadHandle(env, idx.email);
  if (!h.username || h.findable === false) return null;
  return normalizeEmail(idx.email);
}

// ---------- public racer profiles ----------
// The profile page, made public by the racer's choice, at an address built on
// their username. Off until switched on. Kept apart from everything else
// under pub:<email>:
//   { public, indexable, races: { <slug or manual id>: { hide, report, fuel } } }
// The public answer is a second, narrower reading of the same data the
// private page gets: listed public races and races entered by hand, never a
// private or unlisted race, and of each leg only its times unless the racer
// chose to show that race's fuel. Notes, issues, meds and gear never leave.
const PUB_KEY = (email) => 'pub:' + normalizeEmail(email);
const PUB_CACHE = (name) => `https://cache.sendoff.invalid/public-profile/${String(name).toLowerCase()}`;
const PUB_CACHE_SECONDS = 60;
const PUB_DEFAULT_FUEL = ['calories', 'fluidOz', 'sodiumMg'];

async function loadPub(env, email) {
  const raw = await env.AUTH_KV.get(PUB_KEY(email));
  let p = null;
  try { p = raw ? JSON.parse(raw) : null; } catch (e) { p = null; }
  return { public: false, indexable: false, races: {}, ...(p || {}) };
}
const pubRaceKey = (k) => typeof k === 'string' && /^[A-Za-z0-9._-]{1,120}$/.test(k);

async function handlePublicProfileSettingsGet(req, env) {
  const session = await requireAuth(req, env);
  if (!session || !session.email) return json({ error: 'Unauthorized' }, { status: 401 }, env, req);
  if (!env.AUTH_KV) return json({ error: 'Profiles need the AUTH_KV binding' }, { status: 503 }, env, req);
  const p = await loadPub(env, session.email);
  const h = await loadHandle(env, session.email);
  return json({ ...p, username: h.username || null }, {}, env, req);
}

async function handlePublicProfileSettingsSave(req, env) {
  const session = await requireAuth(req, env);
  if (!session || !session.email) return json({ error: 'Unauthorized' }, { status: 401 }, env, req);
  if (!env.AUTH_KV) return json({ error: 'Profiles need the AUTH_KV binding' }, { status: 503 }, env, req);
  let body;
  try { body = await req.json(); } catch (e) { return json({ error: 'Invalid JSON' }, { status: 400 }, env, req); }
  const email = normalizeEmail(session.email);
  const p = await loadPub(env, email);
  const h = await loadHandle(env, email);
  if (body && typeof body.public === 'boolean') {
    if (body.public && !h.username) {
      return json({ error: 'Pick a username first: it is the address of your public profile.', code: 'no_username' }, { status: 400 }, env, req);
    }
    p.public = body.public;
  }
  if (body && typeof body.indexable === 'boolean') p.indexable = body.indexable;
  if (body && body.race && pubRaceKey(body.race.key)) {
    const cur = p.races[body.race.key] || {};
    for (const f of ['hide', 'report', 'fuel']) if (typeof body.race[f] === 'boolean') cur[f] = body.race[f];
    p.races[body.race.key] = cur;
    // Nothing left to say about a race at the defaults.
    if (!cur.hide && !cur.report && !cur.fuel) delete p.races[body.race.key];
  }
  await env.AUTH_KV.put(PUB_KEY(email), JSON.stringify(p));
  // Switching it off takes it down now, not when a cache runs out.
  if (h.username) { try { await caches.default.delete(PUB_CACHE(h.username)); } catch (e) {} }
  return json({ ...p, username: h.username || null }, {}, env, req);
}

const PUB_NOT_FOUND = (env, req) => json({ error: 'Not found' }, { status: 404 }, env, req);

// Unauthenticated. The same 404, word for word, for a username nobody has and
// a profile that is not public, so the address cannot be used to ask whether
// somebody has an account.
async function handlePublicProfile(req, env) {
  if (!env.AUTH_KV) return PUB_NOT_FOUND(env, req);
  const name = String(new URL(req.url).searchParams.get('u') || '').trim().replace(/^@/, '');
  if (!/^[A-Za-z0-9_.]{3,20}$/.test(name)) return PUB_NOT_FOUND(env, req);
  const cacheKey = PUB_CACHE(name);
  try {
    const hit = await caches.default.match(cacheKey);
    if (hit) return json(await hit.json(), {}, env, req);
  } catch (e) {}
  const idx = await readUnameIndex(env, name);
  if (!idx || idx.held || !idx.email) return PUB_NOT_FOUND(env, req);
  const email = normalizeEmail(idx.email);
  const [p, h] = [await loadPub(env, email), await loadHandle(env, email)];
  if (!p.public || !h.username) return PUB_NOT_FOUND(env, req);
  const prof = await loadProfile(env, email);
  const results = await loadResults(env, email);
  const opt = (key) => p.races[key] || {};

  const entered = (e, key) => {
    if (!e) return null;
    const out = {};
    for (const k of ['officialSec', 'dnf', 'dnfWhere', 'resultsUrl', 'ageGroup', ...RESULT_PLACES]) if (e[k] != null) out[k] = e[k];
    if (opt(key).report) { if (e.report) out.report = e.report; if (e.changeNext) out.changeNext = e.changeNext; }
    return out;
  };

  const races = [];
  for (const slug of ((await listRaceSlugs(env)) || [])) {
    if (opt(slug).hide) continue;
    let cfg = null;
    try { cfg = await loadRaceConfigNow(env, slug); } catch (e) { continue; }
    // Listed public races only: a private race is never shown, not even as a
    // count, and an unlisted one was taken off the hub on purpose.
    if (!cfg || cfg.visibility !== 'public') continue;
    const mine = (cfg.runners || []).find(r => r && normalizeEmail(r.email) === email);
    if (!mine) continue;
    // Linked is something anybody who can write the race can do to an
    // address. It goes on this person's public page only once they have
    // joined the race themselves; their own results page lists it either way.
    if (!hasJoined(cfg, email)) continue;
    const data = await loadRaceDataNow(env, slug);
    const fuelOn = !!opt(slug).fuel;
    const fuelKeys = Array.isArray(cfg.fuelMetrics) ? cfg.fuelMetrics.map(m => m && m.key).filter(Boolean) : PUB_DEFAULT_FUEL;
    const legs = ((((data && data.runners) || []).find(r => r && r.id === mine.id) || {}).legs || []).map(l => {
      const o = { index: l.index };
      if (l.startTime) o.startTime = l.startTime;
      if (l.endTime) o.endTime = l.endTime;
      if (fuelOn) for (const k of fuelKeys) if (l[k] != null && Number.isFinite(+l[k])) o[k] = +l[k];
      return o;
    });
    races.push({
      slug,
      config: {
        name: cfg.name, location: cfg.location, startTime: cfg.startTime, activity: cfg.activity,
        courseType: cfg.courseType, course: cfg.course, cutoffs: cfg.cutoffs, units: cfg.units,
        fuelMetrics: fuelOn ? cfg.fuelMetrics : [],
        runners: [{ id: mine.id, name: mine.name }]
      },
      runner: { id: mine.id, legs },
      entered: entered(results.bySlug[slug], slug),
      fuel: fuelOn
    });
  }
  const manual = (results.manual || []).filter(m => m && m.id && !opt(m.id).hide).map(m => {
    const o = entered(m, m.id);
    for (const k of ['id', 'name', 'date', 'location', 'activity', 'distanceMi', 'climbFt']) if (m[k] != null) o[k] = m[k];
    return o;
  });
  const body = { username: h.username, name: profileName(prof) || h.username, indexable: !!p.indexable, races, manual };
  try {
    await caches.default.put(cacheKey, new Response(JSON.stringify(body), {
      headers: { 'Content-Type': 'application/json', 'Cache-Control': `max-age=${PUB_CACHE_SECONDS}` } }));
  } catch (e) {}
  return json(body, {}, env, req);
}

// Changes the signed-in user's password. The new hash is written to KV, which
// lookupUser checks before USERS, so this works for env-var users too.
async function handleChangePassword(req, env) {
  const session = await requireAuth(req, env);
  if (!session || !session.email) return json({ error: 'Unauthorized' }, { status: 401 }, env, req);
  if (!env.AUTH_KV) return json({ error: 'Password changes require AUTH_KV KV namespace binding' }, { status: 503 }, env, req);
  let body;
  try { body = await req.json(); }
  catch (e) { return json({ error: 'Invalid JSON' }, { status: 400 }, env, req); }
  const { currentPassword, newPassword } = body || {};
  if (!currentPassword || !newPassword) {
    return json({ error: 'currentPassword and newPassword required' }, { status: 400 }, env, req);
  }
  if (newPassword.length < 8) {
    return json({ error: 'New password must be at least 8 characters' }, { status: 400 }, env, req);
  }
  const user = await lookupUser(env, session.email);
  if (!user) return json({ error: 'Account not found' }, { status: 404 }, env, req);
  const ok = await verifyPassword(currentPassword, user.hash, user.salt, user.iterations);
  if (!ok) return json({ error: 'Current password is incorrect' }, { status: 401 }, env, req);
  const { hash, salt, iterations } = await hashPassword(newPassword);
  // The epoch goes up with the password, in the same write, so every session
  // signed before this moment ends: that is the point of changing a password
  // somebody else may have. It ends this one too, so a new token comes back
  // for the page to carry on with.
  const sessionEpoch = (user.sessionEpoch || 0) + 1;
  await putUserRecord(env, session.email, {
    hash, salt, iterations, sessionEpoch, updatedAt: new Date().toISOString()
  });
  rememberSessionEpoch(session.email, sessionEpoch);
  const email = normalizeEmail(session.email);
  const exp = Date.now() + SESSION_HOURS * 3600 * 1000;
  const token = await signJwt({ sub: email, email, role: user.role, ep: sessionEpoch, exp }, env.JWT_SECRET);
  return json({ ok: true, token, email, username: email, role: user.role, expiresAt: exp }, {}, env, req);
}

// Admin-only: mint a one-time password-reset link for a locked-out user.
async function handleResetLink(req, env) {
  const session = await requireAuth(req, env);
  if (!session || !session.email) return json({ error: 'Unauthorized' }, { status: 401 }, env, req);
  if (session.role !== 'admin') return json({ error: 'Admins only' }, { status: 403 }, env, req);
  if (!env.AUTH_KV) return json({ error: 'Password resets require AUTH_KV KV namespace binding' }, { status: 503 }, env, req);
  let body;
  try { body = await req.json(); }
  catch (e) { return json({ error: 'Invalid JSON' }, { status: 400 }, env, req); }
  const email = normalizeEmail(body && body.email);
  if (!email) return json({ error: 'email required' }, { status: 400 }, env, req);
  const user = await lookupUser(env, email);
  if (!user) return json({ error: 'No account with that email' }, { status: 404 }, env, req);

  const token = randomToken(24);
  const expiresAt = Date.now() + RESET_TTL_DAYS * 24 * 3600 * 1000;
  await env.AUTH_KV.put('reset:' + token, JSON.stringify({
    email, createdBy: session.email, createdAt: new Date().toISOString(), expiresAt
  }), { expiration: Math.floor(expiresAt / 1000) });

  const base = publicBaseUrl(env, req);
  const url = (base ? base : '') + `/reset?reset=${encodeURIComponent(token)}`;

  const mail = resetMail(env, url, RESET_TTL_DAYS);
  let emailed = false, emailError = null;
  if (body && body.send) {
    const err = await sendMail(env, { to: email, from: mailFrom(env, 'reset'), ...mail });
    if (err) emailError = err; else emailed = true;
  }
  return json({ token, url, email, expiresAt, emailed, emailError, mail }, {}, env, req);
}

// Public: metadata for a reset link, so reset.html can show the email.
async function handleResetInfo(req, env) {
  if (!env.AUTH_KV) return json({ error: 'Password resets require AUTH_KV KV namespace binding' }, { status: 503 }, env, req);
  const url = new URL(req.url);
  const token = url.searchParams.get('token');
  if (!token) return json({ error: 'Missing token' }, { status: 400 }, env, req);
  const raw = await env.AUTH_KV.get('reset:' + token);
  if (!raw) return json({ error: 'Reset link not found or expired' }, { status: 404 }, env, req);
  let rec;
  try { rec = JSON.parse(raw); }
  catch (e) { return json({ error: 'Corrupt reset token' }, { status: 500 }, env, req); }
  if (rec.expiresAt && rec.expiresAt < Date.now()) {
    return json({ error: 'Reset link expired' }, { status: 410 }, env, req);
  }
  return json({ email: rec.email, expiresAt: rec.expiresAt }, {}, env, req);
}

// Public: redeem a reset link: set a new password and return a session.
async function handleResetPassword(req, env) {
  if (!env.AUTH_KV) return json({ error: 'Password resets require AUTH_KV KV namespace binding' }, { status: 503 }, env, req);
  let body;
  try { body = await req.json(); }
  catch (e) { return json({ error: 'Invalid JSON' }, { status: 400 }, env, req); }
  const { token, newPassword } = body || {};
  if (!token || !newPassword) return json({ error: 'token and newPassword required' }, { status: 400 }, env, req);
  if (newPassword.length < 8) return json({ error: 'New password must be at least 8 characters' }, { status: 400 }, env, req);
  const raw = await env.AUTH_KV.get('reset:' + token);
  if (!raw) return json({ error: 'Reset link not found or expired' }, { status: 404 }, env, req);
  let rec;
  try { rec = JSON.parse(raw); }
  catch (e) { return json({ error: 'Corrupt reset token' }, { status: 500 }, env, req); }
  if (rec.expiresAt && rec.expiresAt < Date.now()) {
    await env.AUTH_KV.delete('reset:' + token);
    return json({ error: 'Reset link expired' }, { status: 410 }, env, req);
  }
  const existing = await lookupUser(env, rec.email);
  const role = existing ? existing.role : 'crew';
  const { hash, salt, iterations } = await hashPassword(newPassword);
  // A reset ends every session the account had, as a change does: a reset is
  // what somebody asks for when they think another person can get in.
  const sessionEpoch = ((existing && existing.sessionEpoch) || 0) + 1;
  await putUserRecord(env, rec.email, {
    hash, salt, iterations, role, sessionEpoch, updatedAt: new Date().toISOString()
  });
  rememberSessionEpoch(rec.email, sessionEpoch);
  await env.AUTH_KV.delete('reset:' + token);

  const exp = Date.now() + SESSION_HOURS * 3600 * 1000;
  const sessionToken = await signJwt({ sub: rec.email, email: rec.email, role, ep: sessionEpoch, exp }, env.JWT_SECRET);
  return json({ token: sessionToken, email: rec.email, username: rec.email, role, expiresAt: exp }, {}, env, req);
}

// Admin-only: mint a hub account-invite link (not tied to any race). The
// recipient signs up and can then create their own races.
async function handleAccountInvite(req, env) {
  const session = await requireAuth(req, env);
  if (!session || !session.email) return json({ error: 'Unauthorized' }, { status: 401 }, env, req);
  if (session.role !== 'admin') return json({ error: 'Admins only' }, { status: 403 }, env, req);
  if (!env.AUTH_KV) return json({ error: 'Account invites require AUTH_KV KV namespace binding' }, { status: 503 }, env, req);
  let body;
  try { body = await req.json(); }
  catch (e) { return json({ error: 'Invalid JSON' }, { status: 400 }, env, req); }
  const email = normalizeEmail(body && body.email);
  if (!email) return json({ error: 'email required' }, { status: 400 }, env, req);
  // Who it is for, as the admin knows them: the greeting in the mail, and the
  // name beside the address in Pending account invites. Optional.
  const name = clip(body && body.name, 80);
  if (await lookupUser(env, email)) {
    return json({ error: 'An account with that email already exists' }, { status: 409 }, env, req);
  }
  const token = randomToken(24);
  const expiresAt = Date.now() + INVITE_TTL_DAYS * 24 * 3600 * 1000;
  await env.AUTH_KV.put('acct:' + token, JSON.stringify({
    email, name: name || null, createdBy: session.email, createdAt: new Date().toISOString(), expiresAt
  }), { expiration: Math.floor(expiresAt / 1000) });
  const base = publicBaseUrl(env, req);
  const url = (base ? base : '') + `/signup?account=${encodeURIComponent(token)}`;

  // The link is returned either way. Mail is the convenience, not the record:
  // if it fails the admin still has something to paste into their own client,
  // and is told plainly that it did not go.
  // The rendered message goes back with the link. Sending it by hand is the
  // normal path right now, and building it a second time in the admin page is
  // how the two would drift into saying different things.
  const mail = inviteMail(env, url, INVITE_TTL_DAYS, name);
  let emailed = false, emailError = null;
  if (body && body.send) {
    const err = await sendMail(env, { to: email, from: mailFrom(env, 'invite'), ...mail });
    if (err) emailError = err; else emailed = true;
  }
  return json({ token, url, email, name: name || null, expiresAt, emailed, emailError, mail }, {}, env, req);
}

// Public: metadata for an account-invite link.
async function handleAccountInviteInfo(req, env) {
  if (!env.AUTH_KV) return json({ error: 'Account invites require AUTH_KV KV namespace binding' }, { status: 503 }, env, req);
  const url = new URL(req.url);
  const token = url.searchParams.get('token');
  if (!token) return json({ error: 'Missing token' }, { status: 400 }, env, req);
  const raw = await env.AUTH_KV.get('acct:' + token);
  if (!raw) return json({ error: 'Account invite not found or expired' }, { status: 404 }, env, req);
  let rec;
  try { rec = JSON.parse(raw); }
  catch (e) { return json({ error: 'Corrupt account invite' }, { status: 500 }, env, req); }
  if (rec.expiresAt && rec.expiresAt < Date.now()) {
    return json({ error: 'Account invite expired' }, { status: 410 }, env, req);
  }
  return json({ email: rec.email }, {}, env, req);
}

// Public: redeem an account invite: create the account, return a session.
async function handleAcceptAccountInvite(req, env) {
  if (!env.AUTH_KV) return json({ error: 'Account invites require AUTH_KV KV namespace binding' }, { status: 503 }, env, req);
  let body;
  try { body = await req.json(); }
  catch (e) { return json({ error: 'Invalid JSON' }, { status: 400 }, env, req); }
  const { token, password } = body || {};
  if (!token || !password) return json({ error: 'token and password required' }, { status: 400 }, env, req);
  if (password.length < 8) return json({ error: 'Password must be at least 8 characters' }, { status: 400 }, env, req);
  const raw = await env.AUTH_KV.get('acct:' + token);
  if (!raw) return json({ error: 'Account invite not found or expired' }, { status: 404 }, env, req);
  let rec;
  try { rec = JSON.parse(raw); }
  catch (e) { return json({ error: 'Corrupt account invite' }, { status: 500 }, env, req); }
  if (rec.expiresAt && rec.expiresAt < Date.now()) {
    await env.AUTH_KV.delete('acct:' + token);
    return json({ error: 'Account invite expired' }, { status: 410 }, env, req);
  }
  if (await lookupUser(env, rec.email)) {
    await env.AUTH_KV.delete('acct:' + token);
    return json({ error: 'An account with that email already exists: just sign in.' }, { status: 409 }, env, req);
  }
  try { await createUserInKv(env, rec.email, password, 'crew'); }
  catch (err) { return json({ error: err.message || 'Could not create account' }, { status: 500 }, env, req); }
  // The name the invite was written out to follows them onto the account, so
  // the accounts list still says who they are once the invite is gone.
  if (rec.name) { try { await env.AUTH_KV.put('acctname:' + normalizeEmail(rec.email), clip(rec.name, 80)); } catch (e) {} }
  await env.AUTH_KV.delete('acct:' + token);
  const exp = Date.now() + SESSION_HOURS * 3600 * 1000;
  const sessionToken = await signJwt({ sub: rec.email, email: rec.email, role: 'crew', ep: 0, exp }, env.JWT_SECRET);
  return json({
    token: sessionToken, email: rec.email, username: rec.email,
    role: 'crew', expiresAt: exp, accountCreated: true
  }, {}, env, req);
}

// Admin-only: list hub accounts (USERS env + KV) and pending account invites.
// What the signed-in account may do. The UI reads this to decide which
// controls to draw; it is never what the gate reads. Every enforcement point
// above looks the plan up again, so a client holding a stale or edited copy of
// this gains nothing.
async function handleEntitlements(req, env) {
  const session = await requireAuth(req, env);
  if (!session || !session.email) return json({ error: 'Unauthorized' }, { status: 401 }, env, req);
  const user = await lookupUser(env, session.email);
  return json(entitlementsFor(user), {}, env, req);
}

// Admin-only: move an account between plans. This exists before billing does,
// because the only way to see what a free account sees is to have one.
// Admin-only: the admin's own name for an account, for the accounts list. Not
// the person's profile, which is theirs alone to write: this is a label kept
// beside the account, like the name on an invite. Blank clears it.
async function handleAccountName(req, env) {
  const session = await requireAuth(req, env);
  if (!session || !session.email) return json({ error: 'Unauthorized' }, { status: 401 }, env, req);
  if (session.role !== 'admin') return json({ error: 'Admins only' }, { status: 403 }, env, req);
  if (!env.AUTH_KV) return json({ error: 'Names require AUTH_KV KV namespace binding' }, { status: 503 }, env, req);
  let body;
  try { body = await req.json(); }
  catch (e) { return json({ error: 'Invalid JSON' }, { status: 400 }, env, req); }
  const email = normalizeEmail(body && body.email);
  if (!email) return json({ error: 'email required' }, { status: 400 }, env, req);
  if (!(await lookupUser(env, email))) return json({ error: 'Account not found' }, { status: 404 }, env, req);
  const name = clip(body && body.name, 80);
  if (name) await env.AUTH_KV.put('acctname:' + email, name);
  else await env.AUTH_KV.delete('acctname:' + email);
  return json({ ok: true, email, name }, {}, env, req);
}

async function handleAccountPlan(req, env) {
  const session = await requireAuth(req, env);
  if (!session || !session.email) return json({ error: 'Unauthorized' }, { status: 401 }, env, req);
  if (session.role !== 'admin') return json({ error: 'Admins only' }, { status: 403 }, env, req);
  if (!env.AUTH_KV) return json({ error: 'Plans require AUTH_KV KV namespace binding' }, { status: 503 }, env, req);

  let body;
  try { body = await req.json(); }
  catch (e) { return json({ error: 'Invalid JSON' }, { status: 400 }, env, req); }
  const email = normalizeEmail(body && body.email);
  const plan = body && body.plan;
  if (!email || !PLANS[plan]) {
    return json({ error: `email and plan (${Object.keys(PLANS).join('|')}) required` }, { status: 400 }, env, req);
  }
  const existing = await lookupUser(env, email);
  if (!existing) return json({ error: 'Account not found' }, { status: 404 }, env, req);
  if (existing.source === 'env') {
    return json({ error: 'This account is in the USERS list and has no stored record to change.' }, { status: 400 }, env, req);
  }
  // earlyAccess is a promise made to a person, not a property of a plan, so
  // moving somebody to free does not quietly take it away. It is settable on
  // its own, which is the only way to see a genuinely capped free account.
  const changes = { plan, updatedAt: new Date().toISOString() };
  if (typeof body.earlyAccess === 'boolean') changes.earlyAccess = body.earlyAccess;
  const next = await putUserRecord(env, email, changes);
  return json({ ok: true, email, entitlements: entitlementsFor(next) }, {}, env, req);
}

// Admin-only: what the access list holds for every race, and what the config
// file still says. Exists because the roster is about to be deleted from those
// files, and "the migration probably ran" is not a thing to act on when being
// wrong locks a crew out of a race.
async function handleAclStatus(req, env) {
  const session = await requireAuth(req, env);
  if (!session || !session.email) return json({ error: 'Unauthorized' }, { status: 401 }, env, req);
  if (session.role !== 'admin') return json({ error: 'Admins only' }, { status: 403 }, env, req);
  if (!env.AUTH_KV) return json({ error: 'No AUTH_KV bound' }, { status: 503 }, env, req);

  const slugs = await listRaceSlugs(env);
  if (!slugs) return json({ error: 'Could not list races' }, { status: 502 }, env, req);

  const rows = [];
  for (const slug of slugs) {
    const stored = await readAcl(env, slug);
    let file = null;
    try {
      const r = await githubGetJson(env, `races/${slug}/config.json`);
      if (!r.missing) file = aclFromConfig(r.data);
    } catch (e) { /* reported as null below */ }
    rows.push({
      slug,
      inKv: !!stored,
      kv: stored ? {
        createdBy: !!stored.createdBy,
        people: stored.people.length,
        runnerLinks: Object.keys(stored.runnerEmails || {}).length
      } : null,
      file: file ? {
        createdBy: !!file.createdBy,
        people: file.people.length,
        runnerLinks: Object.keys(file.runnerEmails || {}).length
      } : null,
      // The only thing that matters before the files are stripped.
      safeToStrip: !!(stored && stored.createdBy)
    });
  }
  return json({ races: rows, safeToStripAll: rows.every(r => r.safeToStrip) }, {}, env, req);
}

// ---------- the D1 mirror, seen and seeded ----------
// Nothing reads D1 yet. These two are how the mirror gets checked and how the
// races that predate it get in, and they are admin-only and separate on
// purpose: the same mistake as last time (deleting first and hoping) would
// here mean flipping reads to a database that is missing a race.

// How many legs a data.json holds, counted the same way the mirror counts them.
function legCountOf(data) {
  let n = 0;
  for (const runner of ((data && data.runners) || [])) {
    if (!runner || !runner.id) continue;
    for (const leg of (runner.legs || [])) if (leg && leg.index != null) n++;
  }
  return n;
}

// Admin-only: what the worker can do with mail right now.
//
// Exists so the admin page stops guessing. It carried a hardcoded
// AUTO_SEND_MAIL = false with a comment explaining that Email Routing cannot
// reach a stranger, which was true and had to be edited and redeployed by hand
// the day that stopped being true. Asking means adding the Resend secret is
// the whole of the change: the next page load offers to send.
//
// Says what is configured, never the key itself. "resend" is a fact about this
// deployment that an admin already has every other way of learning.
async function handleMailStatus(req, env) {
  const session = await requireAuth(req, env);
  if (!session || !session.email) return json({ error: 'Unauthorized' }, { status: 401 }, env, req);
  if (session.role !== 'admin') return json({ error: 'Admins only' }, { status: 403 }, env, req);
  const transport = mailTransport(env);
  return json({
    transport,
    // The question the page actually has, answered rather than implied: the
    // routing binding can send, just never to anybody who has not verified
    // themselves with Cloudflare first, which for an invite is everybody.
    canSendToAnyone: transport === 'resend',
    from: { invite: env.NOTIFY_FROM || null, info: env.INFO_FROM || env.NOTIFY_FROM || null },
    // Whether the operator gets told when somebody asks for an invite. Blank
    // is not an error, it just means nobody is notified.
    notifies: !!env.NOTIFY_EMAIL
  }, {}, env, req);
}

async function handleD1Status(req, env) {
  const session = await requireAuth(req, env);
  if (!session || !session.email) return json({ error: 'Unauthorized' }, { status: 401 }, env, req);
  if (session.role !== 'admin') return json({ error: 'Admins only' }, { status: 403 }, env, req);
  if (!env.DB) return json({ error: 'No DB bound' }, { status: 503 }, env, req);

  const slugs = await listRaceSlugs(env);
  if (!slugs) return json({ error: 'Could not list races' }, { status: 502 }, env, req);

  // Asked once, before anything per race. A database with no tables in it
  // answers every count with an error, and reporting that four times as "this
  // race has no legs" would read as an empty mirror rather than a broken one.
  let dbError = null;
  try {
    await env.DB.prepare('SELECT count(*) AS c FROM races').all();
    await env.DB.prepare('SELECT count(*) AS c FROM race_people').all();
    await env.DB.prepare('SELECT count(*) AS c FROM legs').all();
  } catch (e) {
    dbError = e && e.message ? e.message : String(e);
    return json({ races: [], allMatch: false, dbError,
      hint: 'The tables are missing. Check the "Apply D1 migrations" step of the ' +
            'last worker deploy: it is allowed to fail without failing the build.' },
      {}, env, req);
  }

  const rows = [];
  for (const slug of slugs) {
    let race = null, people = 0, legs = 0, gitLegs = null, note = null;
    try {
      race = (await env.DB.prepare(
        `SELECT slug, name, created_by, config_sha, data_sha,
                config IS NOT NULL AND config != '{}' AS has_config,
                data   IS NOT NULL AND data   != '{}' AS has_data
         FROM races WHERE slug = ?`).bind(slug).all()).results[0] || null;
      people = (await env.DB.prepare(
        'SELECT count(*) AS c FROM race_people WHERE slug = ?').bind(slug).all()).results[0].c;
      legs = (await env.DB.prepare(
        'SELECT count(*) AS c FROM legs WHERE slug = ?').bind(slug).all()).results[0].c;
    } catch (e) { note = e && e.message ? e.message : String(e); }
    try {
      const r = await githubGetJson(env, `races/${slug}/data.json`);
      gitLegs = r.missing ? 0 : legCountOf(r.data);
    } catch (e) { /* left null: unknown rather than zero */ }
    const acl = await readAcl(env, slug);
    rows.push({
      slug,
      inD1: !!race,
      name: race ? race.name : null,
      // The mirror takes the creator from KV, so a blank one here means the
      // row was seeded by a data write that arrived before its config.
      createdBy: !!(race && race.created_by),
      people,
      kvPeople: acl ? acl.people.length : null,
      legs,
      gitLegs,
      // Whether a read would actually be served from here, rather than quietly
      // falling through to git. A row can match the files and still not be
      // servable: it needs the document and the sha that goes with it, and the
      // rows written before the mirror stored either have neither.
      servable: !!(race && race.has_config && race.config_sha &&
                   race.has_data && race.data_sha),
      matches: !!race && !!(race && race.created_by) &&
               (gitLegs === null || legs === gitLegs) &&
               (!acl || people === acl.people.length),
      note
    });
  }
  return json({ races: rows, allMatch: rows.every(r => r.matches),
                allServable: rows.every(r => r.servable),
                readingFromD1: d1Enabled(env), dbError: null }, {}, env, req);
}

// Replays every race through the same mirror the live writes use, rather than
// through a second copy of the SQL that could disagree with it.
//
// Fills gaps and never overwrites. It was written when git held every race and
// D1 was the copy, so it upserted git over whatever D1 had. D1 is the
// authority now and git holds at most the archive of a finished public race,
// so the same upsert could replace a correction filed after the finish with
// the older archive. A file D1 already serves is left alone, which also makes
// running it twice the same as running it once.
async function handleD1Backfill(req, env) {
  const session = await requireAuth(req, env);
  if (!session || !session.email) return json({ error: 'Unauthorized' }, { status: 401 }, env, req);
  if (session.role !== 'admin') return json({ error: 'Admins only' }, { status: 403 }, env, req);
  if (!env.DB) return json({ error: 'No DB bound' }, { status: 503 }, env, req);

  const slugs = await listRaceSlugs(env);
  if (!slugs) return json({ error: 'Could not list races' }, { status: 502 }, env, req);

  const rows = [];
  for (const slug of slugs) {
    const row = { slug };
    // Config first: a legs row references its race.
    for (const file of ['config.json', 'data.json']) {
      const path = `races/${slug}/${file}`;
      const col = file === 'config.json' ? 'config' : 'data';
      try {
        const have = (await env.DB.prepare(
          'SELECT config, config_sha, data, data_sha FROM races WHERE slug = ?').bind(slug).all()).results[0];
        if (have && have[col] && have[col] !== '{}' && have[col + '_sha']) {
          row[file] = { skipped: 'already in the database' };
          continue;
        }
      } catch (e) { row[file] = { error: e && e.message ? e.message : String(e) }; continue; }
      let r;
      try { r = await githubGetJson(env, path); }
      catch (e) { row[file] = { error: e && e.message ? e.message : String(e) }; continue; }
      if (r.missing) { row[file] = { skipped: 'not in the repository' }; continue; }
      // No actor: git knows who last wrote the file, but not who pressed
      // each individual split, and inventing one would be worse than a blank.
      row[file] = await mirrorToD1(env, path, r.text, null, r.sha);
    }
    rows.push(row);
  }
  const failed = rows.filter(r => (r['config.json'] && r['config.json'].error) ||
                                  (r['data.json'] && r['data.json'].error));
  // One reason, not four copies of it: a missing table fails every race
  // identically, and the reason is the only part worth reading.
  const why = failed.length
    ? ((failed[0]['config.json'] && failed[0]['config.json'].error) ||
       (failed[0]['data.json'] && failed[0]['data.json'].error))
    : null;
  return json({ races: rows, ok: failed.length === 0,
                failed: failed.map(r => r.slug), why }, {}, env, req);
}

async function handleAccounts(req, env) {
  const session = await requireAuth(req, env);
  if (!session || !session.email) return json({ error: 'Unauthorized' }, { status: 401 }, env, req);
  if (session.role !== 'admin') return json({ error: 'Admins only' }, { status: 403 }, env, req);

  const byEmail = new Map();
  const envEmails = new Set();
  let envUsers = [];
  try { envUsers = JSON.parse(env.USERS || '[]'); } catch (e) { envUsers = []; }
  for (const u of envUsers) {
    const email = normalizeEmail(u.email || u.username);
    if (email) {
      envEmails.add(email);
      byEmail.set(email, { email, role: u.role || 'crew', source: 'env',
                           plan: u.plan || DEFAULT_PLAN, earlyAccess: u.earlyAccess !== false });
    }
  }
  const pendingInvites = [];
  if (env.AUTH_KV) {
    const users = await env.AUTH_KV.list({ prefix: 'user:' });
    for (const k of users.keys) {
      const raw = await env.AUTH_KV.get(k.name);
      if (!raw) continue;
      try {
        const u = JSON.parse(raw);
        const email = normalizeEmail(u.email || k.name.slice(5));
        byEmail.set(email, { email, role: u.role || 'crew', source: 'kv',
                             plan: u.plan || DEFAULT_PLAN,
                             earlyAccess: u.earlyAccess !== false });
      } catch (e) {}
    }
    // Pending means "this person still has no account", which is the thing an
    // admin is actually reading this list to learn. It used to mean "a token
    // row still exists", and those are not the same, so an invite could sit
    // here as pending against somebody who had been using the hub for a week.
    //
    // Every path that accepts an invite does delete its own token, and always
    // has. What it cannot delete is somebody else's. An account is created by
    // two endpoints, and each clears only the key it was handed:
    //
    //   - accepting an account invite clears its acct: token
    //   - accepting a race invite clears its invite: token
    //
    // So anybody holding both, or holding two account invites because one was
    // generated twice, ends up with a leftover row naming somebody who has had
    // an account for a fortnight, and there is no button that makes it go.
    //
    // Chasing that by having each accept scan for the other's keys would mean
    // a KV list on the hot path of somebody signing up, to tidy a display. The
    // display can just be right instead.
    //
    // KV's list being eventually consistent is a separate thing and was
    // already handled: the get below returns null for a key that is gone, and
    // the loop skips it. That guard stays, because it is what makes a stale
    // listing harmless rather than a resurrection.
    //
    // The leftover token is harmless and is left to expire on its own rather
    // than cleaned up here: it carries a KV expiration, and accepting it once
    // an account exists already answers "just sign in". A listing endpoint
    // that quietly writes is a worse thing to have than a key that ages out.
    const invites = await env.AUTH_KV.list({ prefix: 'acct:' });
    for (const k of invites.keys) {
      const raw = await env.AUTH_KV.get(k.name);
      if (!raw) continue;
      try {
        const r = JSON.parse(raw);
        // byEmail holds every account this deployment has, from USERS and from
        // KV both, and is complete by this point.
        if (byEmail.has(normalizeEmail(r.email))) continue;
        pendingInvites.push({ token: k.name.slice(5), email: r.email, name: r.name || null,
          createdBy: r.createdBy || null, createdAt: r.createdAt || null, expiresAt: r.expiresAt || null });
      } catch (e) {}
    }
  }
  // Who each account belongs to, which an address only sometimes tells you.
  // A KV read per account, on an admin-only endpoint called once per page
  // load, for a hub whose accounts are counted in tens. If that stops being
  // true the fix is a name column on the account record rather than a fan-out
  // here, but inventing one before it is needed means two places to keep in
  // step with a profile somebody edits.
  //
  // Blank for anybody who has not filled their profile in. The page falls back
  // to the address, which is honest; a name guessed from an address is not.
  // An admin's own name for an account, set on this page or carried over
  // from the invite, wins over the profile: it is how the admin knows them,
  // and the profile is often blank. Their own profile is never written.
  // Their username too, if they picked one, whether or not they let people
  // find them by it: finding is about other users, and the admin already has
  // the address.
  const named = await Promise.all([...byEmail.values()].map(async (a) => {
    const profile = profileName(await loadProfile(env, a.email).catch(() => null));
    const adminName = env.AUTH_KV ? ((await env.AUTH_KV.get('acctname:' + a.email).catch(() => null)) || '') : '';
    const handle = env.AUTH_KV ? await loadHandle(env, a.email).catch(() => null) : null;
    return { ...a, name: adminName || profile, adminName, profileName: profile, username: (handle && handle.username) || null };
  }));

  // removable: the worker can delete a KV account; accounts baked into the
  // USERS env var can only be removed by re-running `wrangler secret put`.
  const accounts = named
    .map(a => ({ ...a, inEnv: envEmails.has(a.email), removable: !envEmails.has(a.email) }))
    .sort((a, b) => a.email.localeCompare(b.email));
  return json({ accounts, pendingInvites }, {}, env, req);
}

// Admin-only: delete a hub account (KV-stored accounts only).
// Everything kept per account, gone. The callers check first: who may ask,
// and that no paid subscription is still running (see billing.js).
async function wipeAccount(env, email, bill) {
  // Its sessions end with it (see currentSessionEpoch).
  let epoch = 0;
  try { const raw = await env.AUTH_KV.get('user:' + email); if (raw) epoch = +JSON.parse(raw).sessionEpoch || 0; } catch (e) {}
  await env.AUTH_KV.put('gone:' + email, String(epoch), { expirationTtl: 8 * 86400 });
  rememberSessionEpoch(email, Number.MAX_SAFE_INTEGER);
  if (bill) {
    await env.AUTH_KV.delete('billing:' + email);
    if (bill.customerId) await env.AUTH_KV.delete('stripecust:' + bill.customerId);
  }
  await env.AUTH_KV.delete('user:' + email);
  await env.AUTH_KV.delete('profile:' + email);
  await env.AUTH_KV.delete('acctname:' + email);
  // Everything else kept per account goes with it: the results and reports
  // from the profile page, and Google and Facebook sign-in links.
  await env.AUTH_KV.delete(RESULTS_KEY(email));
  await env.AUTH_KV.delete('glink:' + email);
  await env.AUTH_KV.delete('fblink:' + email);
  // The username goes with the account, and is kept back for a while so
  // nobody can take it straight away and be mistaken for them.
  const gone = await loadHandle(env, email);
  if (gone.username) await holdUsername(env, gone.username, email);
  await env.AUTH_KV.delete(HANDLE_KEY(email));
  await env.AUTH_KV.delete(PUB_KEY(email));
  // Their reactions on race photos, which are theirs and carry their address.
  if (env.DB) {
    try { await env.DB.prepare('DELETE FROM media_reactions WHERE email = ?').bind(email).run(); } catch (e) {}
  }
}

async function handleAccountDelete(req, env) {
  const session = await requireAuth(req, env);
  if (!session || !session.email) return json({ error: 'Unauthorized' }, { status: 401 }, env, req);
  if (session.role !== 'admin') return json({ error: 'Admins only' }, { status: 403 }, env, req);
  if (!env.AUTH_KV) return json({ error: 'Account management requires AUTH_KV KV namespace binding' }, { status: 503 }, env, req);
  let body;
  try { body = await req.json(); }
  catch (e) { return json({ error: 'Invalid JSON' }, { status: 400 }, env, req); }
  const email = normalizeEmail(body && body.email);
  if (!email) return json({ error: 'email required' }, { status: 400 }, env, req);
  if (email === normalizeEmail(session.email)) {
    return json({ error: "You can't delete your own account." }, { status: 400 }, env, req);
  }
  let envUsers = [];
  try { envUsers = JSON.parse(env.USERS || '[]'); } catch (e) { envUsers = []; }
  if (envUsers.some(u => normalizeEmail(u.email || u.username) === email)) {
    return json({ error: 'This account is in the USERS list: remove it with `wrangler secret put USERS`.' }, { status: 400 }, env, req);
  }
  // A subscription still running would go on charging an account that no
  // longer exists. Cancelled first, in Stripe, where the money is.
  const bill = await readBilling(env, email);
  if (bill && billing.paidStatus(bill.status)) {
    return json({ error: 'This account has a paid subscription. Cancel it in Stripe first, then delete the account.' }, { status: 409 }, env, req);
  }
  await wipeAccount(env, email, bill);
  return json({ ok: true }, {}, env, req);
}

// ---------- deleting your own account ----------
// Asked for 2026-12-04, ahead of the Android and iPhone apps: both stores
// require that a person can delete their account themselves, from the app.
// The data-deletion page's promise is kept: races you made go with the
// account (other people may be on them, so the preview lists them first and
// says how to have one handed over instead), and you come off the roster of
// every race you were crew or a viewer on.
//
// The password is asked for again, so a phone left signed in on a table at an
// aid station cannot be used to do this. Every account has one: Google and
// Facebook only ever link to an account that already exists.
async function racesTouching(env, email) {
  const slugs = (await listRaceSlugs(env)) || [];
  const made = [], on = [];
  for (const slug of slugs) {
    let cfg = null;
    try { cfg = await loadRaceConfigNow(env, slug); } catch (e) { continue; }
    if (!cfg) continue;
    if (normalizeEmail(cfg.createdBy) === email) made.push({ slug, name: cfg.name || slug, cfg });
    else if (roleForRace(cfg, email)) on.push({ slug, name: cfg.name || slug });
  }
  return { made, on };
}

async function handleSelfDeletePreview(req, env) {
  const session = await requireAuth(req, env);
  if (!session || !session.email) return json({ error: 'Unauthorized' }, { status: 401 }, env, req);
  const email = normalizeEmail(session.email);
  const user = await lookupUser(env, email);
  if (!user || user.source !== 'kv') {
    return json({ error: 'This account is in the USERS list and cannot be deleted from here.' }, { status: 400 }, env, req);
  }
  const bill = await readBilling(env, email);
  const { made, on } = await racesTouching(env, email);
  return json({
    email,
    paidSubscription: !!(bill && billing.paidStatus(bill.status)),
    racesMade: made.map(r => ({ slug: r.slug, name: r.name })),
    racesOn: on.length
  }, {}, env, req);
}

async function handleSelfDelete(req, env) {
  const session = await requireAuth(req, env);
  if (!session || !session.email) return json({ error: 'Unauthorized' }, { status: 401 }, env, req);
  if (!env.AUTH_KV) return json({ error: 'Account management requires AUTH_KV' }, { status: 503 }, env, req);
  let body;
  try { body = await req.json(); }
  catch (e) { return json({ error: 'Invalid JSON' }, { status: 400 }, env, req); }
  const email = normalizeEmail(session.email);
  const user = await lookupUser(env, email);
  if (!user || user.source !== 'kv') {
    return json({ error: 'This account is in the USERS list and cannot be deleted from here.' }, { status: 400 }, env, req);
  }
  const pw = String((body && body.password) || '');
  if (!pw || !(await verifyPassword(pw, user.hash, user.salt, user.iterations))) {
    return json({ error: 'That password is not right.' }, { status: 403 }, env, req);
  }
  const bill = await readBilling(env, email);
  if (bill && billing.paidStatus(bill.status)) {
    return json({ error: 'You have a paid subscription. Cancel it from Manage billing first, then delete the account.' }, { status: 409 }, env, req);
  }
  const { made, on } = await racesTouching(env, email);
  // The races being deleted are the ones the preview showed. A race made
  // since then is not deleted unseen: the person is shown the new list.
  const confirmed = new Set(Array.isArray(body.races) ? body.races.map(String) : []);
  const unseen = made.filter(r => !confirmed.has(r.slug));
  if (unseen.length) {
    return json({ error: 'Your races have changed since this was opened. Look at the list again.',
      racesMade: made.map(r => ({ slug: r.slug, name: r.name })) }, { status: 409 }, env, req);
  }
  // The races first, and the account only once they are gone: an account
  // deleted with its races half removed would leave races nobody can finish
  // deleting. A race that could not be removed stops it here, to try again.
  for (const r of made) {
    const gone = await removeRace(env, r.slug, r.cfg, email);
    if (gone.status >= 500) {
      return json({ error: `Could not delete your race ${r.name}: ${gone.error}. Nothing else was deleted; try again.` },
        { status: 502 }, env, req);
    }
  }
  // Off every roster they were on.
  for (const r of on) {
    try {
      const acl = await readAcl(env, r.slug);
      if (!acl) continue;
      acl.people = (acl.people || []).filter(p => normalizeEmail(p.email) !== email);
      for (const [rid, e] of Object.entries(acl.runnerEmails || {})) if (normalizeEmail(e) === email) delete acl.runnerEmails[rid];
      for (const rid of Object.keys(acl.runnerCrew || {})) {
        acl.runnerCrew[rid] = (acl.runnerCrew[rid] || []).filter(e => normalizeEmail(e) !== email);
      }
      await writeAcl(env, r.slug, acl);
    } catch (e) { console.error('self-delete roster', r.slug, e && e.message); }
  }
  await wipeAccount(env, email, bill);
  return json({ ok: true, racesDeleted: made.length, rostersLeft: on.length }, {}, env, req);
}

// Admin-only: list the races a given account is creator / editor / viewer on.
async function handleAccountRaces(req, env) {
  const session = await requireAuth(req, env);
  if (!session || !session.email) return json({ error: 'Unauthorized' }, { status: 401 }, env, req);
  if (session.role !== 'admin') return json({ error: 'Admins only' }, { status: 403 }, env, req);
  const email = normalizeEmail(new URL(req.url).searchParams.get('email'));
  if (!email) return json({ error: 'email required' }, { status: 400 }, env, req);

  const slugs = await listRaceSlugs(env);
  if (!slugs) return json({ email, races: [] }, {}, env, req);

  const races = [];
  for (const slug of slugs) {
    let cfg = null;
    try { cfg = await loadRaceConfigNow(env, slug); } catch (e) { continue; }
    if (!cfg) continue;
    let role = null;
    role = roleForRace(cfg, email);
    if (role) {
      races.push({
        slug, name: cfg.name,
        visibility: cfg.visibility || 'public',
        role,
        isCreator: normalizeEmail(cfg.createdBy) === email
      });
    }
  }
  return json({ email, races }, {}, env, req);
}

// ---------- writing without git ----------
// D1 is the authority for races/<slug>/config.json and data.json, and git
// keeps the archive of a finished public race and nothing live.
//
// This was a switch, WRITE_TO_GIT, from 2026-09-10 until 2026-09-30. Its
// default was the behaviour that shipped first, every press committed to the
// public repository, and production turned it off. That left one line in
// wrangler.toml between a private race and a public commit of its splits, and
// nothing to say so if the line went missing. Sangre de Cristo ran its 36
// hours on D1 alone, so the switch went. worker/test/d1-writes.mjs holds that
// no setting brings it back.
//
// The reason this is not just "skip the PUT" is concurrency. Two crew members
// could not clobber each other under git because GitHub refuses a write whose
// sha has moved: the client reads a file, gets a sha, and sends it back.
// So the config_sha and data_sha columns are the version token instead of a
// copy of git's. A read hands one out, a write sends it back, and the write
// only lands if it still matches. Same contract, different authority, and the
// client needed no change at all: mutateJson re-reads and retries on a 409.

// A token that is not a git sha and cannot be mistaken for one, so a row can
// always say which regime wrote it.
function d1Token() {
  return 'd1-' + crypto.randomUUID();
}

// Compare-and-swap on the version column, then the content. Returns null when
// it took, or a reason when it did not.
//
// The guard is its own statement and runs first, so the thing that decides
// whether this write wins is a single atomic UPDATE rather than a read
// followed by a hopeful write. Content goes in after, under the token this
// write just claimed.
async function commitToD1(env, path, content, actor, expected) {
  // Anything the database throws is a press that did not land, and the phone
  // has to hear 503, which its queue holds and retries like a lost signal. A
  // 500 from an uncaught throw said "broken" to the crew and was not retried.
  try { return await commitToD1Inner(env, path, content, actor, expected); }
  catch (e) { return { status: 503, error: `Could not store that press: ${e && e.message ? e.message : e}` }; }
}

async function commitToD1Inner(env, path, content, actor, expected) {
  if (!env.DB) return { status: 503, error: 'No DB bound' };
  const slug = racePathSlug(path);
  if (!slug) return { status: 403, error: 'Forbidden path' };
  const col = path.endsWith('/config.json') ? 'config_sha'
            : path.endsWith('/data.json')   ? 'data_sha'
            : null;
  // course.gpx and anything else has no column to guard. Those still go to
  // git: they are written once at setup, not pressed at an aid station.
  if (!col) return { status: 0, passthrough: true };

  // A failed mirror write is no longer survivable, and the difference is the
  // whole of this flag. mirrorToD1 stands down when it cannot keep up: it drops
  // the sha so reads fall through to git, because git was right. With git out
  // of the write path git is not right, it is stale or absent, and reporting
  // success would tell a crew member their split landed when it is nowhere.
  //
  // 503 rather than 500 on purpose. The client's queue treats it as transient,
  // so the press is held on the phone and retried, which is what it already
  // does for a lost signal. The stand-down nulls the version column, so that
  // retry meets a NULL and is taken.
  const stored = async (tok, previous) => {
    const r = await mirrorToD1(env, path, content, actor, tok);
    const why = r && (r.error || r.skipped);
    if (!why) return null;
    // Put the version back where it was. The guard above already claimed the
    // new one, so leaving it would mean the row advertises a version that
    // describes content nobody stored, and the retry carrying the old one
    // would be refused as stale.
    //
    // Restoring rather than leaving mirrorToD1's stand-down NULL, which drops
    // the row out of service so reads fall through to git. That was right when
    // git held the write. Here git is stale or absent, and the row still holds
    // the last content that did land, which is the best answer available.
    if (col) {
      try {
        await env.DB.prepare(`UPDATE races SET ${col} = ? WHERE slug = ?`)
          .bind(previous || null, slug).run();
      } catch (e) { /* nothing better to try */ }
    }
    return { status: 503, error: `Could not store that press: ${why}` };
  };

  const token = d1Token();
  const row = (await env.DB.prepare('SELECT slug FROM races WHERE slug = ?').bind(slug).all()).results[0];
  if (!row) {
    // No row yet. mirrorToD1 inserts one, and there is nothing to race with.
    return await stored(token, null);
  }
  // `IS` rather than `=`, because a column that has never been written is
  // NULL and NULL = NULL is not true in SQL.
  //
  // The OR is the migration case, and without it the first write to some rows
  // would never land. A row whose version column is NULL is one readFromD1
  // refuses to serve, so the client's read fell through to git and it is
  // holding a git blob sha. That can never match, and mutateJson would retry
  // its four times against the same answer and give up. A NULL column means no
  // version was ever handed out for this file, so there is nothing to protect
  // and the write is safe to take.
  const guard = await env.DB.prepare(
    `UPDATE races SET ${col} = ? WHERE slug = ? AND (${col} IS ? OR ${col} IS NULL)`
  ).bind(token, slug, expected || null).run();
  if (!guard.meta || guard.meta.changes !== 1) {
    return { status: 409, error: 'Someone else changed this first: re-read and try again' };
  }
  return await stored(token, expected || null);
}

// ---------- the archive ----------
// Is this race finished, in the sense that its data is worth committing?
//
// Two ways, and the second matters more than it looks. Every runner having
// logged every leg is the happy one. But a race where somebody drops never
// satisfies it, and a DNF is exactly the race whose data you most want kept,
// so the clock running past the cutoff counts too.
function raceIsDone(cfg, data) {
  const runners = (cfg && cfg.runners) || [];
  if (runners.length) {
    const every = runners.every(r => {
      const d = ((data && data.runners) || []).find(x => x && x.id === r.id);
      return d && runnerFinished(cfg, d);
    });
    if (every) return true;
  }
  const start = cfg && cfg.startTime ? Date.parse(cfg.startTime) : NaN;
  const hours = (cfg && cfg.cutoffs && cfg.cutoffs.totalHours) || 36;
  return isFinite(start) && Date.now() > start + hours * 3600000;
}

async function gitPut(env, path, content, sha, message) {
  const body = {
    message: commitMessage(message),
    branch: env.GITHUB_BRANCH || 'main',
    content: utf8ToBase64(content)
  };
  if (sha) body.sha = sha;
  return fetch(`https://api.github.com/repos/${env.GITHUB_OWNER}/${env.GITHUB_REPO}/contents/${ghPath(path)}`, {
    method: 'PUT',
    headers: {
      Authorization: `token ${env.GITHUB_TOKEN}`,
      Accept: 'application/vnd.github.v3+json',
      'Content-Type': 'application/json',
      'User-Agent': 'race-dashboard-proxy'
    },
    body: JSON.stringify(body)
  });
}

// Put the race into git, once it is over. This is the half that makes
// "GitHub only for archive" true rather than half true: nothing else commits
// race data at all, so without this a day's splits would live in exactly one
// place.
//
// Idempotent by comparing bytes rather than by a marker. A marker would have
// to be cleared for every correction filed after the finish, and forgetting to
// is how an archive silently stops matching the race. Comparing means a
// correction makes one commit and a re-run with nothing changed makes none.
async function archiveRace(env, slug) {
  if (!env.DB) return { skipped: 'no DB binding' };
  // Public races only. The archive is a public git repository, so archiving an
  // unlisted race publishes it, which is the exact thing storage step 3 exists
  // to stop: with git out of the write path an unlisted race lives only in the
  // database, and this would have put it back on the internet the moment it
  // finished. Caught by an unlisted dry run archiving itself on 2026-09-10.
  //
  // So an unlisted race has no archive, and D1 is its store. If it ever needs
  // one it has to be somewhere that is not a public repository.
  const cfg = await loadRaceConfigNow(env, slug);
  if (!cfg || cfg.visibility !== 'public') {
    return { slug, skipped: 'not a public race' };
  }
  const out = [];
  for (const file of ['config.json', 'data.json']) {
    const path = `races/${slug}/${file}`;
    const mirrored = await readFromD1(env, path);
    if (!mirrored) { out.push({ file, skipped: 'not in the mirror' }); continue; }
    let content = null;
    try { content = base64ToUtf8(JSON.parse(mirrored).content); } catch (e) {}
    if (content == null) { out.push({ file, skipped: 'unreadable' }); continue; }

    let sha = null, same = false;
    const cur = await githubGet(env, path);
    if (cur.status === 200) {
      try {
        const j = JSON.parse(await cur.text());
        sha = j.sha || null;
        same = base64ToUtf8(j.content || '') === content;
      } catch (e) { /* treat as absent */ }
    }
    if (same) { out.push({ file, skipped: 'already archived' }); continue; }

    const res = await gitPut(env, path, content, sha, `archive: ${slug} ${file}`);
    out.push({ file, ok: res.ok, status: res.status });
  }
  return { slug, files: out };
}

// Called after a write has landed, from where nothing can make a crew member
// wait for it. Reads both files back out of the mirror, which by now holds the
// write that triggered this.
async function archiveIfDone(env, slug) {
  try {
    if (!slug) return;
    const cfgRaw = await readFromD1(env, `races/${slug}/config.json`);
    const dataRaw = await readFromD1(env, `races/${slug}/data.json`);
    if (!cfgRaw || !dataRaw) return;
    const cfg = JSON.parse(base64ToUtf8(JSON.parse(cfgRaw).content));
    const data = JSON.parse(base64ToUtf8(JSON.parse(dataRaw).content));
    if (!raceIsDone(cfg, data)) return;
    await archiveRace(env, slug);
  } catch (e) {
    // Never worth failing a write over, and never worth failing loudly: the
    // next write on this race tries again, and the manual endpoint is there
    // for a race that has stopped getting writes.
  }
}

// The escape hatch. A race that ended in a way the rules above do not catch,
// or one that needs archiving now rather than on the next press.
// ---------- photos ----------
// Attached to a leg of the course. See migrations/0004_media.sql for why the
// leg and not the runner.
//
// The worker gates the upload and then gets out of the way. R2 charges nothing
// for egress and a photo never changes once written, so the object is served
// from a bucket hostname straight off the edge rather than through here: two
// hundred spectators opening a race with twenty photos on it is four thousand
// requests, and this account has a hundred thousand a day for everything.
// MEDIA_BASE_URL is that hostname. Without it reads fall back through
// /media-file below, which works and costs a request each, so the feature runs
// the day the bucket exists and gets cheaper the day it gets a hostname.
const MEDIA_MAX_BYTES = 3 * 1024 * 1024;
// Resized on the phone before it leaves, so anything this big arrived from
// something other than our own uploader.
const MEDIA_MAX_PER_RACE = 400;
const MEDIA_TYPES = ['image/jpeg', 'image/png', 'image/webp'];
// The reactions a photo can have. A fixed few rather than any emoji: there is
// nothing to moderate in a heart, and a row of six fits under a thumbnail.
const REACTIONS = ['❤️', '🔥', '👏', '💪', '😂', '😮'];
// Generous for a person and nothing like enough to be a nuisance with.
const REACTIONS_PER_HOUR = 300;

function mediaEnabled(env) { return !!(env.MEDIA && env.DB); }

// What a client is handed. The URL is the capability when a bucket hostname is
// configured: unguessable, and checked at upload rather than at read. That is
// the same bargain the rest of an unlisted race already makes, and it is worth
// saying out loud rather than discovering.
function mediaRow(env, r) {
  const base = (env.MEDIA_BASE_URL || '').replace(/\/+$/, '');
  return {
    id: r.id,
    legIndex: r.leg_idx,
    runnerId: r.runner_id || null,
    caption: r.caption || '',
    width: r.width || null,
    height: r.height || null,
    bytes: r.bytes || null,
    // Not who took it. The row keeps created_by, for knowing whose a photo is
    // on the server, but the list goes to anybody who can see the race, which
    // on a public race is anybody at all, and no page shows it. It used to be
    // sent anyway: every uploader's email address, to every spectator.
    createdAt: r.created_at,
    url: base ? `${base}/${r.r2_key}` : `${apiBase(env)}/media-file?k=${encodeURIComponent(r.r2_key)}`
  };
}

// The worker's own address, for the fallback URL above. Relative would be
// wrong: the pages are on another hostname.
function apiBase(env) {
  return (env.PUBLIC_API_URL || '').replace(/\/+$/, '') || '';
}

// Who may look. Exactly the rules /get uses, because a photo on a race is not
// less private than that race's splits, and on an unlisted race it is a good
// deal more so.
async function mediaViewer(req, env, slug, shareToken) {
  const session = await requireAuth(req, env);
  const email = session && session.email ? session.email : null;
  const cfg = await loadRaceConfigShared(env, slug);
  if (!cfg) return { error: json({ error: 'Not found' }, { status: 404 }, env, req) };
  if (email && canViewRace(cfg, email)) return { cfg, email };
  if (shareToken && env.AUTH_KV) {
    const raw = await env.AUTH_KV.get('share:' + shareToken);
    if (raw) {
      try {
        const sh = JSON.parse(raw);
        if (sh.slug === slug && (!sh.expiresAt || sh.expiresAt > Date.now())) return { cfg, email };
      } catch (e) {}
    }
  }
  if (cfg.visibility === 'public') return { cfg, email };
  return { error: json({ error: email ? 'Forbidden, not invited to this race' : 'Unauthorized' },
    { status: email ? 403 : 401 }, env, req) };
}

// POST /media?id=<slug>&leg=<n>&runner=<id>&caption=<text>
// Body is the image itself. Not multipart: the client has already resized and
// re-encoded it, there is exactly one part, and a form parser here would be
// machinery in the path of a crew member with one bar of signal.
async function handleMediaUpload(req, env, ctx) {
  if (!mediaEnabled(env)) {
    return json({ error: 'Photos are not configured on this deployment.' }, { status: 503 }, env, req);
  }
  const session = await requireAuth(req, env);
  if (!session) return json({ error: 'Unauthorized' }, { status: 401 }, env, req);

  const url = new URL(req.url);
  const slug = url.searchParams.get('id');
  if (!slug) return json({ error: 'Missing id' }, { status: 400 }, env, req);

  const cfg = await loadRaceConfigShared(env, slug);
  if (!cfg) return json({ error: 'Race not found' }, { status: 404 }, env, req);
  // Crew only. Everything the roadmap says about moderation starts the moment
  // somebody who is not on the roster can put a picture on the page.
  if (!canEditRace(cfg, session.email)) {
    return json({ error: 'Forbidden, no write access on this race' }, { status: 403 }, env, req);
  }

  const legIdx = parseInt(url.searchParams.get('leg'), 10);
  if (!Number.isFinite(legIdx) || legIdx < 0) {
    return json({ error: 'A photo needs a leg' }, { status: 400 }, env, req);
  }
  const type = (req.headers.get('Content-Type') || '').split(';')[0].trim().toLowerCase();
  if (!MEDIA_TYPES.includes(type)) {
    return json({ error: `Unsupported image type: ${type || 'none given'}` }, { status: 415 }, env, req);
  }

  const body = await req.arrayBuffer();
  if (!body.byteLength) return json({ error: 'Empty upload' }, { status: 400 }, env, req);
  if (body.byteLength > MEDIA_MAX_BYTES) {
    return json({ error: 'That photo is too large. It should have been resized before sending.' },
      { status: 413 }, env, req);
  }

  const countRow = await env.DB.prepare('SELECT COUNT(*) AS n FROM media WHERE slug = ?').bind(slug).all();
  if (((countRow.results[0] || {}).n || 0) >= MEDIA_MAX_PER_RACE) {
    return json({ error: `This race is at its limit of ${MEDIA_MAX_PER_RACE} photos.` },
      { status: 409 }, env, req);
  }

  const ext = type === 'image/png' ? 'png' : type === 'image/webp' ? 'webp' : 'jpg';
  // The phone names each photo before it sends it. An upload whose answer is
  // lost on the way back is sent again, and with nothing to tell the two
  // apart the second copy went in as a second photograph. The phone's name
  // for it is the id, so a repeat finds the row already there and is told so.
  const cid = (url.searchParams.get('cid') || '').toLowerCase();
  const named = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(cid) ? cid : null;
  if (named) {
    try {
      const had = await env.DB.prepare('SELECT * FROM media WHERE id = ?').bind(named).all();
      const row0 = had && had.results && had.results[0];
      if (row0) {
        // Somebody else's id, or one from another race, is not this photo.
        if (row0.slug !== slug) return json({ error: 'That photo id is already in use' }, { status: 409 }, env, req);
        return json({ media: mediaRow(env, row0), duplicate: true }, { status: 200 }, env, req);
      }
    } catch (e) { /* cannot tell: carry on and let the insert decide */ }
  }
  const id = named || crypto.randomUUID();
  const key = `races/${slug}/media/${id}.${ext}`;

  await env.MEDIA.put(key, body, {
    httpMetadata: {
      contentType: type,
      // A photo never changes once written, and the key is a fresh uuid every
      // time, so this is safe to cache for as long as anything is.
      cacheControl: 'public, max-age=31536000, immutable'
    }
  });

  const w = parseInt(url.searchParams.get('w'), 10);
  const h = parseInt(url.searchParams.get('h'), 10);
  const runner = (url.searchParams.get('runner') || '').trim() || null;
  const caption = (url.searchParams.get('caption') || '').trim().slice(0, 280);
  const row = {
    id, slug, leg_idx: legIdx, runner_id: runner, r2_key: key,
    content_type: type, bytes: body.byteLength,
    width: Number.isFinite(w) ? w : null, height: Number.isFinite(h) ? h : null,
    caption, created_by: session.email, created_at: new Date().toISOString()
  };
  try {
    await env.DB.prepare(
      `INSERT INTO media (id, slug, leg_idx, runner_id, r2_key, content_type, bytes, width, height, caption, created_by, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).bind(row.id, row.slug, row.leg_idx, row.runner_id, row.r2_key, row.content_type,
           row.bytes, row.width, row.height, row.caption, row.created_by, row.created_at).run();
  } catch (e) {
    // The object landed and the row did not, which would be a photo nobody can
    // find and nobody can delete. Take the object back out.
    try { await env.MEDIA.delete(key); } catch (e2) {}
    return json({ error: 'Could not record that photo: ' + (e.message || e) }, { status: 503 }, env, req);
  }
  // After the answer, where a slow push cannot hold up the phone that sent it.
  if (ctx && ctx.waitUntil) ctx.waitUntil(publishToRace(env, slug, 'media'));
  return json({ media: mediaRow(env, row) }, { status: 200 }, env, req);
}

// GET /media?id=<slug>
async function handleMediaList(req, env) {
  // `configured` rather than just an empty list. A deployment with no bucket
  // and a race with no photographs look identical from an empty array, and the
  // pit board has to tell them apart: one means "nobody has taken one yet" and
  // the other means "do not offer this, it cannot work".
  if (!mediaEnabled(env)) return json({ media: [], configured: false }, { status: 200 }, env, req);
  const url = new URL(req.url);
  const slug = url.searchParams.get('id');
  if (!slug) return json({ error: 'Missing id' }, { status: 400 }, env, req);

  const seen = await mediaViewer(req, env, slug, url.searchParams.get('t'));
  if (seen.error) return seen.error;

  const rows = await env.DB.prepare(
    'SELECT * FROM media WHERE slug = ? ORDER BY leg_idx ASC, created_at ASC'
  ).bind(slug).all();
  const reacted = await raceReactions(env, slug, seen.email);
  return json({ media: (rows.results || []).map(r => ({ ...mediaRow(env, r), ...reactionsFor(reacted, r.id) })), configured: true }, {
    // Private once there is somebody asking: the answer then carries which
    // reactions are theirs, and a shared cache must not hand that on.
    headers: { 'Cache-Control': seen.email ? 'private, max-age=5' : 'public, max-age=5' }
  }, env, req);
}

// Every reaction on a race in one read, counted per photo and emoji, with the
// caller's own picked out. Counts only for everybody else: who reacted is
// never sent. A deployment whose migration has not run yet answers with none
// rather than failing the photo list.
async function raceReactions(env, slug, email) {
  const out = new Map();
  let rows;
  try {
    rows = (await env.DB.prepare('SELECT media_id, emoji, email FROM media_reactions WHERE slug = ?').bind(slug).all()).results || [];
  } catch (e) { return out; }
  const me = email ? normalizeEmail(email) : null;
  for (const r of rows) {
    if (!REACTIONS.includes(r.emoji)) continue;
    const m = out.get(r.media_id) || out.set(r.media_id, { reactions: {}, mine: [] }).get(r.media_id);
    m.reactions[r.emoji] = (m.reactions[r.emoji] || 0) + 1;
    if (me && normalizeEmail(r.email) === me) m.mine.push(r.emoji);
  }
  return out;
}
function reactionsFor(reacted, id) {
  const m = reacted.get(id);
  return { reactions: m ? m.reactions : {}, mine: m ? m.mine : [] };
}

// POST /media/react  { id, emoji, on, t? }
// An account is required: a reaction is somebody's, and is theirs to take
// back. Anybody signed in who may see the race may react, which on a public
// race is anybody with an account.
async function handleMediaReact(req, env, ctx) {
  if (!mediaEnabled(env)) return json({ error: 'Photos are not configured.' }, { status: 503 }, env, req);
  const session = await requireAuth(req, env);
  if (!session || !session.email) return json({ error: 'Sign in to react to a photo.' }, { status: 401 }, env, req);
  let body; try { body = await req.json(); } catch (e) { body = null; }
  const id = body && typeof body.id === 'string' ? body.id : null;
  const emoji = body && body.emoji;
  if (!id) return json({ error: 'Missing id' }, { status: 400 }, env, req);
  if (!REACTIONS.includes(emoji)) return json({ error: 'Not one of the reactions', reactions: REACTIONS }, { status: 400 }, env, req);

  const row = (await env.DB.prepare('SELECT * FROM media WHERE id = ?').bind(id).all()).results[0];
  if (!row) return json({ error: 'That photo is gone' }, { status: 404 }, env, req);
  const seen = await mediaViewer(req, env, row.slug, body && body.t);
  if (seen.error) return seen.error;

  if (env.AUTH_KV && !(await countAndLimit(env, 'react:' + normalizeEmail(session.email), REACTIONS_PER_HOUR, 3600))) {
    return json({ error: 'That is a lot of reactions. Try again in a while.' }, { status: 429 }, env, req);
  }
  const email = normalizeEmail(session.email);
  if (body.on === false) {
    await env.DB.prepare('DELETE FROM media_reactions WHERE media_id = ? AND email = ? AND emoji = ?')
      .bind(id, email, emoji).run();
  } else {
    await env.DB.prepare('INSERT OR IGNORE INTO media_reactions (media_id, slug, email, emoji, created_at) VALUES (?, ?, ?, ?, ?)')
      .bind(id, row.slug, email, emoji, new Date().toISOString()).run();
  }
  // Everybody else watching the race sees it on their next photo refresh,
  // which a push brings forward.
  if (ctx && ctx.waitUntil) ctx.waitUntil(publishToRace(env, row.slug, 'media'));
  return json({ id, ...reactionsFor(await raceReactions(env, row.slug, email), id) }, {}, env, req);
}

// ---------- a nudge for a racer who has not been sent off ----------
// A racer checks in at an aid station and walks out without pressing the
// send-off, so the race page shows them sat in the tent for an hour and the
// crew at the next station have no idea they are coming. Asked for after Lake
// Murray, where four check-ins in a row were missed in the night.
//
// The racer turns it on from the racer screen, which registers the phone for
// web push. Every five minutes the scheduled run reads each registered
// racer's legs: checked in at a station, not sent off, not the finish, the
// race not over for them, and there longer than twice their usual stop plus
// five minutes (between ten and forty-five; fifteen until they have a stop to
// go on) but not longer than three hours, it sends one push for that station.
// Nothing is tracked and nothing about place is read: only the times the race
// already has. The push carries no payload; the phone asks /push/message for
// its words, so nothing about the race passes through the push service. A
// registration is one phone watching one racer in one race. It lasts four
// days and goes when the push service says the phone has gone.
const PUSH_KEYS = 'push:vapid';
const PUSH_INDEX = 'push:index';
const PUSH_SUB = (id) => 'push:sub:' + id;
const PUSH_TTL = 4 * 86400;
// What one account may do, so that no account can crowd out another: twenty
// new or changed registrations a day, and ten held at once, where an eleventh
// replaces that account's own oldest. A hundred for one race and five hundred
// in all: past either a new one is refused, and nobody's is removed.
const PUSH_SUBSCRIBES_PER_DAY = 20;
const PUSH_PER_ACCOUNT = 10;
const PUSH_PER_RACE = 100;
const PUSH_MAX = 500;
// A racer three hours at a station with no send-off has dropped or gone to
// sleep, or the reminder was turned on long after they got there: "checked in
// 4300 min ago" helps nobody. The longest wait before a reminder is forty-five
// minutes, so three hours leaves room for the tries below.
const NUDGE_MAX_WAIT_SEC = 3 * 3600;
// How many runs try one station's push when the push service does not take it.
const NUDGE_TRIES = 3;
const b64u = (buf) => btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
async function sha256Hex(text) {
  const d = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return [...new Uint8Array(d)].map(b => b.toString(16).padStart(2, '0')).join('');
}
// The application server's key pair, made the first time it is needed and
// kept in KV: the public half goes to every phone that subscribes, the
// private half signs each push and never leaves the worker.
async function vapidKeys(env) {
  let have = await env.AUTH_KV.get(PUSH_KEYS);
  if (!have) {
    const pair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
    const pub = b64u(await crypto.subtle.exportKey('raw', pair.publicKey));
    const jwk = await crypto.subtle.exportKey('jwk', pair.privateKey);
    const mine = JSON.stringify({ pub, jwk, createdAt: new Date().toISOString() });
    await env.AUTH_KV.put(PUSH_KEYS, mine);
    // Two first requests at once each make a pair and each write it. The key
    // is whichever is stored once the writes are in, so it is read back and
    // that one is used: a phone handed the pair that lost could never be
    // pushed to.
    have = (await env.AUTH_KV.get(PUSH_KEYS)) || mine;
  }
  const k = JSON.parse(have);
  return { pub: k.pub, priv: await crypto.subtle.importKey('jwk', k.jwk, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign']) };
}
async function vapidAuth(env, endpoint) {
  const { pub, priv } = await vapidKeys(env);
  const enc = (o) => b64u(new TextEncoder().encode(JSON.stringify(o)));
  const head = enc({ typ: 'JWT', alg: 'ES256' }) + '.' +
    enc({ aud: new URL(endpoint).origin, exp: Math.floor(Date.now() / 1000) + 12 * 3600, sub: 'mailto:info@sendoff.run' });
  const sig = await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, priv, new TextEncoder().encode(head));
  return `vapid t=${head}.${b64u(sig)}, k=${pub}`;
}
// Only the real web push services: Google, Mozilla, Apple and Microsoft. The
// scheduled run POSTs to whatever address a registration holds, so an address
// anywhere else would make the worker a way to send a request to a host of
// somebody else's choosing.
function pushEndpointOk(endpoint) {
  let u; try { u = new URL(endpoint); } catch (e) { return false; }
  if (u.protocol !== 'https:' || u.port || u.username || u.password) return false;
  const h = u.hostname.toLowerCase();
  return h === 'fcm.googleapis.com' || h === 'updates.push.services.mozilla.com' ||
    h === 'web.push.apple.com' || h.endsWith('.web.push.apple.com') || h.endsWith('.notify.windows.com');
}
// A registration is kept under the phone (its push address, hashed) and then
// the race and the racer, so one phone can watch two races and each keeps its
// own marks. One made before this is kept under the phone alone, and is still
// read from there.
async function pushSubId(h, slug, runnerId) {
  return h + ':' + (await sha256Hex(slug + '\n' + runnerId)).slice(0, 16);
}
// The index: every registration the scheduled run looks at, each with what
// the run needs to decide without reading the registration itself:
// { id, slug, runnerId, email, legs, exp }. An entry from before this is the
// id alone, a string, and the scheduled run fills it in the first time it
// meets it.
const pushIdOf = (e) => typeof e === 'string' ? e : e.id;
const pushOfPhone = (e, h) => pushIdOf(e) === h || pushIdOf(e).startsWith(h + ':');
async function readPushIndex(env) {
  let v = null;
  try { v = JSON.parse((await env.AUTH_KV.get(PUSH_INDEX)) || '[]'); } catch (e) {}
  return Array.isArray(v) ? v.filter(e => typeof e === 'string' || (e && typeof e.id === 'string')) : [];
}
// The index is one KV value, so every change to it is read, edit, write, and
// two at once can lose one. It is read immediately before each write, which
// keeps that moment as short as it can be made.
async function editPushIndex(env, edit) {
  const before = await readPushIndex(env);
  const after = edit(before);
  if (JSON.stringify(after) !== JSON.stringify(before)) await env.AUTH_KV.put(PUSH_INDEX, JSON.stringify(after));
  return after;
}
// Written to go when the registration does, however many times it is written.
async function putPushSub(env, id, sub, exp, now) {
  await env.AUTH_KV.put(PUSH_SUB(id), JSON.stringify(sub), { expirationTtl: Math.max(60, Math.round((exp - now) / 1000)) });
}
// How long a racer may sit at a station before the nudge: twice their usual
// stop and five minutes, from ten to forty-five. Seconds.
//
// Their usual stop is taken from the places they really stopped. A checkpoint
// is gone straight through and a missed check-in is an estimate, and both
// read as a stop of no time at all: counted, they pulled the usual stop down
// to nothing, and a racer who stops ten minutes was reminded at every station.
function nudgeAfterSec(legs, cfg) {
  const by = new Map((Array.isArray(legs) ? legs : []).filter(l => l).map(l => [l.index, l]));
  const stops = [];
  for (const l of by.values()) {
    const n = by.get(l.index + 1);
    if (!l.endTime || l.skipped || !n || !n.startTime) continue;
    if (cfg && ((aiCrew.legAt(cfg, l.index) || {}).station || {}).checkpoint) continue;
    const s = (Date.parse(n.startTime) - Date.parse(l.endTime)) / 1000;
    if (s > 0 && s < 6 * 3600) stops.push(s);
  }
  if (!stops.length) return 900;
  stops.sort((a, b) => a - b);
  const med = stops[Math.floor(stops.length / 2)];
  return Math.min(2700, Math.max(600, 2 * med + 300));
}
// Where the racer is waiting to be sent off from, or null: { legIndex, since }.
function waitingAt(legs, totalLegs) {
  legs = Array.isArray(legs) ? legs : [];
  const done = legs.filter(l => l && l.endTime).sort((a, b) => a.index - b.index);
  const last = done[done.length - 1];
  if (!last) return null;
  if (totalLegs && last.index >= totalLegs) return null;
  if (legs.some(l => l && l.index > last.index && l.startTime)) return null;
  return { legIndex: last.index, since: Date.parse(last.endTime) };
}
// Where a reminder is due now, or null: { legIndex, since }. Never once the
// race is over for this racer (stopped, or the race's own clock run out, which
// in a timed race is the horn and otherwise the final cutoff), never at the
// last station, and never after NUDGE_MAX_WAIT_SEC. The course says how many
// legs there are; `legsHint` is the count the phone gave, for a race whose
// course cannot be read here.
function nudgeDue(cfg, runner, legsHint, now) {
  if (!runner || runner.stoppedAt || !Array.isArray(runner.legs)) return null;
  // A backyard's stop is set by the bell, not by habit, and the bell is the
  // reminder: nothing about a "usual stop" applies.
  if (cfg && aiCrew.isBackyard(cfg)) return null;
  const end = cfg ? aiCrew.endsAt(cfg) : null;
  if (end != null && now >= end) return null;
  const w = waitingAt(runner.legs, (cfg && totalLegs(cfg)) || +legsHint || 0);
  if (!w) return null;
  const waited = (now - w.since) / 1000;
  return waited >= nudgeAfterSec(runner.legs, cfg) && waited <= NUDGE_MAX_WAIT_SEC ? w : null;
}

// GET /push/key: the public key a phone subscribes with.
async function handlePushKey(req, env) {
  if (!env.AUTH_KV) return json({ error: 'Not configured' }, { status: 503 }, env, req);
  return json({ key: (await vapidKeys(env)).pub }, {}, env, req);
}
// POST /push/subscribe  { slug, runnerId, endpoint, legs, stations: [name] }
// The racer, or somebody who works the race, for that racer's legs. The answer
// carries the key in use, so a phone can tell a subscription made with an
// older one.
async function handlePushSubscribe(req, env) {
  if (!env.AUTH_KV) return json({ error: 'Not configured' }, { status: 503 }, env, req);
  const session = await requireAuth(req, env);
  if (!session || !session.email) return json({ error: 'Sign in first.' }, { status: 401 }, env, req);
  let b; try { b = await req.json(); } catch (e) { b = null; }
  const slug = b && typeof b.slug === 'string' ? b.slug : '';
  const runnerId = b && typeof b.runnerId === 'string' ? b.runnerId : '';
  const endpoint = b && typeof b.endpoint === 'string' ? b.endpoint : '';
  if (!slug || !runnerId || !endpoint || endpoint.length > 1000) {
    return json({ error: 'Missing slug, runnerId or endpoint' }, { status: 400 }, env, req);
  }
  if (!pushEndpointOk(endpoint)) return json({ error: 'That is not a web push address.' }, { status: 400 }, env, req);
  const cfg = await loadRaceConfigNow(env, slug);
  if (!cfg) return json({ error: 'No such race' }, { status: 404 }, env, req);
  const role = roleForRace(cfg, session.email);
  if (!WRITING_ROLES.has(role) && !asSiteAdmin(env, session)) return json({ error: 'Not on this race' }, { status: 403 }, env, req);
  if (!(cfg.runners || []).some(r => r && r.id === runnerId)) return json({ error: 'No such racer' }, { status: 404 }, env, req);
  const email = normalizeEmail(session.email);
  const now = Date.now();
  const h = await sha256Hex(endpoint);
  const id = await pushSubId(h, slug, runnerId);
  const sub = {
    endpoint, slug, runnerId, email,
    legs: Math.max(0, Math.min(10000, +b.legs || 0)),
    stations: Array.isArray(b.stations) ? b.stations.slice(0, 2000).map(x => String(x || '').slice(0, 80)) : [],
    nudged: {}, createdAt: new Date(now).toISOString()
  };
  // The marks it has already: its own, or those of a registration this phone
  // made for this racer before registrations were kept by race, which this one
  // takes the place of. Never those of another race.
  let old = null, legacy = null;
  try { old = JSON.parse(await env.AUTH_KV.get(PUSH_SUB(id))); } catch (e) {}
  if (!old) {
    try { legacy = JSON.parse(await env.AUTH_KV.get(PUSH_SUB(h))); } catch (e) {}
    if (legacy && !(legacy.slug === slug && legacy.runnerId === runnerId)) legacy = null;
  }
  for (const k of ['nudged', 'tries', 'message', 'messageAt']) {
    const v = (old || legacy || {})[k];
    if (v) sub[k] = v;
  }
  const idx = await readPushIndex(env);
  const key = (await vapidKeys(env)).pub;
  // The racer screen sends this again every time it is opened. Nothing new in
  // it and less than a day since it was written: there is nothing to write,
  // and it is not counted against the day's limit.
  const same = !!old && old.endpoint === endpoint && old.email === email && old.legs === sub.legs &&
    JSON.stringify(old.stations) === JSON.stringify(sub.stations) && now - Date.parse(old.createdAt) < 86400e3;
  if (same && idx.some(e => pushIdOf(e) === id)) return json({ ok: true, key }, {}, env, req);
  const live = idx.filter(e => typeof e === 'string' || e.exp > now);
  const others = live.filter(e => pushIdOf(e) !== id && !(legacy && pushIdOf(e) === h));
  if (others.length >= PUSH_MAX) {
    return json({ error: 'There is no room for another reminder just now. Try again tomorrow.' }, { status: 503 }, env, req);
  }
  if (others.filter(e => e.slug === slug).length >= PUSH_PER_RACE) {
    return json({ error: 'This race has as many reminders as it can hold.' }, { status: 429 }, env, req);
  }
  if (!same && !await countAndLimit(env, 'pushsub:' + email, PUSH_SUBSCRIBES_PER_DAY, 86400)) {
    return json({ error: 'Too many reminder changes today. Try again tomorrow.' }, { status: 429 }, env, req);
  }
  // Past what one account may hold, its own oldest go. Nobody else's do.
  const own = others.filter(e => e.email === email).sort((a, c) => a.exp - c.exp);
  const gone = new Set(own.slice(0, Math.max(0, own.length - (PUSH_PER_ACCOUNT - 1))).map(pushIdOf));
  if (legacy) gone.add(h);
  const exp = same ? Date.parse(old.createdAt) + PUSH_TTL * 1000 : now + PUSH_TTL * 1000;
  if (!same) await putPushSub(env, id, sub, exp, now);
  for (const k of gone) await env.AUTH_KV.delete(PUSH_SUB(k));
  const entry = { id, slug, runnerId, email, legs: sub.legs, exp };
  const place = (list) => [...list.filter(e => pushIdOf(e) !== id && !gone.has(pushIdOf(e)) && (typeof e === 'string' || e.exp > now)), entry];
  await editPushIndex(env, place);
  // Another sign-up in the same moment can write the index without this
  // entry. Read back, and put in again if it is not there. One that is lost
  // after this is put back the next time the racer screen is opened, above.
  if (!(await readPushIndex(env)).some(e => pushIdOf(e) === id)) await editPushIndex(env, place);
  return json({ ok: true, key }, {}, env, req);
}
// POST /push/unsubscribe  { endpoint, slug?, runnerId? }
// Every race this phone is watching, or with a race and a racer only that one.
async function handlePushUnsubscribe(req, env) {
  if (!env.AUTH_KV) return json({ error: 'Not configured' }, { status: 503 }, env, req);
  let b; try { b = await req.json(); } catch (e) { b = null; }
  const endpoint = b && typeof b.endpoint === 'string' ? b.endpoint : '';
  if (!endpoint) return json({ error: 'Missing endpoint' }, { status: 400 }, env, req);
  const h = await sha256Hex(endpoint);
  const slug = typeof b.slug === 'string' ? b.slug : '', runnerId = typeof b.runnerId === 'string' ? b.runnerId : '';
  const one = slug && runnerId;
  const ids = new Set(one ? [await pushSubId(h, slug, runnerId)] : [h]);
  for (const e of await readPushIndex(env)) {
    if (pushOfPhone(e, h) && (!one || (e.slug === slug && e.runnerId === runnerId))) ids.add(pushIdOf(e));
  }
  await dropPushSubs(env, ids);
  return json({ ok: true }, {}, env, req);
}
async function dropPushSubs(env, ids) {
  for (const id of ids) await env.AUTH_KV.delete(PUSH_SUB(id));
  await editPushIndex(env, list => list.filter(e => !ids.has(pushIdOf(e))));
}
// POST /push/message  { endpoint }: what the phone shows. Knowing the
// endpoint, which only that phone and this worker do, is the credential.
async function handlePushMessage(req, env) {
  if (!env.AUTH_KV) return json({ error: 'Not configured' }, { status: 503 }, env, req);
  let b; try { b = await req.json(); } catch (e) { b = null; }
  const endpoint = b && typeof b.endpoint === 'string' ? b.endpoint : '';
  const h = endpoint ? await sha256Hex(endpoint) : '';
  const subs = [];
  for (const e of h ? await readPushIndex(env) : []) {
    if (!pushOfPhone(e, h)) continue;
    try { const s = JSON.parse(await env.AUTH_KV.get(PUSH_SUB(pushIdOf(e)))); if (s) subs.push(s); } catch (err) {}
  }
  if (!subs.length) return json({ error: 'Not subscribed' }, { status: 404 }, env, req);
  // A phone watching two races is told the words of the reminder sent last.
  subs.sort((a, c) => (Date.parse(c.messageAt) || 0) - (Date.parse(a.messageAt) || 0));
  const sub = subs.find(s => s.message) || subs[0];
  return json(sub.message || { title: 'SendOff', body: 'Still at the aid station? Tap to send off.', url: `/racer.html?id=${encodeURIComponent(sub.slug)}` }, {}, env, req);
}
// The scheduled run: every registered racer, nudged where they are waiting.
//
// It runs 288 times a day, so it reads as little from KV as it can: the index
// once, and a registration only when its racer is due a reminder. It writes
// only when it sends one or when a registration goes.
async function runNudges(env, now = Date.now()) {
  if (!env.AUTH_KV) return { checked: 0, sent: 0 };
  const idx = await readPushIndex(env);
  let checked = 0, sent = 0;
  const races = new Map();
  // What this run changes in the index, written once at the end: the entries
  // to take out (with the expiry each had, so one renewed meanwhile stays) and
  // the old ones filled in.
  const gone = new Map(), filled = new Map();
  for (const e of idx) {
    const id = pushIdOf(e);
    const seen = typeof e === 'string' ? undefined : e.exp;
    // One registration that cannot be read, or a race file with something
    // unexpected in it, is that racer's alone. The rest are still looked at.
    try {
      let sub = null, meta = e;
      if (typeof e === 'string') {
        const raw = await env.AUTH_KV.get(PUSH_SUB(id));
        if (!raw) { gone.set(id, seen); continue; }
        sub = JSON.parse(raw);
        // It went four days after it was last written, which was when it was
        // made or when it was last nudged.
        const last = Math.max(Date.parse(sub.createdAt) || now, ...Object.values(sub.nudged || {}).map(t => Date.parse(t) || 0));
        meta = { id, slug: sub.slug, runnerId: sub.runnerId, email: sub.email, legs: +sub.legs || 0, exp: last + PUSH_TTL * 1000 };
        filled.set(id, meta);
      }
      if (!(meta.exp > now)) { gone.set(id, seen); continue; }
      checked++;
      let race = races.get(meta.slug);
      if (race === undefined) {
        race = { cfg: null, data: null };
        try {
          const row = (await env.DB.prepare(
            'SELECT config, config_sha, data, data_sha FROM races WHERE slug = ?'
          ).bind(meta.slug).all()).results[0];
          if (row && row.data && row.data_sha) race.data = JSON.parse(row.data);
          if (row && row.config && row.config !== '{}' && row.config_sha) race.cfg = JSON.parse(row.config);
        } catch (err) {}
        races.set(meta.slug, race);
      }
      const r = race.data && (race.data.runners || []).find(x => x && x.id === meta.runnerId);
      const w = nudgeDue(race.cfg, r, meta.legs, now);
      if (!w) continue;
      if (!sub) {
        const raw = await env.AUTH_KV.get(PUSH_SUB(id));
        if (!raw) { gone.set(id, seen); continue; }
        sub = JSON.parse(raw);
      }
      // One stored before addresses were checked, at a host that is not a push
      // service, is never sent to.
      if (!pushEndpointOk(sub.endpoint)) { await env.AUTH_KV.delete(PUSH_SUB(id)); gone.set(id, seen); continue; }
      if (!sub.nudged || typeof sub.nudged !== 'object') sub.nudged = {};
      const tries = (sub.tries && +sub.tries[w.legIndex]) || 0;
      if (sub.nudged[w.legIndex] || tries >= NUDGE_TRIES) continue;
      const mins = Math.round((now - w.since) / 60000);
      const at = (Array.isArray(sub.stations) && sub.stations[w.legIndex - 1]) || 'the aid station';
      sub.message = { title: `Still at ${at}?`, body: `You checked in ${mins} min ago. Tap to send off when you leave.`,
        url: `/racer.html?id=${encodeURIComponent(sub.slug)}`, tag: `${sub.slug}:${sub.runnerId}` };
      sub.messageAt = new Date(now).toISOString();
      // The words have to be there before the push, because the phone asks for
      // them the moment it arrives, and the try is counted with them. The
      // station is marked only once the push service has taken the push: a
      // mark made first meant a push that failed was never sent again.
      sub.tries = { [w.legIndex]: tries + 1 };
      await putPushSub(env, id, sub, meta.exp, now);
      let res = null;
      try {
        res = await fetch(sub.endpoint, { method: 'POST', headers: {
          Authorization: await vapidAuth(env, sub.endpoint), TTL: '1800', Urgency: 'high', 'Content-Length': '0' } });
      } catch (err) { res = null; }
      if (res && res.ok) {
        sub.nudged[w.legIndex] = new Date(now).toISOString();
        delete sub.tries;
        await putPushSub(env, id, sub, meta.exp, now);
        sent++;
      } else if (res && [404, 410, 401, 403].includes(res.status)) {
        // 404 and 410: the phone has gone. 401 and 403: the push service will
        // not take this key for that subscription, which is one made with a
        // key that has since changed, and no later try can succeed. Either
        // way it is forgotten, and the phone registers again when the racer
        // screen is next opened.
        await env.AUTH_KV.delete(PUSH_SUB(id));
        gone.set(id, seen);
      }
      // Anything else (no answer, a 429, a 5xx) is taken to be passing: the
      // next run tries again, NUDGE_TRIES times in all for one station.
    } catch (err) { /* this registration only */ }
  }
  if (gone.size || filled.size) {
    await editPushIndex(env, list => list
      .filter(e => !(gone.has(pushIdOf(e)) && (typeof e === 'string' ? undefined : e.exp) === gone.get(pushIdOf(e))))
      .map(e => typeof e === 'string' && filled.has(e) ? filled.get(e) : e));
  }
  return { checked, sent };
}

// POST /media/delete  { id, slug }
async function handleMediaDelete(req, env, ctx) {
  if (!mediaEnabled(env)) return json({ error: 'Photos are not configured.' }, { status: 503 }, env, req);
  const session = await requireAuth(req, env);
  if (!session) return json({ error: 'Unauthorized' }, { status: 401 }, env, req);
  let body; try { body = await req.json(); } catch (e) { body = null; }
  const id = body && body.id;
  if (!id) return json({ error: 'Missing id' }, { status: 400 }, env, req);

  const row = (await env.DB.prepare('SELECT * FROM media WHERE id = ?').bind(id).all()).results[0];
  if (!row) return json({ ok: true, alreadyGone: true }, { status: 200 }, env, req);
  const cfg = await loadRaceConfigShared(env, row.slug);
  if (!cfg || !canEditRace(cfg, session.email)) {
    return json({ error: 'Forbidden' }, { status: 403 }, env, req);
  }
  // The row first. An orphaned object is invisible and costs a fraction of a
  // penny; an orphaned row is a broken image on the race page.
  await env.DB.prepare('DELETE FROM media WHERE id = ?').bind(id).run();
  try { await env.DB.prepare('DELETE FROM media_reactions WHERE media_id = ?').bind(id).run(); } catch (e) {}
  try { await env.MEDIA.delete(row.r2_key); } catch (e) {}
  // A photo taken down should leave the race pages as quickly as it arrived.
  if (ctx && ctx.waitUntil) ctx.waitUntil(publishToRace(env, row.slug, 'media'));
  return json({ ok: true }, { status: 200 }, env, req);
}

// GET /media-file?k=<key>
// The fallback for a deployment with no bucket hostname yet. Costs a worker
// request per image, which is exactly what MEDIA_BASE_URL exists to avoid, so
// this is the thing that works today rather than the thing to leave running.
async function handleMediaFile(req, env) {
  if (!mediaEnabled(env)) return json({ error: 'Not found' }, { status: 404 }, env, req);
  const url = new URL(req.url);
  const key = url.searchParams.get('k') || '';
  const m = /^races\/([^/]+)\/media\/[^/]+$/.exec(key);
  if (!m) return json({ error: 'Not found' }, { status: 404 }, env, req);

  const seen = await mediaViewer(req, env, m[1], url.searchParams.get('t'));
  if (seen.error) return seen.error;

  const obj = await env.MEDIA.get(key);
  if (!obj) return json({ error: 'Not found' }, { status: 404 }, env, req);
  return new Response(obj.body, {
    headers: {
      'Content-Type': (obj.httpMetadata && obj.httpMetadata.contentType) || 'application/octet-stream',
      'Cache-Control': 'public, max-age=31536000, immutable',
      ...corsHeaders(env, req)
    }
  });
}

// Everything a race's photos consist of, for the delete path. Called there
// rather than left to a sweeper: a deleted race that leaves its photographs on
// a public bucket has not been deleted.
async function deleteRaceMedia(env, slug) {
  if (!mediaEnabled(env)) return null;
  try {
    const rows = await env.DB.prepare('SELECT r2_key FROM media WHERE slug = ?').bind(slug).all();
    for (const r of (rows.results || [])) {
      try { await env.MEDIA.delete(r.r2_key); } catch (e) {}
    }
    await env.DB.prepare('DELETE FROM media WHERE slug = ?').bind(slug).run();
    try { await env.DB.prepare('DELETE FROM media_reactions WHERE slug = ?').bind(slug).run(); } catch (e) {}
    return null;
  } catch (e) {
    return e.message || String(e);
  }
}

async function handleArchive(req, env) {
  const session = await requireAuth(req, env);
  if (!session || !session.email) return json({ error: 'Unauthorized' }, { status: 401 }, env, req);
  let body; try { body = await req.json(); } catch (e) { body = {}; }
  const slug = (body && body.slug) || '';
  if (!slug || slug.includes('/')) return json({ error: 'Missing slug' }, { status: 400 }, env, req);
  const cfg = await loadRaceConfigNow(env, slug);
  if (!cfg) return json({ error: 'Not found' }, { status: 404 }, env, req);
  if (session.role !== 'admin' && !WRITING_ROLES.has(roleForRace(cfg, session.email))) {
    return json({ error: 'Only somebody who works this race can archive it' }, { status: 403 }, env, req);
  }
  return json(await archiveRace(env, slug), {}, env, req);
}

// The hub's list as it should be stored when an account that is not an admin
// writes it: the stored list, with the caller's version of an entry taken only
// for a race the caller can edit, or made a moment ago. Adding, changing and
// removing are all the same question. Everything else, including the order
// and any entry the caller left out or altered, is the stored copy.
//
// The caller's lastUpdated is taken, being a time and nothing more; any other
// field beside the list is the stored one. Returns the document and the slugs
// whose entries are the caller's.
const INDEX_CHANGES_PER_WRITE = 25;
async function ownIndexChanges(env, session, sent) {
  const r = await githubGetJson(env, 'races/index.json');
  const stored = (r.data && typeof r.data === 'object' && !Array.isArray(r.data)) ? r.data : {};
  const storedRaces = Array.isArray(stored.races) ? stored.races : [];
  const slugOf = (e) => (e && typeof e === 'object' && !Array.isArray(e) && validSlug(e.slug)) ? e.slug : null;
  const want = new Map();
  for (const e of sent.races) {
    const slug = slugOf(e);
    if (slug && !want.has(slug)) want.set(slug, e);
  }
  // Each answer costs a read of the race, and how many are asked for is up to
  // whoever sent the list. A page changes one entry at a time, so past a
  // couple of dozen the rest are answered no without being looked up.
  const answers = new Map();
  const mayChange = async (slug) => {
    if (!answers.has(slug)) {
      if (answers.size >= INDEX_CHANGES_PER_WRITE) return false;
      const cfg = await loadRaceConfigNow(env, slug);
      answers.set(slug, cfg ? canEditRace(cfg, session.email)
                            : await createdBySession(env, slug, session.email));
    }
    return answers.get(slug);
  };
  const races = [], own = new Set(), seen = new Set();
  for (const e of storedRaces) {
    const slug = slugOf(e);
    if (!slug || seen.has(slug)) { races.push(e); continue; }
    seen.add(slug);
    const w = want.get(slug);
    if (w && JSON.stringify(w) === JSON.stringify(e)) { races.push(e); continue; }
    if (!(await mayChange(slug))) { races.push(e); continue; }
    if (w) { races.push(w); own.add(slug); }
  }
  for (const [slug, w] of want) {
    if (seen.has(slug) || !(await mayChange(slug))) continue;
    races.push(w); own.add(slug);
  }
  const doc = Object.assign({}, stored, { races });
  if (typeof sent.lastUpdated === 'string' && !isNaN(Date.parse(sent.lastUpdated))) {
    doc.lastUpdated = new Date(sent.lastUpdated).toISOString();
  }
  return { doc, own };
}

// The two things a settings save may change on the access list: which account
// a runner is, and which crew look after which runner. Put onto the list as
// it is stored now, not as it was when the request began.
//
// It used to write the whole list back from the copy read at the start of the
// request, so a person taken off the race while somebody else's settings save
// was under way was put back on by it, with the role they had. Found in
// review, 2026-11-12. Who made the race, who is on it and whether the team
// may invite are not a settings save's to write, and no longer pass through
// one.
//
// `loaded` is the list this request read, used only when nothing is stored
// at all: a race from before the list moved to KV, whose list was in the file
// this save has just replaced.
async function saveRunnerLinks(env, slug, loaded, change) {
  const acl = (await readAcl(env, slug)) || aclFromConfig(loaded);
  const crew = Object.assign({}, change.crew);
  // A runner saved with no crew list at all keeps the one they have.
  for (const id of change.keepCrewFor) {
    if (acl.runnerCrew[id]) crew[id] = acl.runnerCrew[id];
  }
  await writeAcl(env, slug, Object.assign({}, acl, { runnerEmails: change.links, runnerCrew: crew }));
}

async function handleCommit(req, env, ctx) {
  const session = await requireAuth(req, env);
  if (!session || !session.email) return json({ error: 'Unauthorized' }, { status: 401 }, env, req);

  let body;
  try { body = await req.json(); }
  catch (e) { return json({ error: 'Invalid JSON' }, { status: 400 }, env, req); }
  const { path, sha, message } = body || {};
  const content0 = body && body.content;
  if (!path || typeof content0 !== 'string' || !message) {
    return json({ error: 'Missing path, content, or message' }, { status: 400 }, env, req);
  }

  // Who a race belongs to, who is on it, and who can see it. These never
  // change through a file write. The client legitimately PUTs the whole
  // config.json to save units or the roster of runners, and it round-trips
  // whatever it read; letting a writer's copy of these fields win would mean
  // anyone who can log a split could also write themselves in as the creator,
  // hand out access, or make a private race public. They change only through
  // the access endpoints, which check the right thing.
  const ACL_FIELDS = ['createdBy', 'people', 'editors', 'viewers', 'teamCanInvite', 'joined', 'visibility'];
  // Added by handleGet for the caller's benefit. A client that reads a config
  // and writes it back would otherwise persist one person's role into the file
  // everybody reads.
  const INJECTED_FIELDS = ['myRole', 'held'];

  let content = content0;
  // Set when this write is the config.json that brings a race into existence,
  // so the grant above can be recorded once GitHub has accepted it.
  let isCreation = false;
  let creationSlug = null;
  // The access list lifted off a creating write, stored once GitHub accepts it.
  let creationAcl = null;
  // An access list lifted off an ordinary config write, stored once it lands.
  let aclUpdate = null;
  // A race name to hold for review, or a held race renamed to a name that
  // passes and so to let go, once the write has landed.
  let holdAfter = null;
  let releaseAfter = null;
  // The race as it stands, lifted out of the ACL check below. The Discord
  // announcement needs the visibility and the course shape, and a data.json
  // write carries neither.
  let liveCfg = null;

  // Path allowlist + ACL check.
  if (path === 'races/index.json') {
    // The hub manifest is written by any signed-in user (the wizard writes
    // it when creating a public race), and the pages send the whole file.
    // Private races are never registered there; setup.html omits them from
    // the entry it appends.
    //
    // What is kept of that file is another matter. It used to be stored as
    // sent, so any account could take somebody else's race off the hub,
    // rewrite its entry, or empty the list. Found in review, 2026-11-12. An
    // account's write now changes only the entries of races it can edit, and
    // every other entry is the stored one whatever was sent: see
    // ownIndexChanges. A site admin still writes the file whole.
    //
    // Nor are races held for review listed, whoever writes the list: the
    // entry is dropped here rather than trusted to every page that writes
    // one. An entry naming a race with a name that trips the check is dropped
    // too, and holds that race. Only an entry the caller was allowed to write
    // can do that, or the list would be a way to put anybody's race on hold.
    const isAdmin = session.role === 'admin';
    let idx = null;
    try { idx = JSON.parse(content); } catch (e) { idx = null; }
    const listed = !!idx && typeof idx === 'object' && Array.isArray(idx.races);
    let own = null;
    if (!isAdmin) {
      if (!listed) return json({ error: 'races/index.json must be an object with a races list' }, { status: 400 }, env, req);
      let merged;
      try { merged = await ownIndexChanges(env, session, idx); }
      catch (e) {
        if (e && (e.aclUnavailable || e.raceUnavailable)) throw e;
        return json({ error: `Could not read the race list just now: ${e && e.message ? e.message : e}`, retryable: true },
          { status: 503 }, env, req);
      }
      idx = merged.doc; own = merged.own;
    }
    if (listed && env.AUTH_KV) {
      const held = new Set((await heldHolds(env)).map(h => h.slug));
      const keep = [];
      for (const e of idx.races) {
        const s0 = e && typeof e.slug === 'string' ? e.slug : null;
        if (s0 && held.has(s0)) continue;
        // Somebody else's entry, carried over as stored: not this caller's
        // name to answer for.
        if (own && !own.has(s0)) { keep.push(e); continue; }
        const words = await nameHoldWords(env, s0, e && e.name);
        if (words.length) {
          if (s0) await holdRace(env, s0, e.name, words, session.email);
          continue;
        }
        keep.push(e);
      }
      if (keep.length !== idx.races.length) {
        idx.races = keep;
        if (isAdmin) content = JSON.stringify(idx, null, 2) + '\n';
      }
    }
    // What is stored is the list as worked out here, never the text sent.
    if (!isAdmin) content = JSON.stringify(idx, null, 2) + '\n';
  } else if (isRacePath(path)) {
    const slug = racePathSlug(path);
    creationSlug = slug;
    const raceCfg = await loadRaceConfigNow(env, slug);
    liveCfg = raceCfg;
    if (!raceCfg) {
      // Brand-new race: only allow writes to files under this slug if the body
      // looks like a self-creation. The wizard writes config.json first, then
      // data.json/course.gpx. For non-config writes against a missing race we
      // reject to prevent slug-squatting, unless this same session created the
      // race moments ago and GitHub has not caught up yet.
      if (!path.endsWith('/config.json')) {
        if (!(await createdBySession(env, slug, session.email))) {
          return json({ error: 'Race not found' }, { status: 404 }, env, req);
        }
      } else {
        isCreation = true;
      }
      // For the initial config.json write, trust the body, the wizard sets
      // createdBy to the session email. If a malicious client lies about
      // createdBy, the worst case is the race is owned by the wrong account;
      // they still had to authenticate to reach this endpoint.
      //
      // It is also the only moment a race's shape is set with nothing to
      // compare against, so the plan is checked here against the creator.
      let created;
      try { created = JSON.parse(content); } catch (e) { created = null; }
      if (created && typeof created === 'object' && !Array.isArray(created)) {
        // The wizard sends createdBy and an empty roster. Both are the access
        // list, so they go to KV and never into the commit.
        creationAcl = {
          createdBy: normalizeEmail(created.createdBy) || normalizeEmail(session.email),
          people: racePeople(created),
          teamCanInvite: !!created.teamCanInvite,
          runnerEmails: runnerLinksFromConfig(created),
          runnerCrew: runnerCrewFromConfig(created)
        };
        if (badRunnerId(created.runners)) {
          return json({ error: 'A racer id cannot contain quotes or angle brackets' }, { status: 400 }, env, req);
        }
        for (const f of ACL_FIELDS) if (f !== 'visibility') delete created[f];
        for (const f of INJECTED_FIELDS) delete created[f];
        created.runners = runnersWithoutAddresses(created.runners);
        content = JSON.stringify(created, null, 2) + '\n';
        const words = await nameHoldWords(env, slug, created.name);
        if (words.length) holdAfter = { name: created.name, words };
        const ent = entitlementsFor(await lookupUser(env, session.email));
        if (created.visibility === 'private' && !ent.privateRaces) {
          return json({
            error: `Private races are a Pro feature. You are on the ${PLANS[ent.plan].label} plan.`,
            code: 'plan_limit', limit: 'privateRaces', plan: ent.plan
          }, { status: 402 }, env, req);
        }
        if (overCap(ent.maxRunnersPerRace, (created.runners || []).length, 0)) {
          return json({
            error: `The ${PLANS[ent.plan].label} plan allows ${ent.maxRunnersPerRace} runner per race.`,
            code: 'plan_limit', limit: 'maxRunnersPerRace', plan: ent.plan
          }, { status: 402 }, env, req);
        }
      }
    } else if (!canEditRace(raceCfg, session.email) && !asSiteAdmin(env, session)) {
      return json({ error: 'Forbidden, no write access on this race' }, { status: 403 }, env, req);
    } else if (path.endsWith('/config.json')) {
      let submitted;
      try { submitted = JSON.parse(content); }
      catch (e) { return json({ error: 'config.json must be valid JSON' }, { status: 400 }, env, req); }
      if (!submitted || typeof submitted !== 'object' || Array.isArray(submitted)) {
        return json({ error: 'config.json must be an object' }, { status: 400 }, env, req);
      }
      // Only ids this save introduces: a race that somehow holds one already
      // can still be saved, and so can be repaired.
      const knownIds = new Set((raceCfg.runners || []).map(r => r && String(r.id)));
      if (badRunnerId((Array.isArray(submitted.runners) ? submitted.runners : []).filter(r => r && !knownIds.has(String(r.id))))) {
        return json({ error: 'A racer id cannot contain quotes or angle brackets' }, { status: 400 }, env, req);
      }
      const ent = await raceOwnerEntitlements(env, raceCfg);
      const wantRunners = (submitted.runners || []).length;
      const haveRunners = (raceCfg.runners || []).length;
      if (overCap(ent.maxRunnersPerRace, wantRunners, haveRunners)) {
        return json({
          error: `This race is on the ${PLANS[ent.plan].label} plan, which allows ${ent.maxRunnersPerRace} runner. Upgrade to add more.`,
          code: 'plan_limit', limit: 'maxRunnersPerRace', plan: ent.plan
        }, { status: 402 }, env, req);
      }
      // visibility stays in the file: it is not about a person, and a reader
      // arriving from Pages needs it. Everything else here names people, and
      // people do not belong in a file the whole internet can read. The access
      // list lives in KV now, so these are dropped rather than carried over.
      submitted.visibility = raceCfg.visibility === undefined
        ? submitted.visibility : raceCfg.visibility;
      // Pinned for the same reason visibility is: it is a fact about what has
      // already happened to this race, not a setting, and a client that writes
      // a fresh object rather than the one it read would otherwise erase it.
      if (raceCfg.everPublic) submitted.everPublic = true;
      for (const f of ACL_FIELDS) if (f !== 'visibility') delete submitted[f];
      for (const f of INJECTED_FIELDS) delete submitted[f];
      // The runner-to-account link is an address too. It is kept, in KV, and
      // taken out of the file. A writer can still change it: that is what the
      // settings page does when somebody picks who a runner is.
      const links = runnerLinksFromConfig(submitted);
      // A runner saved with no crew list at all keeps the one they had: only a
      // page that knows about assignments sends one, and an empty list is how
      // it clears them. A page from before this existed cannot wipe them.
      const crew = runnerCrewFromConfig(submitted);
      const keepCrewFor = (Array.isArray(submitted.runners) ? submitted.runners : [])
        .filter(r => r && r.id && r.crew === undefined).map(r => r.id);
      submitted.runners = runnersWithoutAddresses(submitted.runners);
      // Only these two. The rest of the access list is read again when this
      // is stored: see saveRunnerLinks.
      aclUpdate = { links, crew, keepCrewFor };
      content = JSON.stringify(submitted, null, 2) + '\n';
      // A rename is checked as a new race's name is. One that passes lets go
      // of a race held for its old name.
      if (String(submitted.name || '') !== String(raceCfg.name || '')) {
        const words = await nameHoldWords(env, slug, submitted.name);
        if (words.length) holdAfter = { name: submitted.name, words };
        else if (await loadHold(env, slug)) releaseAfter = submitted;
      }
    }
  } else {
    return json({ error: 'Forbidden path' }, { status: 403 }, env, req);
  }

  // After the write has landed, and before the Discord post is queued, which
  // reads the hold. A race renamed to a name that does not pass comes off the
  // hub at once, rather than whenever its settings page next writes the list.
  const applyNameHold = async () => {
    if (holdAfter) {
      await holdRace(env, creationSlug, holdAfter.name, holdAfter.words, session.email);
      if (!isCreation) await unlistHeld(env, creationSlug, session.email);
    }
    if (releaseAfter) await releaseHold(env, creationSlug, releaseAfter, session.email);
  };

  // D1 as the authority, for a race file with a version column to guard. Everything after this point that matters, the
  // creation grant, the access list, the Discord post and the live push, runs
  // exactly the same way: only where the bytes landed has changed.
  if (isRacePath(path)) {
    const failed = await commitToD1(env, path, content, session.email, sha);
    if (failed && !failed.passthrough) {
      return json({ error: failed.error }, { status: failed.status }, env, req);
    }
    if (!failed) {
      if (isCreation) await noteRaceCreated(env, creationSlug, session.email);
      if (isCreation && creationAcl) {
        try { await writeAcl(env, creationSlug, creationAcl); } catch (e) { /* falls back to the file */ }
      }
      if (aclUpdate && creationSlug) {
        try { await saveRunnerLinks(env, creationSlug, liveCfg, aclUpdate); } catch (e) { /* the links wait for the next save */ }
      }
      await purgeReadCache(env, path);
      await applyNameHold();
      if (ctx && ctx.waitUntil) {
        ctx.waitUntil(announceCommit(env, path, content, liveCfg, isCreation));
        ctx.waitUntil(publishChange(env, path));
        ctx.waitUntil(archiveIfDone(env, creationSlug || racePathSlug(path)));
        ctx.waitUntil(dropRemovedCourseFiles(env, path, liveCfg, content));
      }
      // The shape the client already knows. It reads the status and nothing
      // else: mutateJson returns the document it wrote, because reading a file
      // back straight after writing it was never reliable anyway. Plus held,
      // for the wizard to say why the race is not on the hub.
      return json({ content: { path }, ...(holdAfter ? { held: true } : {}) }, { status: 200 }, env, req);
    }
    // passthrough: course.gpx and friends still go to git below.
  }

  // The one file of an unlisted race that was still being published.
  //
  // config.json and data.json moved to the database and the roster moved to
  // KV, and this went on being committed to a public repository the whole
  // time: the course of a race somebody deliberately kept off the hub, at a
  // guessable path, readable by anybody who looked. A GPX is also the most
  // revealing file a race has, because it is a list of coordinates.
  //
  // R2, which the photographs already use. Reads come back through /get, which
  // checks the access list. A public race keeps going to git: it is public,
  // the static path costs the worker nothing, and a spectator with no account
  // gets the map without a round trip.
  //
  // Hung on visibility, not on where the race's JSON goes: whether an
  // unlisted race's coordinates go into a public repository is its own
  // question, and worker/test/course-privacy.mjs holds it on its own.
  if (isCoursePath(path) &&
      String((liveCfg && liveCfg.visibility) || 'public') !== 'public') {
    if (!env.MEDIA) {
      return json({ error: 'A private race needs the media bucket for its course.' },
        { status: 503 }, env, req);
    }
    if (!env.AUTH_KV) {
      return json({ error: 'A private race needs the key store for its course.' },
        { status: 503 }, env, req);
    }
    await putPrivateCourse(env, racePathSlug(path), courseFileName(path), content);
    await purgeReadCache(env, path);
    return json({ content: { path } }, { status: 200 }, env, req);
  }

  const ghUrl = `https://api.github.com/repos/${env.GITHUB_OWNER}/${env.GITHUB_REPO}/contents/${ghPath(path)}`;
  const ghBody = {
    message: commitMessage(message),
    branch: env.GITHUB_BRANCH || 'main',
    content: utf8ToBase64(content)
  };
  if (sha) ghBody.sha = sha;

  const res = await fetch(ghUrl, {
    method: 'PUT',
    headers: {
      Authorization: `token ${env.GITHUB_TOKEN}`,
      Accept: 'application/vnd.github.v3+json',
      'Content-Type': 'application/json',
      'User-Agent': 'race-dashboard-proxy'
    },
    body: JSON.stringify(ghBody)
  });
  const text = await res.text();
  // Only once GitHub has actually taken the file: a grant for a write that
  // failed would authorise data.json against a race that does not exist.
  if (res.ok && isCreation) await noteRaceCreated(env, creationSlug, session.email);
  // Only after the file lands: an access list for a race that failed to be
  // created would outlive nothing and confuse the next attempt at the slug.
  if (res.ok && isCreation && creationAcl) {
    try { await writeAcl(env, creationSlug, creationAcl); } catch (e) { /* falls back to the file */ }
  }
  if (res.ok && aclUpdate && creationSlug) {
    try { await saveRunnerLinks(env, creationSlug, liveCfg, aclUpdate); } catch (e) { /* the links wait for the next save */ }
  }
  // The mirror, last and on purpose. git has already accepted the write and the
  // caller is about to be told it worked, because it did. Nothing reads D1 yet,
  // so this cannot change what anybody sees; when it disagrees, the admin page
  // is what says so.
  // GitHub's PUT response names the blob it just made. That sha is what the
  // next writer sends back as their concurrency guard, so the mirror has to
  // hold the same one or a read served from it would break every write.
  let newSha = null;
  if (res.ok) { try { newSha = (JSON.parse(text).content || {}).sha || null; } catch (e) {} }
  if (res.ok) await mirrorToD1(env, path, content, session.email, newSha);
  if (res.ok) await applyNameHold();
  // The cached copy is now wrong. Dropping it means a press is visible on the
  // next poll rather than up to CACHE_TTL_S later, at least in this colo.
  if (res.ok) await purgeReadCache(env, path);
  // After everything, and outside the response. waitUntil keeps the worker
  // alive for it without the caller waiting on it, so a slow or down Discord
  // costs a crew member nothing. Without a ctx (the tests call fetch directly)
  // it is simply skipped.
  if (res.ok && ctx && ctx.waitUntil) {
    ctx.waitUntil(announceCommit(env, path, content, liveCfg, isCreation));
    ctx.waitUntil(publishChange(env, path));
    ctx.waitUntil(dropRemovedCourseFiles(env, path, liveCfg, content));
  }
  return new Response(text, {
    status: res.status,
    headers: { 'Content-Type': 'application/json', ...corsHeaders(env, req) }
  });
}

// ---------- serving a read from the mirror ----------
// D1 first whenever there is a D1, git on a miss, never an error: a race the
// mirror has not seen is served the way it always was rather than 404ing at a
// crew member who is standing at an aid station.
//
// This was a READ_FROM_D1 switch until 2026-09-30. Once writes went to D1 and
// nowhere else, a read that skipped D1 could only find git's copy, which for a
// running race is nothing and for a finished one is the archive: a missing
// line in wrangler.toml would have frozen every race page at whatever git
// last held, while crew presses kept landing where nobody was reading. Reads
// and writes now agree without anybody having to set both.
function d1Enabled(env) {
  return !!(env && env.DB);
}

// The Contents API envelope the client already knows how to read. Same shape
// whether it came from GitHub or from here, so nothing downstream has to care.
function contentsEnvelope(path, text, sha) {
  return JSON.stringify({
    name: path.split('/').pop(), path, sha, size: text.length,
    content: utf8ToBase64(text), encoding: 'base64'
  });
}

// Returns the envelope, or null to mean "not mirrored, go and ask git".
async function readFromD1(env, path) {
  if (!d1Enabled(env) || !env.DB) return null;
  const slug = racePathSlug(path);
  if (!slug) return null;
  const isConfig = path.endsWith('/config.json');
  if (!isConfig && !path.endsWith('/data.json')) return null;
  try {
    const r = (await env.DB.prepare(
      'SELECT config, config_sha, data, data_sha FROM races WHERE slug = ?'
    ).bind(slug).all()).results[0];
    if (!r) return null;
    const text = isConfig ? r.config : r.data;
    const sha = isConfig ? r.config_sha : r.data_sha;
    // A row seeded by a data write before its config carries a placeholder
    // config, and a sha of null would drop the next writer's guard. Either
    // one means git is still the better answer.
    if (!text || text === '{}' || !sha) return null;
    return contentsEnvelope(path, text, sha);
  } catch (e) {
    return null;
  }
}

// ---------- the published copy ----------
// A public race, served to anybody, with nothing in the answer that depends on
// who asked. That last part is the whole point rather than a detail: /get
// personalises a config with the caller's role, so its answer can never be
// shared between two callers and nothing in front of the worker can ever cache
// it. This one is byte-identical for every reader of the same race, which is
// what makes an ETag safe to hand out and a cache safe to put in front of it.
//
// Deliberately a separate route and not a flag on /get. "Same answer for
// everyone" has to be a property of the address, because the address is what a
// shared cache keys on. A query parameter that quietly changed the answer for
// a signed-in caller would be a cache poisoning bug, not a feature.
//
// What this replaces: a signed-out spectator read the file the site publishes,
// which only changes when the site rebuilds, measured at 20 to 30 seconds. The
// mirror behind this endpoint is written during the commit itself.
async function handlePublicRead(req, env) {
  const url = new URL(req.url);
  const path = url.searchParams.get('path') || '';
  if (!path || !isRacePath(path)) {
    return json({ error: 'Not found' }, { status: 404 }, env, req);
  }
  const slug = racePathSlug(path);
  const cfg = await loadRaceConfigShared(env, slug);
  // A race that is not public is answered exactly as one that does not exist.
  // "Forbidden" would confirm the slug to anybody who guessed it, and an
  // unlisted race's whole protection is that its address is not known.
  if (!cfg || cfg.visibility !== 'public') {
    return json({ error: 'Not found' }, { status: 404 }, env, req);
  }

  const mirrored = await readFromD1(env, path);
  const res = mirrored ? new Response(mirrored, { status: 200 }) : await githubGetShared(env, path);
  if (res.status !== 200) return json({ error: 'Not found' }, { status: 404 }, env, req);
  let text = mirrored || await res.text();

  // The anonymous view of a config, which is the one /get already hands a
  // reader who is nobody: a null role, and the roster left exactly as stored.
  // Kept in step with that branch on purpose. If the two ever disagree, this
  // is the one that is wrong, because /get is what a signed-in reader sees.
  if (path.endsWith('/config.json')) {
    try {
      const env0 = JSON.parse(text);
      const c = JSON.parse(base64ToUtf8(env0.content));
      c.myRole = null;
      env0.content = utf8ToBase64(JSON.stringify(c, null, 2) + '\n');
      text = JSON.stringify(env0);
    } catch (e) { /* hand back what the store gave us */ }
  }

  // The git blob sha changes exactly when the content does, which is what an
  // ETag has to promise. Weak, because the body above is re-serialised rather
  // than passed through byte for byte.
  let sha = null;
  try { sha = (JSON.parse(text) || {}).sha || null; } catch (e) {}
  const etag = sha ? `W/"pub-${sha}"` : null;
  const headers = {
    'Content-Type': 'application/json',
    // Short and shared. One spectator polling every five seconds mostly gets a
    // 304 with no body; a second spectator on the same race inside the window
    // does not reach the store at all. Long enough to be worth having, short
    // enough that nobody watching a race is looking at a stale split.
    'Cache-Control': 'public, max-age=3',
    ...corsHeaders(env, req)
  };
  if (etag) headers.ETag = etag;

  const seen = req.headers.get('If-None-Match');
  if (etag && seen && seen.split(',').some(v => v.trim() === etag)) {
    return new Response(null, { status: 304, headers });
  }
  return new Response(text, { status: 200, headers });
}

async function handleGet(req, env) {
  const url = new URL(req.url);
  const path = url.searchParams.get('path');
  const shareToken = url.searchParams.get('t');
  if (!path) return json({ error: 'Missing path' }, { status: 400 }, env, req);

  let sessionEmail = null;
  const session = await requireAuth(req, env);
  if (session && session.email) sessionEmail = session.email;
  // The config with its access list attached, kept from the check below so the
  // caller's role is worked out against the roster rather than against the
  // file, which no longer carries one.
  let aclCfg = null;

  // ACL check
  if (path === 'races/index.json') {
    // Public manifest: accessible to anyone with a session OR with a share token.
    // (Anonymous public access happens via GitHub Pages directly, not the worker.)
    if (!sessionEmail && !shareToken) {
      return json({ error: 'Unauthorized' }, { status: 401 }, env, req);
    }
  } else if (isRacePath(path)) {
    const slug = racePathSlug(path);
    aclCfg = await loadRaceConfigShared(env, slug);
    const raceCfg = aclCfg;
    if (!raceCfg) return json({ error: 'Not found' }, { status: 404 }, env, req);
    let allowed = false;
    if (sessionEmail && canViewRace(raceCfg, sessionEmail)) allowed = true;
    if (!allowed && asSiteAdmin(env, session)) allowed = true;
    if (!allowed && shareToken && env.AUTH_KV) {
      const raw = await env.AUTH_KV.get('share:' + shareToken);
      if (raw) {
        try {
          const sh = JSON.parse(raw);
          if (sh.slug === slug && (!sh.expiresAt || sh.expiresAt > Date.now())) {
            allowed = true;
          }
        } catch (e) {}
      }
    }
    if (!allowed && raceCfg.visibility === 'public') allowed = true;
    if (!allowed) {
      return json({ error: sessionEmail ? 'Forbidden, not invited to this race' : 'Unauthorized' },
        { status: sessionEmail ? 403 : 401 }, env, req);
    }
  } else {
    return json({ error: 'Forbidden path' }, { status: 403 }, env, req);
  }

  // An unlisted race's course is in R2 rather than in a public repository: see
  // the write path in handleCommit. Checked before the mirror, because the
  // mirror has no column for it and git is exactly where it must not be.
  if (isCoursePath(path) && env.MEDIA) {
    const obj = await getPrivateCourse(env, racePathSlug(path), courseFileName(path));
    if (obj) {
      // The shape every other read of this endpoint hands back, so the client
      // needs to know nothing about where a course file lives.
      return json({
        name: courseFileName(path), path, sha: obj.etag || '',
        size: obj.size || 0, encoding: 'base64',
        content: utf8ToBase64(await obj.text())
      }, { status: 200 }, env, req);
    }
  }

  // The mirror answers if it can, and git answers if it cannot. A miss here
  // is not a failure; it is a race the mirror has not caught up with.
  const mirrored = await readFromD1(env, path);
  const res = mirrored ? new Response(mirrored, { status: 200 }) : await githubGetShared(env, path);
  let text = mirrored || await res.text();

  // A race config carries the roster, and the roster is a list of people's
  // email addresses. Nobody reading a race needs anyone's address but their
  // own role in it, so the copy handed back gains myRole. The stored copy is
  // untouched here; taking the roster out of it is the next change, and this
  // one has to ship first so that clients already know where to look.
  //
  // Computed per request, deliberately outside the shared cache above, because
  // it is the one part of the answer that differs by caller.
  if (res.status === 200 && isRacePath(path) && path.endsWith('/config.json')) {
    try {
      const env0 = JSON.parse(text);
      const cfg = JSON.parse(base64ToUtf8(env0.content));
      cfg.myRole = sessionEmail ? roleForRace(aclCfg || cfg, sessionEmail) : null;
      // Somebody on the race, or linked to one of its runners, reading it
      // while signed in for the first time: that is them joining it. Looked up
      // on the list already loaded, so it costs nothing on any later read. An
      // admin passing through, or a stranger reading a public race, has not
      // joined anything.
      if (sessionEmail && aclCfg && !hasJoined(aclCfg, sessionEmail)) {
        const me = normalizeEmail(sessionEmail);
        if (cfg.myRole !== null || (aclCfg.runners || []).some(r => r && normalizeEmail(r.email) === me)) {
          try { await markJoined(env, racePathSlug(path), me); } catch (e) { /* the next read tries again */ }
        }
      }
      // Not 'owner'. An admin may work this race and is still not the person
      // whose race it is: deleting it, and handing out access to it, stay with
      // them. The client reads this as a writing role and nothing more.
      if (cfg.myRole === null && asSiteAdmin(env, session)) cfg.myRole = 'admin';
      // Held for review, told to the people who run the race so the page can
      // say why it is not on the hub. Nobody else is told, or needs to be.
      if (WRITING_ROLES.has(cfg.myRole) || cfg.myRole === 'admin') {
        if (await loadHold(env, racePathSlug(path))) cfg.held = true;
      }
      // Runner-to-account links come back only for somebody who works the
      // race. Crew need them to load a runner's goals and racer mode needs
      // them to know whose splits it is showing. A viewer does not, and an
      // anonymous reader certainly does not, so for them the addresses stay
      // where they now live, which is out of sight.
      if (aclCfg && (WRITING_ROLES.has(cfg.myRole) || cfg.myRole === 'admin')) cfg.runners = aclCfg.runners;
      env0.content = utf8ToBase64(JSON.stringify(cfg, null, 2) + '\n');
      text = JSON.stringify(env0);
    } catch (e) { /* hand back exactly what GitHub gave us */ }
  }

  return new Response(text, {
    status: res.status,
    headers: { 'Content-Type': 'application/json', ...corsHeaders(env, req) }
  });
}

// ---------- outbound mail ----------
// One place that knows how to put a message on the wire, so the operator
// notification and the invite and reset mails cannot drift apart.
//
// Returns null on success or a reason string on failure. Deliberately not
// throwing: some callers must not fail because mail did, and the ones that
// tell an admin "it has been sent" need the reason to show instead.
//
// Two transports, and which one is in use decides what the product can do.
//
// Cloudflare Email Routing's send binding only delivers to addresses verified
// as destinations on the account, which is the right shape for telling the
// operator something happened and no shape at all for inviting somebody. It
// cannot mail a stranger, and a stranger is who every invite goes to. That is
// why invites went out by hand, pasted into a mail client.
//
// RESEND_API_KEY switches it to a real sender: any recipient, DKIM signed,
// bounces handled by somebody whose job it is. Set the secret and the worker
// starts sending for real on the next request, no deploy; remove it and the
// binding takes over again, which is the whole of the rollback.
//
// The binding is kept rather than deleted on purpose. It costs nothing while
// unused, it needs no third party to be up, and it is what still reaches the
// operator's own inbox if the Resend key is ever revoked or the free tier is
// exhausted mid-race.
//
// Returns null on success or a reason string on failure. Deliberately not
// throwing: some callers must not fail because mail did, and the ones that
// tell an admin "it has been sent" need the reason to show instead.
async function sendMail(env, { to, from, subject, html, text }) {
  const sender = from || env.NOTIFY_FROM;
  if (!sender) return 'no from-address is set on the worker';
  if (env.RESEND_API_KEY) return sendViaResend(env, { to, sender, subject, html, text });
  if (!env.EMAIL) return 'the worker has no mail transport: set RESEND_API_KEY or bind EMAIL';
  try {
    await env.EMAIL.send({ to, from: sender, subject, html, ...(text ? { text } : {}) });
    return null;
  } catch (e) {
    return (e && e.message) ? e.message : String(e);
  }
}

// A display name, because an inbox showing "invites@sendoff.run" and an inbox
// showing "SendOff" are not the same mail to the person deciding in half a
// second whether this is a phishing attempt. The address is left alone if it
// already carries one.
function mailSenderName(env, address) {
  if (/</.test(address)) return address;
  return `${env.MAIL_FROM_NAME || 'SendOff'} <${address}>`;
}

async function sendViaResend(env, { to, sender, subject, html, text }) {
  try {
    const res = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${env.RESEND_API_KEY}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        from: mailSenderName(env, sender),
        to: [to],
        subject,
        ...(html ? { html } : {}),
        // Sent rather than left to be generated. The plain-text part is
        // written alongside each message and says the same thing in the same
        // order; a machine translation of the HTML would not.
        ...(text ? { text } : {})
      })
    });
    if (res.ok) return null;
    // The reason is shown to an operator who has to decide what to do next,
    // so it carries the status and whatever the API said rather than "failed".
    // Capped because it ends up in a UI, and a stack trace in a status line
    // helps nobody.
    let detail = '';
    try {
      const body = await res.json();
      detail = (body && (body.message || body.name)) || '';
    } catch (e) { /* not JSON; the status carries it */ }
    return `Resend refused it (${res.status})${detail ? ': ' + String(detail).slice(0, 200) : ''}`;
  } catch (e) {
    // A network failure reaching Resend, which is not the same thing as Resend
    // rejecting the mail and should not read as though it were.
    return `Could not reach Resend: ${(e && e.message) ? e.message : String(e)}`;
  }
}

// Whether this worker can mail somebody who has never heard of it. The admin
// page asks before offering to send: with only the Email Routing binding every
// invite to a real person fails, and an error banner on every invite is worse
// than a copy button that works.
function mailTransport(env) {
  if (env && env.RESEND_API_KEY) return 'resend';
  if (env && env.EMAIL) return 'routing';
  return 'none';
}

// An invite comes from invites@, because that is what it is. Everything else,
// a password reset or a note to the operator, comes from info@ where it is
// configured: "invites@" on a reset mail reads like the wrong department
// answered. Falls back to the invite address so a worker without INFO_FROM
// still sends rather than refusing.
function mailFrom(env, kind) {
  return kind === 'invite' ? env.NOTIFY_FROM : (env.INFO_FROM || env.NOTIFY_FROM);
}

// Email is not the web: no flexbox, no CSS variables, no stylesheet, and
// Gmail strips SVG outright, so the wordmark ships as a PNG. Tables and inline
// styles only, 600px wide, and it has to still read if images are blocked,
// which is the default in plenty of clients.
//
// The band at the top is the brand's dark ground; the body below is light.
// A wholly dark mail gets mangled by clients that invert for dark mode, and
// gives light-mode readers a slab of black. A dark header over a light body is
// the shape that survives both.
const MAIL_INK      = '#121A1F';
const MAIL_MUTED    = '#7A8D99';
const MAIL_BAND     = '#0D1117';
const MAIL_PAGE     = '#F5F2EA';
const MAIL_BUTTON   = '#0A5F68';  // holds white text at 7.3:1
const MAIL_LINK     = '#0A8B92';  // the signal colour that works on white

function mailBase(env) {
  return (env.PUBLIC_BASE_URL || 'https://sendoff.run').replace(/\/+$/, '');
}

function mailShell(env, preheader, inner) {
  const base = mailBase(env);
  return `<!doctype html><html><body style="margin:0;padding:0;background:${MAIL_PAGE}">` +
    // Shown in the inbox preview line, never on the page itself.
    `<div style="display:none;max-height:0;overflow:hidden;opacity:0">${escHtml(preheader)}</div>` +
    `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" ` +
      `style="background:${MAIL_PAGE};padding:24px 12px">` +
    `<tr><td align="center">` +
    `<table role="presentation" width="600" cellpadding="0" cellspacing="0" border="0" ` +
      `style="width:100%;max-width:600px;border-collapse:collapse">` +

    // Header band. The alt text carries the name when images are blocked.
    `<tr><td align="left" style="background:${MAIL_BAND};padding:26px 32px;border-radius:6px 6px 0 0">` +
      `<img src="${base}/brand/wordmark-email.png" width="220" height="77" alt="SendOff" ` +
        `style="display:block;border:0;width:220px;height:auto;max-width:100%;` +
        `color:#F0ECE3;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Helvetica,Arial,sans-serif;` +
        `font-size:26px;font-weight:700;letter-spacing:-0.5px">` +
    `</td></tr>` +

    `<tr><td style="background:#FFFFFF;padding:32px;font-family:-apple-system,BlinkMacSystemFont,` +
      `'Segoe UI',Helvetica,Arial,sans-serif;font-size:15px;line-height:1.6;color:${MAIL_INK}">` +
      inner +
    `</td></tr>` +

    `<tr><td style="background:#FFFFFF;padding:0 32px 28px;border-radius:0 0 6px 6px;` +
      `font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Helvetica,Arial,sans-serif">` +
      `<div style="border-top:1px solid #E3DED2;padding-top:16px;font-size:12px;color:${MAIL_MUTED}">` +
        `SendOff, live crew tracking for ultras. ` +
        `<a href="${base}" style="color:${MAIL_LINK};text-decoration:none">sendoff.run</a>` +
      `</div>` +
    `</td></tr>` +

    `</table></td></tr></table></body></html>`;
}

// Built from a table rather than a styled link: Outlook ignores padding on an
// anchor, which would collapse the button to bare underlined text.
function mailButton(url, label) {
  return `<table role="presentation" cellpadding="0" cellspacing="0" border="0" style="margin:24px 0">` +
    `<tr><td align="center" bgcolor="${MAIL_BUTTON}" style="border-radius:4px">` +
    `<a href="${escHtml(url)}" style="display:inline-block;padding:13px 26px;font-family:-apple-system,` +
      `BlinkMacSystemFont,'Segoe UI',Helvetica,Arial,sans-serif;font-size:15px;font-weight:600;` +
      `color:#FFFFFF;text-decoration:none;border-radius:4px">${escHtml(label)}</a>` +
    `</td></tr></table>` +
    // The button is an image-free element, but a blocked or broken renderer
    // still leaves the link reachable as text.
    `<p style="margin:0 0 4px;font-size:12px;color:${MAIL_MUTED}">Or paste this into your browser:</p>` +
    `<p style="margin:0;font-size:12px;word-break:break-all">` +
      `<a href="${escHtml(url)}" style="color:${MAIL_LINK}">${escHtml(url)}</a></p>`;
}

// The two messages an admin sends from the requests queue. Each carries a
// plain-text alternative: some clients prefer it, some people insist on it,
// and a mail with only an HTML part looks worse to a spam filter.
// `name` is whoever the admin wrote it out to, first name only in the
// greeting: "Hi Sam," reads like a person sent it, which one did.
function inviteMail(env, url, days, name) {
  const first = String(name || '').trim().split(/\s+/)[0] || '';
  const h1 = `<h1 style="margin:0 0 14px;font-size:22px;line-height:1.25;color:${MAIL_INK}">` +
             `${first ? escHtml(first) + ', you' : 'You'} are in.</h1>`;
  return {
    subject: 'Your SendOff invite',
    html: mailShell(env, `Set up your account. The link expires in ${days} days.`,
      h1 +
      `<p style="margin:0 0 4px">You asked for an invite to SendOff. Here it is.</p>` +
      mailButton(url, 'Set up your account') +
      `<p style="margin:20px 0 0;font-size:13px;color:${MAIL_MUTED}">The link works once and ` +
      `expires in ${days} days. If you did not ask for this, you can ignore it.</p>`),
    text: `${first ? first + ', you' : 'You'} are in.\n\nYou asked for an invite to SendOff. Set up your account here:\n\n${url}\n\n` +
          `The link works once and expires in ${days} days. If you did not ask for this, you can ignore it.\n\n` +
          `SendOff, live crew tracking for ultras. ${mailBase(env)}\n`
  };
}

function resetMail(env, url, days) {
  const h1 = `<h1 style="margin:0 0 14px;font-size:22px;line-height:1.25;color:${MAIL_INK}">` +
             `Set a new password</h1>`;
  return {
    subject: 'Reset your SendOff password',
    html: mailShell(env, `Choose a new password. The link expires in ${days} days.`,
      h1 +
      `<p style="margin:0 0 4px">Someone asked to reset the password on your SendOff account.</p>` +
      mailButton(url, 'Choose a new password') +
      `<p style="margin:20px 0 0;font-size:13px;color:${MAIL_MUTED}">The link expires in ${days} days. ` +
      `If this was not you, ignore it and your password stays as it is.</p>`),
    text: `Set a new password\n\nSomeone asked to reset the password on your SendOff account. ` +
          `Choose a new one here:\n\n${url}\n\n` +
          `The link expires in ${days} days. If this was not you, ignore it and your password ` +
          `stays as it is.\n\nSendOff, live crew tracking for ultras. ${mailBase(env)}\n`
  };
}

// ---------- Discord ----------
// Posts to a channel webhook when a public race is created and when somebody
// finishes one. Off unless DISCORD_WEBHOOK is set as a secret, so a worker
// that has not opted in runs exactly the code it ran before.
//
// Three rules, and the first is the one that matters:
//
// 1. Only races explicitly marked public are ever announced. An unlisted
//    race's address is the only thing keeping it off the public list, so
//    posting that address into a chat channel is precisely what un-unlists
//    it. The test is `visibility === 'public'` rather than "not private":
//    a config with the field missing is not announced, because a missing
//    field is not consent.
// 2. Nothing here can affect a commit. It runs after the response has been
//    sent, through ctx.waitUntil, and every failure is swallowed. A crew
//    member pressing "check in" at an aid station must never wait on a chat
//    service, and must never be failed by one.
// 3. No mentions, ever. A race name is typed by a user, and a race called
//    "@everyone" would otherwise ping the whole server from inside a message
//    the server trusts.
const DISCORD_SEEN_TTL_DAYS = 365;

function discordEnabled(env) {
  return !!(env && env.DISCORD_WEBHOOK);
}

// Explicit opt-in. See rule 1 above.
function isPublicRace(cfg) {
  return !!(cfg && cfg.visibility === 'public');
}

// How many legs a finished racer has behind them, for either course shape.
// Loops multiply out; segments are counted as written. Zero means the shape
// is unrecognised, and an unrecognised shape announces nothing.
function totalLegs(cfg) {
  const c = (cfg && cfg.course) || {};
  if (cfg && cfg.courseType === 'loops') {
    // Lap by lap, since each loop can have its own aid stations. This used to
    // multiply by the number of segments alone, so a plain loop race came to
    // zero legs and nobody on one was ever announced as finished.
    return aiCrew.legCount(cfg);
  }
  return (c.segments || []).length;
}

const findRunnerIn = (list, id) => (list || []).find(r => r && r.id === id) || null;

// Done: every leg of a race with a set distance, or in a timed race stopped
// by hand or out of time with no lap under way.
function runnerFinished(cfg, runner) {
  if (aiCrew.isTimed(cfg)) return aiCrew.runnerDone(cfg, runner);
  const total = totalLegs(cfg);
  return total > 0 && completedLegs(runner) >= total;
}

// When a runner finished: their last arrival, or when they were stopped.
function finishedAt(runner) {
  const ends = ((runner && runner.legs) || []).map(l => Date.parse(l && l.endTime)).filter(Number.isFinite);
  const last = ends.length ? Math.max(...ends) : NaN;
  const stop = Date.parse(runner && runner.stoppedAt);
  return Number.isFinite(stop) && (!Number.isFinite(last) || stop > last) ? stop : last;
}

// A timed race's result: the distance and the laps.
function timedResult(cfg, runner) {
  const done = ((runner && runner.legs) || []).filter(l => l && l.endTime).map(l => l.index);
  let mi = 0, laps = 0;
  for (const i of done) {
    const d = aiCrew.legAt(cfg, i);
    mi += (d && d.distanceMi) || 0;
    if (d && d.lapEnd) laps++;
  }
  const km = cfg.units && cfg.units.distance === 'km';
  const dist = `${(km ? mi * 1.609344 : mi).toFixed(1)} ${km ? 'km' : 'mi'}`;
  return { distance: dist, laps };
}

function completedLegs(runner) {
  return ((runner && runner.legs) || []).filter(l => l && l.endTime).length;
}

// Anything a user typed, made safe to put in a message: no mentions, no
// newlines to fake structure with, and short enough not to fill a channel.
function forDiscord(v, n) {
  return String(v == null ? '' : v)
    .replace(/[@`*_~|\\]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, n || 120);
}

function elapsedHms(fromIso, toIso) {
  const a = Date.parse(fromIso), b = Date.parse(toIso);
  if (!isFinite(a) || !isFinite(b) || b <= a) return null;
  const s = Math.floor((b - a) / 1000);
  const p = n => String(n).padStart(2, '0');
  return `${p(Math.floor(s / 3600))}:${p(Math.floor(s / 60) % 60)}:${p(s % 60)}`;
}

// Never throws, never retries. A dropped announcement is a dropped
// announcement; the race is unaffected and the data is already safe.
async function postToDiscord(env, content) {
  if (!discordEnabled(env) || !content) return false;
  try {
    const res = await fetch(env.DISCORD_WEBHOOK, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        content: content.slice(0, 1900),
        // Rule 3. Belt and braces: the text is already stripped of @.
        allowed_mentions: { parse: [] }
      })
    });
    return res.ok;
  } catch (e) {
    return false;
  }
}

// Two addresses point at the same race, and which one is posted decides what
// the chat preview looks like.
//
//   /races/<slug>/      a real page per race, made by tools/make-og.py, whose
//                       social tags name that race and whose image is that
//                       race's card. It forwards into the app.
//   /race.html?id=      the app itself. One static file serving every race, so
//                       it can only ever carry one set of preview tags, and
//                       they are the generic ones.
//
// So the share page is posted when it exists. It does not always: make-og.py
// is run by hand, and a race created five minutes ago has never been through
// it. Rather than post a link that 404s, this asks, and falls back.
//
// The check is a HEAD against a static file on a CDN, it runs after the
// response like everything else here, and a failure falls back rather than
// throwing.
async function shareUrl(env, slug) {
  const base = mailBase(env);
  const pretty = `${base}/races/${encodeURIComponent(slug)}/`;
  try {
    const res = await fetch(pretty, { method: 'HEAD' });
    if (res.ok) return pretty;
  } catch (e) { /* fall through */ }
  return `${base}/race?id=${encodeURIComponent(slug)}`;
}

// The day a race starts, where it starts. In its own zone when it has one;
// otherwise the date written in its start time, which carries the offset of
// the place it was set up, rather than UTC's, which puts a 9 PM start in
// Denver on the next day.
function raceDay(iso, zone, opts) {
  const t = iso ? new Date(iso) : null;
  if (!t || isNaN(t)) return null;
  if (zone && typeof zone === 'string') {
    try { return t.toLocaleDateString('en-US', { ...opts, timeZone: zone }); } catch (e) {}
  }
  const m = /^(\d{4}-\d{2}-\d{2})/.exec(String(iso));
  const noon = m ? new Date(m[1] + 'T12:00:00Z') : t;
  return noon.toLocaleDateString('en-US', { ...opts, timeZone: 'UTC' });
}

async function announceNewRace(env, slug, cfg) {
  if (!isPublicRace(cfg)) return;
  // Not the name of a race held for review. Discord is where a race is told
  // to the most strangers at once, and a post cannot be taken back.
  if (await loadHold(env, slug)) return;
  const name = forDiscord(cfg.name) || 'A race';
  const where = forDiscord(cfg.location, 80);
  const day = raceDay(cfg.startTime, cfg.timezone, { month: 'long', day: 'numeric', year: 'numeric' });
  const bits = [where, day].filter(Boolean).join(', ');
  await postToDiscord(env,
    `**${name}** is on the board${bits ? ` (${bits})` : ''}.\n${await shareUrl(env, slug)}`);
}

// Announces each racer once. The set of who has already been announced lives
// in KV rather than being derived from the previous data.json, because a crew
// correcting a typo after the finish writes data.json again and nobody wants
// the finish posted twice.
async function announceFinishes(env, slug, cfg, data) {
  if (!isPublicRace(cfg) || !env.AUTH_KV) return;
  // Only a finish that just happened. A race finished last month is finished
  // still, and correcting a typo on it must not announce it all over again,
  // which would happen for any race whose finish was never recorded as seen.
  const RECENT_MS = 6 * 3600e3;
  const done = ((data && data.runners) || []).filter(r => runnerFinished(cfg, r)
    && Date.now() - finishedAt(r) < RECENT_MS);
  if (!done.length) return;

  const key = 'dsc:fin:' + slug;
  let seen;
  try { seen = new Set(JSON.parse((await env.AUTH_KV.get(key)) || '[]')); }
  catch (e) { seen = new Set(); }

  const fresh = done.filter(r => r && r.id && !seen.has(r.id));
  if (!fresh.length) return;
  // Not a race whose name is held for review, for the reason announceNewRace
  // gives: the post carries the name, and so does finishers.json, which is a
  // file on the site. Asked only once there is somebody to announce, so an
  // ordinary split costs no read for it. Nobody is marked as announced, so a
  // finish still inside its six hours is posted by the first split written
  // after the name is let through.
  if (await loadHold(env, slug)) return;

  const byId = new Map(((cfg.runners) || []).map(r => [r.id, r]));
  const timed = aiCrew.isTimed(cfg);
  const done_ = fresh.map(r => {
    const last = r.legs[r.legs.length - 1];
    const name = String((byId.get(r.id) || {}).name || r.id).slice(0, 80);
    // A timed race is scored by distance, so that is what the card and the
    // post carry instead of a time.
    if (timed) return { id: r.id, name, time: null, ...timedResult(cfg, r) };
    return { id: r.id, name,
      time: cfg.startTime && last ? elapsedHms(cfg.startTime, last.endTime) : null };
  });
  // The post waits for its picture. The race's own card shows the cutoff,
  // which is the wrong number once somebody has finished, and nothing here can
  // draw a PNG. So the finish goes into the repository, tools/make-og.py draws
  // that racer's finish card from it, and the post goes out once the page
  // carrying it is on the site (flushFinishPosts). If the repository will not
  // take it, the post goes now with the race's card rather than not at all.
  const recorded = await recordFinishers(env, slug, cfg, done_);
  const pending = recorded ? await readFinishPending(env) : null;
  let url = null;
  for (const f of done_) {
    // A backyard's result is the laps, and how it ended: last one standing,
    // or out after so many.
    const yard = aiCrew.isBackyard(cfg) ? (findRunnerIn(fresh, f.id) || {}) : null;
    const text = yard
      ? (yard.won
        ? `**${forDiscord(f.name, 60)}** won ${forDiscord(cfg.name) || 'the backyard'}, last one standing after ${f.laps} lap${f.laps === 1 ? '' : 's'}.`
        : `**${forDiscord(f.name, 60)}** ran ${f.laps} lap${f.laps === 1 ? '' : 's'} (${f.distance}) at ${forDiscord(cfg.name) || 'the backyard'}.`)
      : f.distance
      ? `**${forDiscord(f.name, 60)}** ran ${f.distance} (${f.laps} lap${f.laps === 1 ? '' : 's'}) at ${forDiscord(cfg.name) || 'the race'}.`
      : `**${forDiscord(f.name, 60)}** finished ${forDiscord(cfg.name) || 'the race'}${f.time ? ` in ${f.time}` : ''}.`;
    if (pending && FINISH_ID.test(f.id)) {
      pending.push({ slug, id: f.id, text, at: Date.now() });
    } else {
      url = url || await shareUrl(env, slug);
      await postToDiscord(env, text + '\n' + url);
    }
    seen.add(f.id);
  }
  await env.AUTH_KV.put(key, JSON.stringify([...seen]),
    { expirationTtl: DISCORD_SEEN_TTL_DAYS * 24 * 3600 });
  if (pending) await writeFinishPending(env, pending);
}

// ---------- finish cards ----------
// A finish, waiting for the card that shows its time. See announceFinishes.
//
// races/<slug>/finishers.json is the list make-og.py draws from: name and time
// for each racer who has finished, which a public race already shows on its
// race page. The pending posts are one KV key rather than one per post, so
// checking whether there is anything to do is a single read, and the endpoint
// that asks for a check costs nothing when the answer is no.
const FINISH_ID = /^[A-Za-z0-9_-]{1,40}$/;
const FINISH_PENDING_KEY = 'dsc:finpend';
// How long a post waits for its card before going out with the race's own.
const FINISH_CARD_WAIT_MS = 30 * 60 * 1000;

async function recordFinishers(env, slug, cfg, finishers) {
  if (!env.GITHUB_TOKEN) return false;
  const path = `races/${slug}/finishers.json`;
  try {
    let doc = { finishers: [] }, sha = null;
    const res = await githubGet(env, path);
    if (res.ok) {
      const j = await res.json();
      sha = j.sha;
      try { doc = JSON.parse(base64ToUtf8(j.content)); } catch (e) { doc = { finishers: [] }; }
    } else if (res.status !== 404) return false;
    const list = Array.isArray(doc.finishers) ? doc.finishers : [];
    for (const f of finishers) {
      if (!FINISH_ID.test(f.id)) continue;
      const i = list.findIndex(x => x && x.id === f.id);
      const row = { id: f.id, name: f.name, time: f.time, ...(f.distance ? { distance: f.distance, laps: f.laps } : {}) };
      if (i >= 0) list[i] = row; else list.push(row);
    }
    const text = JSON.stringify({ race: cfg.name || slug, finishers: list }, null, 2) + '\n';
    const put = await gitPutRaw(env, path, text, `finish: ${slug}`, sha);
    return put.ok;
  } catch (e) {
    return false;
  }
}

async function readFinishPending(env) {
  try {
    const v = JSON.parse((await env.AUTH_KV.get(FINISH_PENDING_KEY)) || '[]');
    return Array.isArray(v) ? v : [];
  } catch (e) { return []; }
}
async function writeFinishPending(env, list) {
  if (list.length) await env.AUTH_KV.put(FINISH_PENDING_KEY, JSON.stringify(list.slice(-50)));
  else await env.AUTH_KV.delete(FINISH_PENDING_KEY);
}

// Sends every finish whose card is now on the site, and any that has waited
// too long for one. Asked for by the site deploy (POST /discord/flush) and by
// every data write, and safe to ask for any number of times: an empty list is
// one KV read, and each post leaves the list before it is sent.
async function flushFinishPosts(env) {
  if (!discordEnabled(env) || !env.AUTH_KV) return 0;
  const pending = await readFinishPending(env);
  if (!pending.length) return 0;
  const base = (env.PUBLIC_BASE_URL || 'https://sendoff.run').replace(/\/+$/, '');
  const keep = [], send = [];
  const stillPublic = {}, heldNow = {};
  for (const p of pending) {
    if (!p || !p.slug || !FINISH_ID.test(p.id || '')) continue;
    // Unlisted or deleted while it waited: the rule that it is never posted
    // holds for a post already queued too.
    if (stillPublic[p.slug] === undefined) {
      let c = null;
      try { c = await loadRaceConfigNow(env, p.slug); } catch (e) { c = null; }
      stillPublic[p.slug] = !!(c && isPublicRace(c));
    }
    if (!stillPublic[p.slug]) { send.push({ p, drop: true }); continue; }
    // Renamed while it waited, to a name now held for review: the post links
    // to the race, so it waits for the name to be let through, for as long as
    // a finish counts as news, and is dropped after that.
    if (heldNow[p.slug] === undefined) heldNow[p.slug] = !!(await loadHold(env, p.slug));
    if (heldNow[p.slug]) {
      if (Date.now() - (+p.at || 0) < 6 * 3600e3) keep.push(p); else send.push({ p, drop: true });
      continue;
    }
    const url = `${base}/races/${p.slug}/finish-${p.id}`;
    let ready = false;
    try { ready = (await fetch(url, { method: 'HEAD' })).ok; } catch (e) { ready = false; }
    if (ready) send.push({ p, url });
    else if (Date.now() - (+p.at || 0) > FINISH_CARD_WAIT_MS) send.push({ p, url: null });
    else keep.push(p);
  }
  if (!send.length) return 0;
  await writeFinishPending(env, keep);
  let posted = 0;
  for (const { p, url, drop } of send) {
    if (drop) continue;
    await postToDiscord(env, p.text + '\n' + (url || await shareUrl(env, p.slug)));
    posted++;
  }
  return posted;
}

async function handleDiscordFlush(req, env) {
  const posted = await flushFinishPosts(env);
  return json({ ok: true, posted }, {}, env, req);
}

// The single entry point a commit calls, so handleCommit carries one line of
// this rather than a branch of it.
async function announceCommit(env, path, content, cfg, isCreation) {
  if (!discordEnabled(env)) return;
  try {
    const slug = racePathSlug(path);
    if (!slug) return;
    let doc;
    try { doc = JSON.parse(content); } catch (e) { return; }
    if (path.endsWith('/config.json')) {
      if (isCreation) await announceNewRace(env, slug, doc);
    } else if (path.endsWith('/data.json')) {
      await announceFinishes(env, slug, cfg, doc);
      await flushFinishPosts(env);
    }
  } catch (e) {
    // Rule 2. A chat post is never worth failing a write over, and by the
    // time this runs the response has already gone.
  }
}

// ---------- race names held for review ----------
// A race whose name trips the check in moderation.js is made, and works for
// everybody on it, and is kept off everything that shows it to strangers: the
// hub's list, and with it the share page and preview card built from that
// list, and the Discord post. An admin looks and lets the name through, or
// the owner renames the race to something that passes, and either puts a
// public race back on the hub.
//   held:<slug>    { slug, name, words, by, at } for as long as it is held
//   nameok:<slug>  the exact name an admin let through, so the next write of
//                  the same name is not held all over again
// Without KV nothing is held: there is nowhere to keep the hold or the
// admin's answer, and holding with no way to let go would hide races for good.
const HELD_KEY = (slug) => 'held:' + slug;
const NAME_OK_KEY = (slug) => 'nameok:' + slug;

async function loadHold(env, slug) {
  if (!env.AUTH_KV || !slug) return null;
  try { const raw = await env.AUTH_KV.get(HELD_KEY(slug)); return raw ? JSON.parse(raw) : null; }
  catch (e) { return null; }
}

// Every hold. A list that fails part way returns what it found: the names on
// a manifest write are still checked one by one, so a race is not let onto the
// hub because KV could not be listed, and a write is not refused for it either.
async function heldHolds(env) {
  const out = [];
  if (!env.AUTH_KV || typeof env.AUTH_KV.list !== 'function') return out;
  try {
    let cursor;
    do {
      const page = await env.AUTH_KV.list({ prefix: 'held:', cursor });
      for (const k of page.keys || []) {
        try { const raw = await env.AUTH_KV.get(k.name); if (raw) out.push(JSON.parse(raw)); } catch (e) {}
      }
      cursor = page.list_complete === false ? page.cursor : undefined;
    } while (cursor);
  } catch (e) { /* what was found so far */ }
  return out;
}

// The listed words a race's name trips, or [] when it passes or an admin has
// already let this exact name through.
async function nameHoldWords(env, slug, name) {
  if (!env.AUTH_KV) return [];
  const words = nameProblems(name);
  if (!words.length) return [];
  const ok = slug ? await env.AUTH_KV.get(NAME_OK_KEY(slug)).catch(() => null) : null;
  return ok !== null && ok === String(name) ? [] : words;
}

async function holdRace(env, slug, name, words, by) {
  if (!env.AUTH_KV || !slug) return;
  const was = await loadHold(env, slug);
  await env.AUTH_KV.put(HELD_KEY(slug), JSON.stringify({
    slug, name: clip(String(name || ''), 200), words, by: normalizeEmail(by) || null,
    at: (was && was.name === name && was.at) || new Date().toISOString()
  }));
  if (!was || was.name !== name) await notifyHeld(env, slug, name, words, by);
}

// Off the hub, for a race that was listed under a name that passed and has
// just been renamed to one that does not. Read first, so a race that was never
// listed costs no commit.
async function unlistHeld(env, slug, actor) {
  try {
    const r = await githubGetJson(env, 'races/index.json');
    if (r.missing || !r.data || !(r.data.races || []).some(e => e && e.slug === slug)) return null;
    await mutateJsonAt(env, 'races/index.json', (data) => {
      const out = data && Array.isArray(data.races) ? data : { races: [] };
      out.races = out.races.filter(e => !e || e.slug !== slug);
      out.lastUpdated = new Date().toISOString();
      return out;
    }, `hub: hold race ${slug} for review`, actor);
    return null;
  } catch (e) { return e.message || String(e); }
}

// Lets a race go, and puts it back on the hub if it is public. Returns what
// went wrong with the hub, or null.
async function releaseHold(env, slug, cfg, actor) {
  if (env.AUTH_KV) await env.AUTH_KV.delete(HELD_KEY(slug));
  if (!isPublicRace(cfg)) return null;
  try {
    await mutateJsonAt(env, 'races/index.json', (data) => {
      const out = data && Array.isArray(data.races) ? data : { races: [] };
      out.races = out.races.filter(e => !e || e.slug !== slug);
      out.races.push(manifestEntry(slug, cfg));
      out.lastUpdated = new Date().toISOString();
      return out;
    }, `hub: list race ${slug}, name let through`, actor, 'empty');
    return null;
  } catch (e) { return e.message || String(e); }
}

// The admin is told, because a hold nobody hears about is a race that never
// gets listed. The name goes in the body, not the subject, which an inbox
// shows to anybody glancing at the screen.
async function notifyHeld(env, slug, name, words, by) {
  if (mailTransport(env) === 'none' || !env.NOTIFY_EMAIL || !env.NOTIFY_FROM) return;
  try {
    const rows = [['Race name', name], ['Caught', (words || []).join(', ')], ['Made by', by],
      ['Race', `${mailBase(env)}/race?id=${encodeURIComponent(slug)}`]]
      .filter(r => r[1])
      .map(r => `<tr><td style="padding:2px 12px 2px 0;color:#7A8D99">${escHtml(r[0])}</td>` +
                `<td style="padding:2px 0">${escHtml(r[1])}</td></tr>`).join('');
    const err = await sendMail(env, {
      to: env.NOTIFY_EMAIL,
      from: mailFrom(env, 'notify'),
      subject: 'SendOff: a race name is held for review',
      html: mailShell(env, 'A race name is held for review',
        `<h1 style="margin:0 0 14px;font-size:22px;line-height:1.25;color:${MAIL_INK}">A race name is held for review</h1>` +
        `<p style="margin:0 0 14px;font-size:14px">It is off the hub until you let it through or it is renamed.</p>` +
        `<table style="border-collapse:collapse;font-size:14px">${rows}</table>` +
        mailButton(`${mailBase(env)}/admin.html`, 'Review it')),
      text: `A race name is held for review: ${name}\nCaught: ${(words || []).join(', ')}\nMade by: ${by || ''}\n\n` +
            `Review it: ${mailBase(env)}/admin.html\n`
    });
    if (err) throw new Error(err);
  } catch (e) {
    console.error('held-name notify failed:', e && e.message ? e.message : e);
  }
}

async function handleHeldList(req, env) {
  const session = await requireAuth(req, env);
  if (!session || !session.email) return json({ error: 'Unauthorized' }, { status: 401 }, env, req);
  if (session.role !== 'admin') return json({ error: 'Admins only' }, { status: 403 }, env, req);
  const held = (await heldHolds(env)).sort((a, b) => String(b.at || '').localeCompare(String(a.at || '')));
  return json({ held }, {}, env, req);
}

// Lets the name through as the race has it now, and lists the race if it is
// public. Nothing else about the race changes.
async function handleHeldApprove(req, env) {
  const session = await requireAuth(req, env);
  if (!session || !session.email) return json({ error: 'Unauthorized' }, { status: 401 }, env, req);
  if (session.role !== 'admin') return json({ error: 'Admins only' }, { status: 403 }, env, req);
  if (!env.AUTH_KV) return json({ error: 'Holds require AUTH_KV KV namespace binding' }, { status: 503 }, env, req);
  let body;
  try { body = await req.json(); }
  catch (e) { return json({ error: 'Invalid JSON' }, { status: 400 }, env, req); }
  const slug = clip(body && body.slug, 200);
  if (!slug || !/^[a-z0-9][a-z0-9-]*$/i.test(slug)) return json({ error: 'Missing or invalid slug' }, { status: 400 }, env, req);
  if (!(await loadHold(env, slug))) return json({ error: 'That race is not held' }, { status: 404 }, env, req);
  const cfg = await loadRaceConfigNow(env, slug);
  if (!cfg) {
    await env.AUTH_KV.delete(HELD_KEY(slug));
    return json({ error: 'Race not found; the hold is cleared' }, { status: 404 }, env, req);
  }
  await env.AUTH_KV.put(NAME_OK_KEY(slug), String(cfg.name || ''));
  const hubErr = await releaseHold(env, slug, cfg, session.email);
  return json({ ok: true, slug, listed: isPublicRace(cfg) && !hubErr, ...(hubErr ? { hubError: hubErr } : {}) }, {}, env, req);
}

// ---------- access requests ----------
// Public, unauthenticated: someone with no account asking for one. That makes
// it the only write endpoint a stranger can reach, so it carries its own
// limits rather than trusting the caller: a honeypot field, a length cap on
// everything, and a per-IP hourly quota in KV.
const ACCESS_REQ_TTL_DAYS = 90;
const ACCESS_REQ_PER_HOUR = 5;

function escHtml(v) {
  return String(v == null ? '' : v)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

function clip(v, n) {
  return typeof v === 'string' ? v.trim().slice(0, n) : '';
}

async function handleAccessRequest(req, env) {
  if (!env.AUTH_KV) return json({ error: 'Access requests require AUTH_KV KV namespace binding' }, { status: 503 }, env, req);
  let body;
  try { body = await req.json(); }
  catch (e) { return json({ error: 'Invalid JSON' }, { status: 400 }, env, req); }

  // Honeypot: a real person never sees this field, so anything in it is a bot.
  // Answer 200 so the bot has nothing to learn from the response.
  if (clip(body && body.website, 200)) return json({ ok: true }, {}, env, req);

  const email = normalizeEmail(body && body.email);
  const name = clip(body && body.name, 120);
  if (!email || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) {
    return json({ error: 'A valid email is required' }, { status: 400 }, env, req);
  }
  if (!name && clip(body && body.kind, 20) !== 'reset') {
    return json({ error: 'Your name is required' }, { status: 400 }, env, req);
  }

  const ip = req.headers.get('CF-Connecting-IP') || 'unknown';
  const bucket = 'arl:' + ip;
  const seen = parseInt((await env.AUTH_KV.get(bucket)) || '0', 10);
  if (seen >= ACCESS_REQ_PER_HOUR) {
    return json({ error: 'Too many requests from here. Try again later.' }, { status: 429 }, env, req);
  }
  await env.AUTH_KV.put(bucket, String(seen + 1), { expirationTtl: 3600 });

  const kind = clip(body && body.kind, 20) === 'reset' ? 'reset' : 'invite';
  const registered = !!(await lookupUser(env, email));

  if (kind === 'reset') {
    // A reset is only meaningful for an address that has an account. When it
    // does not, answer exactly as if it did and store nothing, so the reset
    // path cannot be used to enumerate who is registered.
    if (!registered) return json({ ok: true }, {}, env, req);
  } else if (registered) {
    // Tell them plainly rather than faking success and dropping the request on
    // the floor. This does reveal that an address is registered, which the
    // per-IP quota above is what keeps from being an enumeration tool.
    return json({ ok: true, account: 'exists' }, {}, env, req);
  }

  const now = new Date().toISOString();
  const key = 'areq:' + now + '-' + randomToken(6);
  await env.AUTH_KV.put(key, JSON.stringify({
    kind, email, name,
    race: clip(body && body.race, 160),
    when: clip(body && body.when, 60),
    note: clip(body && body.note, 600),
    requestedAt: now
  }), { expirationTtl: ACCESS_REQ_TTL_DAYS * 24 * 3600 });

  // Tell the admin something arrived. A queue nobody is told about is a queue
  // nobody checks. Never let a mail failure fail the request: the row is
  // already stored and the admin panel remains the source of truth.
  if (env.EMAIL && env.NOTIFY_EMAIL && env.NOTIFY_FROM) {
    try {
      const what = kind === 'reset' ? 'Password reset request' : 'Invite request';
      const rows = [
        ['Name', name], ['Email', email],
        ['Race', clip(body && body.race, 160)],
        ['When', clip(body && body.when, 60)],
        ['Note', clip(body && body.note, 600)]
      ].filter(r => r[1])
       .map(r => `<tr><td style="padding:2px 12px 2px 0;color:#7A8D99">${escHtml(r[0])}</td>` +
                 `<td style="padding:2px 0">${escHtml(r[1])}</td></tr>`).join('');
      const err = await sendMail(env, {
        to: env.NOTIFY_EMAIL,
        from: mailFrom(env, 'notify'),
        subject: `SendOff: ${what} from ${email}`,
        html: mailShell(env, `${what} from ${email}`,
          `<h1 style="margin:0 0 14px;font-size:22px;line-height:1.25;color:${MAIL_INK}">` +
            `${escHtml(what)}</h1>` +
          `<table style="border-collapse:collapse;font-size:14px">${rows}</table>` +
          mailButton(`${mailBase(env)}/admin.html`, 'Open the admin panel')),
        text: `${what} from ${email}\n\n` +
              `Open the admin panel: ${mailBase(env)}/admin.html\n`
      });
      if (err) throw new Error(err);
    } catch (e) {
      // Swallowed for the caller: the request is stored either way and must not
      // fail because mail did. Logged so `wrangler tail` can show an operator
      // why the notifications stopped arriving.
      console.error('access-request notify failed:', e && e.message ? e.message : e);
    }
  }

  return json({ ok: true }, {}, env, req);
}

// Admin: the queue of people waiting on an invite.
// ---------- feedback ----------
// Built in rather than pointed at a form somewhere else, for three reasons
// that all matter more than the hour it saves.
//
// A hosted form needs a network. The person most likely to hit a bug worth
// hearing about is a crew member at an aid station with one bar, and that is
// exactly who cannot open one. This queues on the device and sends when the
// signal comes back.
//
// A report that says "the button did not work" is close to useless. This one
// carries the page, the race, the version of the app that was running and
// whether the device was offline at the time, gathered without asking.
//
// And addresses stay here. Taking crew emails out of published files was a
// week of work; posting them to a third party through a form would put them
// straight back out.
const FEEDBACK_TTL_DAYS = 180;
const FEEDBACK_PER_HOUR = 10;

async function handleFeedback(req, env) {
  if (!env.AUTH_KV) return json({ error: 'Feedback requires AUTH_KV' }, { status: 503 }, env, req);
  let body;
  try { body = await req.json(); }
  catch (e) { return json({ error: 'Invalid JSON' }, { status: 400 }, env, req); }

  // Honeypot, as on access requests: no person sees this field, so anything in
  // it is a bot. Answered 200 so the bot learns nothing.
  if (clip(body && body.website, 200)) return json({ ok: true }, {}, env, req);

  const message = clip(body && body.message, 4000);
  if (!message || message.trim().length < 3) {
    return json({ error: 'Tell us what happened.' }, { status: 400 }, env, req);
  }

  const ip = req.headers.get('CF-Connecting-IP') || 'unknown';
  const bucket = 'fbrl:' + ip;
  const seen = parseInt((await env.AUTH_KV.get(bucket)) || '0', 10);
  if (seen >= FEEDBACK_PER_HOUR) {
    return json({ error: 'That is a lot of feedback at once. Try again later.' }, { status: 429 }, env, req);
  }
  await env.AUTH_KV.put(bucket, String(seen + 1), { expirationTtl: 3600 });

  // Signed in is the common case and the address is then known for certain.
  // Anonymous is allowed on purpose: somebody watching a race on a link is a
  // reader too, and "the elevation looks wrong" is worth hearing from them.
  const session = await requireAuth(req, env);
  const account = session && session.email ? session.email : null;
  const email = account || normalizeEmail(body && body.email) || null;

  const now = new Date().toISOString();
  const row = {
    message, email, account,
    // Context, gathered rather than asked for.
    page: clip(body && body.page, 300),
    race: clip(body && body.race, 120),
    version: clip(body && body.version, 40),
    offline: !!(body && body.offline),
    queued: Math.max(0, Math.min(9999, parseInt((body && body.queued) || 0, 10) || 0)),
    agent: clip(req.headers.get('User-Agent'), 300),
    // When it was written, which on a queued report is not when it arrived.
    writtenAt: clip(body && body.writtenAt, 40) || now,
    sentAt: now
  };
  await env.AUTH_KV.put('fb:' + now + '-' + randomToken(6), JSON.stringify(row),
    { expirationTtl: FEEDBACK_TTL_DAYS * 24 * 3600 });

  // Never lets a mail failure fail the report: it is already stored, and the
  // admin panel is the source of truth.
  if (env.EMAIL && env.NOTIFY_EMAIL && env.NOTIFY_FROM) {
    try {
      const rows = [
        ['From', email || 'not given'],
        ['Account', account || 'signed out'],
        ['Page', row.page], ['Race', row.race], ['Version', row.version],
        ['Offline', row.offline ? 'yes' : 'no'],
        ['Queued writes', row.queued ? String(row.queued) : ''],
        ['Written', row.writtenAt !== row.sentAt ? row.writtenAt : ''],
        ['Browser', row.agent]
      ].filter(r => r[1])
       .map(r => `<tr><td style="padding:2px 12px 2px 0;color:#7A8D99;vertical-align:top">${escHtml(r[0])}</td>` +
                 `<td style="padding:2px 0">${escHtml(r[1])}</td></tr>`).join('');
      const err = await sendMail(env, {
        to: env.NOTIFY_EMAIL,
        from: mailFrom(env, 'notify'),
        subject: `SendOff feedback from ${email || 'someone signed out'}`,
        html: mailShell(env, 'Feedback',
          `<h1 style="margin:0 0 14px;font-size:22px;line-height:1.25;color:${MAIL_INK}">Feedback</h1>` +
          `<p style="margin:0 0 16px;font-size:15px;line-height:1.6;white-space:pre-wrap">${escHtml(message)}</p>` +
          `<table style="border-collapse:collapse;font-size:13px">${rows}</table>` +
          mailButton(`${mailBase(env)}/admin.html`, 'Open the admin panel')),
        text: `Feedback

${message}

From: ${email || 'not given'}
Page: ${row.page}
`
      });
      if (err) throw new Error(err);
    } catch (e) {
      console.error('feedback notify failed:', e && e.message ? e.message : e);
    }
  }

  return json({ ok: true }, {}, env, req);
}

async function handleFeedbackList(req, env) {
  const session = await requireAuth(req, env);
  if (!session || !session.email) return json({ error: 'Unauthorized' }, { status: 401 }, env, req);
  if (session.role !== 'admin') return json({ error: 'Admins only' }, { status: 403 }, env, req);
  if (!env.AUTH_KV) return json({ error: 'Feedback requires AUTH_KV' }, { status: 503 }, env, req);

  const list = await env.AUTH_KV.list({ prefix: 'fb:' });
  const items = [];
  for (const k of list.keys) {
    const raw = await env.AUTH_KV.get(k.name);
    if (raw) { try { items.push({ key: k.name, ...JSON.parse(raw) }); } catch (e) {} }
  }
  items.sort((a, b) => (b.sentAt || '').localeCompare(a.sentAt || ''));
  return json({ items }, {}, env, req);
}

// How many reports there are, and how many are newer than the last one this
// admin looked at.
//
// Counted off the key names alone. A feedback key is 'fb:' + an ISO timestamp,
// so both the total and the "since" comparison fall out of one KV list without
// reading a single value. That matters because this runs on every page load
// for an admin, and reading twenty stored reports to draw a number would be a
// silly way to spend a request budget.
async function handleFeedbackCount(req, env) {
  const session = await requireAuth(req, env);
  if (!session || !session.email) return json({ error: 'Unauthorized' }, { status: 401 }, env, req);
  if (session.role !== 'admin') return json({ error: 'Admins only' }, { status: 403 }, env, req);
  if (!env.AUTH_KV) return json({ error: 'Feedback requires AUTH_KV' }, { status: 503 }, env, req);

  const url = new URL(req.url);
  const since = clip(url.searchParams.get('since'), 40) || '';
  const list = await env.AUTH_KV.list({ prefix: 'fb:' });

  let total = 0, fresh = 0, newest = '';
  for (const k of list.keys) {
    total++;
    const at = k.name.slice(3);            // the ISO stamp the key was built from
    if (at > newest) newest = at;
    if (since && at <= since) continue;
    fresh++;
  }
  // With no marker every report is new, which is the right answer for an admin
  // who has never opened the panel.
  return json({ total, new: fresh, newest }, {}, env, req);
}

async function handleFeedbackDelete(req, env) {
  const session = await requireAuth(req, env);
  if (!session || !session.email) return json({ error: 'Unauthorized' }, { status: 401 }, env, req);
  if (session.role !== 'admin') return json({ error: 'Admins only' }, { status: 403 }, env, req);
  if (!env.AUTH_KV) return json({ error: 'Feedback requires AUTH_KV' }, { status: 503 }, env, req);
  let body;
  try { body = await req.json(); } catch (e) { return json({ error: 'Invalid JSON' }, { status: 400 }, env, req); }
  const key = clip(body && body.key, 120);
  if (!key || !key.startsWith('fb:')) return json({ error: 'Bad key' }, { status: 400 }, env, req);
  await env.AUTH_KV.delete(key);
  return json({ ok: true }, {}, env, req);
}

// ---------- reports of objectionable content ----------
// Asked for 2026-12-06, ahead of Google Play, whose rules want an app that
// shows what people post to let anybody flag it. Anybody who can see a race
// can report it or a photo on it, signed in or not, from a small Report link.
// The report goes to the admins (email, and the admin page), who dismiss it
// or take the photo down. Nothing is hidden automatically: a report is a
// request for a person to look, not a vote.
//   rpt:<iso>-<rand>   { kind, slug, raceName, photoId, photoUrl, reason,
//                        details, email, account, sentAt }  until resolved
//   rptrl:<ip>         reports from one address this hour, for an hour
const REPORT_REASONS = {
  inappropriate: 'Nudity, violence or something else inappropriate',
  harassment: 'Harassment, hate or bullying',
  private: "Someone's private information",
  spam: 'Spam or a scam',
  other: 'Something else'
};
const REPORT_PER_HOUR = 10;
const REPORT_TTL_DAYS = 365;

async function handleReport(req, env) {
  if (!env.AUTH_KV) return json({ error: 'Reports require AUTH_KV' }, { status: 503 }, env, req);
  let body;
  try { body = await req.json(); }
  catch (e) { return json({ error: 'Invalid JSON' }, { status: 400 }, env, req); }
  if (clip(body && body.website, 200)) return json({ ok: true }, {}, env, req);   // honeypot

  const kind = body && body.kind === 'photo' ? 'photo' : 'race';
  const slug = clip(body && body.slug, 200);
  const reason = clip(body && body.reason, 30);
  if (!slug || !/^[a-z0-9][a-z0-9-]*$/i.test(slug)) return json({ error: 'Which race is this about?' }, { status: 400 }, env, req);
  if (!REPORT_REASONS[reason]) return json({ error: 'Pick what is wrong.' }, { status: 400 }, env, req);
  const details = clip(body && body.details, 1000);

  const ip = req.headers.get('CF-Connecting-IP') || 'unknown';
  const bucket = 'rptrl:' + ip;
  const seen = parseInt((await env.AUTH_KV.get(bucket)) || '0', 10);
  if (seen >= REPORT_PER_HOUR) return json({ error: 'That is a lot of reports at once. Try again later.' }, { status: 429 }, env, req);
  await env.AUTH_KV.put(bucket, String(seen + 1), { expirationTtl: 3600 });

  const cfg = await loadRaceConfigShared(env, slug).catch(() => null);
  let photo = null;
  if (kind === 'photo') {
    const id = clip(body && body.photoId, 80);
    if (!id) return json({ error: 'Which photo is this about?' }, { status: 400 }, env, req);
    if (mediaEnabled(env)) {
      const row = (await env.DB.prepare('SELECT * FROM media WHERE id = ?').bind(id).all()).results[0];
      if (row && row.slug === slug) photo = mediaRow(env, row);
    }
    // A photo already gone, or one that is not on this race: nothing to look
    // at, and the answer is the same so a report cannot probe for photos.
    if (!photo) return json({ ok: true }, {}, env, req);
  }
  // The same for a race that does not exist.
  if (!cfg) return json({ ok: true }, {}, env, req);

  const session = await requireAuth(req, env);
  const account = session && session.email ? session.email : null;
  const email = account || normalizeEmail(body && body.email) || null;
  const now = new Date().toISOString();
  const row = {
    kind, slug, raceName: clip(String(cfg.name || ''), 200),
    photoId: photo ? photo.id : null, photoUrl: photo ? photo.url : null,
    photoCaption: photo ? clip(photo.caption || '', 200) : null,
    reason, details, email, account, sentAt: now
  };
  await env.AUTH_KV.put('rpt:' + now + '-' + randomToken(6), JSON.stringify(row),
    { expirationTtl: REPORT_TTL_DAYS * 24 * 3600 });

  if (mailTransport(env) !== 'none' && env.NOTIFY_EMAIL && env.NOTIFY_FROM) {
    try {
      const raceUrl = `${mailBase(env)}/race?id=${encodeURIComponent(slug)}`;
      const rows = [['Race', `${row.raceName} (${raceUrl})`], ['What', kind === 'photo' ? 'A photo' : 'The race'],
        ['Photo', row.photoUrl || ''], ['Reason', REPORT_REASONS[reason]], ['Details', details],
        ['From', email || 'not given'], ['Account', account || 'signed out']]
        .filter(r => r[1])
        .map(r => `<tr><td style="padding:2px 12px 2px 0;color:#7A8D99;vertical-align:top">${escHtml(r[0])}</td>` +
                  `<td style="padding:2px 0">${escHtml(r[1])}</td></tr>`).join('');
      const err = await sendMail(env, {
        to: env.NOTIFY_EMAIL,
        from: mailFrom(env, 'notify'),
        // What was reported goes in the body, not the subject an inbox shows.
        subject: 'SendOff: something was reported',
        html: mailShell(env, 'Something was reported',
          `<h1 style="margin:0 0 14px;font-size:22px;line-height:1.25;color:${MAIL_INK}">Something was reported</h1>` +
          `<table style="border-collapse:collapse;font-size:14px">${rows}</table>` +
          mailButton(`${mailBase(env)}/admin.html#reports-card`, 'Review it')),
        text: `Something was reported on ${row.raceName}\n${raceUrl}\nReason: ${REPORT_REASONS[reason]}\n` +
              (details ? `Details: ${details}\n` : '') + (row.photoUrl ? `Photo: ${row.photoUrl}\n` : '') +
              `\nReview it: ${mailBase(env)}/admin.html\n`
      });
      if (err) throw new Error(err);
    } catch (e) { console.error('report notify failed:', e && e.message ? e.message : e); }
  }
  return json({ ok: true }, {}, env, req);
}

async function handleReportList(req, env) {
  const session = await requireAuth(req, env);
  if (!session || !session.email) return json({ error: 'Unauthorized' }, { status: 401 }, env, req);
  if (session.role !== 'admin') return json({ error: 'Admins only' }, { status: 403 }, env, req);
  if (!env.AUTH_KV) return json({ error: 'Reports require AUTH_KV' }, { status: 503 }, env, req);
  const items = [];
  let cursor;
  do {
    const page = await env.AUTH_KV.list({ prefix: 'rpt:', cursor });
    for (const k of page.keys || []) {
      const raw = await env.AUTH_KV.get(k.name);
      if (raw) { try { items.push({ key: k.name, ...JSON.parse(raw), reasonText: REPORT_REASONS[JSON.parse(raw).reason] || '' }); } catch (e) {} }
    }
    cursor = page.list_complete === false ? page.cursor : undefined;
  } while (cursor);
  items.sort((a, b) => (b.sentAt || '').localeCompare(a.sentAt || ''));
  return json({ items }, {}, env, req);
}

// Dismiss leaves everything as it is; remove-photo takes the photo down
// (the same as its race's owner deleting it) and clears every report of it.
async function handleReportResolve(req, env, ctx) {
  const session = await requireAuth(req, env);
  if (!session || !session.email) return json({ error: 'Unauthorized' }, { status: 401 }, env, req);
  if (session.role !== 'admin') return json({ error: 'Admins only' }, { status: 403 }, env, req);
  if (!env.AUTH_KV) return json({ error: 'Reports require AUTH_KV' }, { status: 503 }, env, req);
  let body;
  try { body = await req.json(); } catch (e) { return json({ error: 'Invalid JSON' }, { status: 400 }, env, req); }
  const key = clip(body && body.key, 120);
  if (!key || !key.startsWith('rpt:')) return json({ error: 'Bad key' }, { status: 400 }, env, req);
  const raw = await env.AUTH_KV.get(key);
  if (!raw) return json({ ok: true, alreadyGone: true }, {}, env, req);
  const rep = JSON.parse(raw);
  if (body.action === 'remove-photo') {
    if (rep.kind !== 'photo' || !rep.photoId) return json({ error: 'This report is not about a photo' }, { status: 400 }, env, req);
    if (mediaEnabled(env)) {
      const row = (await env.DB.prepare('SELECT * FROM media WHERE id = ?').bind(rep.photoId).all()).results[0];
      if (row) {
        await env.DB.prepare('DELETE FROM media WHERE id = ?').bind(row.id).run();
        try { await env.DB.prepare('DELETE FROM media_reactions WHERE media_id = ?').bind(row.id).run(); } catch (e) {}
        try { await env.MEDIA.delete(row.r2_key); } catch (e) {}
        if (ctx && ctx.waitUntil) ctx.waitUntil(publishToRace(env, row.slug, 'media'));
      }
    }
    // Every other report of the same photo is answered too.
    const page = await env.AUTH_KV.list({ prefix: 'rpt:' });
    for (const k of page.keys || []) {
      const r = await env.AUTH_KV.get(k.name);
      try { if (r && JSON.parse(r).photoId === rep.photoId) await env.AUTH_KV.delete(k.name); } catch (e) {}
    }
    return json({ ok: true, removed: true }, {}, env, req);
  }
  await env.AUTH_KV.delete(key);
  return json({ ok: true }, {}, env, req);
}

async function handleAccessRequests(req, env) {
  const session = await requireAuth(req, env);
  if (!session || !session.email) return json({ error: 'Unauthorized' }, { status: 401 }, env, req);
  if (session.role !== 'admin') return json({ error: 'Admins only' }, { status: 403 }, env, req);
  if (!env.AUTH_KV) return json({ error: 'Access requests require AUTH_KV KV namespace binding' }, { status: 503 }, env, req);

  const list = await env.AUTH_KV.list({ prefix: 'areq:' });
  const requests = [];
  for (const k of list.keys) {
    const raw = await env.AUTH_KV.get(k.name);
    if (raw) { try { requests.push({ key: k.name, ...JSON.parse(raw) }); } catch (e) {} }
  }
  requests.sort((a, b) => (b.requestedAt || '').localeCompare(a.requestedAt || ''));
  return json({ requests }, {}, env, req);
}

// Admin: clear one once it has been actioned.
async function handleAccessRequestDelete(req, env) {
  const session = await requireAuth(req, env);
  if (!session || !session.email) return json({ error: 'Unauthorized' }, { status: 401 }, env, req);
  if (session.role !== 'admin') return json({ error: 'Admins only' }, { status: 403 }, env, req);
  if (!env.AUTH_KV) return json({ error: 'Access requests require AUTH_KV KV namespace binding' }, { status: 503 }, env, req);
  let body;
  try { body = await req.json(); } catch (e) { return json({ error: 'Invalid JSON' }, { status: 400 }, env, req); }
  const key = clip(body && body.key, 200);
  if (!key.startsWith('areq:')) return json({ error: 'Bad key' }, { status: 400 }, env, req);
  await env.AUTH_KV.delete(key);
  return json({ ok: true }, {}, env, req);
}

// ---------- access management ----------
function publicBaseUrl(env, req) {
  if (env.PUBLIC_BASE_URL) return env.PUBLIC_BASE_URL.replace(/\/+$/, '');
  const origin = (req.headers.get('Origin') || '').replace(/\/+$/, '');
  if (origin) return origin;
  const allowed = (env.ALLOWED_ORIGINS || '').split(',').map(s => s.trim()).filter(s => s && s !== '*');
  return (allowed[0] || '').replace(/\/+$/, '');
}

// Anyone who can write the race. Enough to read the roster and see who else is
// on it, which the whole team has a reason to do.
// `session` is optional and is only ever read for the admin override, so a
// caller that has only an address still gets exactly the old behaviour.
async function requireRaceWriter(env, slug, sessionEmail, session) {
  const raceCfg = await loadRaceConfigNow(env, slug);
  if (!raceCfg) throw Object.assign(new Error('Race not found'), { status: 404 });
  if (!canEditRace(raceCfg, sessionEmail) && !asSiteAdmin(env, session)) {
    throw Object.assign(new Error('Forbidden, no write access on this race'), { status: 403 });
  }
  return raceCfg;
}

// Handing out access, or taking it away, is a narrower thing than logging a
// split. By default only the creator can do it. A creator who wants their crew
// chief to be able to add people turns teamCanInvite on, and then everyone who
// can write can also invite.
function canManageAccess(raceCfg, email) {
  if (roleForRace(raceCfg, email) === 'owner') return true;
  return !!(raceCfg && raceCfg.teamCanInvite) && canEditRace(raceCfg, email);
}

async function requireAccessManager(env, slug, sessionEmail, session) {
  const raceCfg = await loadRaceConfigNow(env, slug);
  if (!raceCfg) throw Object.assign(new Error('Race not found'), { status: 404 });
  if (!canManageAccess(raceCfg, sessionEmail) && !asSiteAdmin(env, session)) {
    throw Object.assign(new Error(
      canEditRace(raceCfg, sessionEmail)
        ? 'Forbidden, only the race creator can change who has access'
        : 'Forbidden, no write access on this race'), { status: 403 });
  }
  return raceCfg;
}

async function handleAccessList(req, env) {
  const session = await requireAuth(req, env);
  if (!session || !session.email) return json({ error: 'Unauthorized' }, { status: 401 }, env, req);
  const url = new URL(req.url);
  const slug = url.searchParams.get('slug');
  if (!slug) return json({ error: 'Missing slug' }, { status: 400 }, env, req);
  let raceCfg;
  try { raceCfg = await requireRaceWriter(env, slug, session.email, session); }
  catch (err) { return json({ error: err.message }, { status: err.status || 500 }, env, req); }

  // Share links and pending invites are best-effort, and the roster is not.
  // Both of these scan KV, which has a daily allowance; when it runs out the
  // whole panel used to fail, so an operator lost the list of who is on their
  // race over a list of outstanding invitations. What matters here is the
  // roster, and it comes from somewhere else.
  //
  // Both lists carry the token itself, and a token is the whole of the access
  // it stands for: an invite token for a co-owner would let any crew member
  // who read it take that seat, and a view link is the owner's to hand out.
  // So they go only to somebody who could have made them. Everyone else on
  // the race gets the roster and two empty lists, and no KV scan is spent.
  const manages = canManageAccess(raceCfg, session.email) || asSiteAdmin(env, session);
  let shareLinks = [];
  try {
  if (env.AUTH_KV && manages) {
    const list = await env.AUTH_KV.list({ prefix: 'share:' });
    for (const k of list.keys) {
      const raw = await env.AUTH_KV.get(k.name);
      if (!raw) continue;
      try {
        const sh = JSON.parse(raw);
        if (sh.slug === slug) {
          shareLinks.push({
            token: k.name.slice('share:'.length),
            role: sh.role,
            label: sh.label || null,
            createdBy: sh.createdBy || null,
            createdAt: sh.createdAt || null,
            expiresAt: sh.expiresAt || null
          });
        }
      } catch (e) {}
    }
  }
  } catch (e) { shareLinks = null; }
  let pendingInvites = [];
  try {
  if (env.AUTH_KV && manages) {
    const list = await env.AUTH_KV.list({ prefix: 'invite:' });
    for (const k of list.keys) {
      const raw = await env.AUTH_KV.get(k.name);
      if (!raw) continue;
      try {
        const inv = JSON.parse(raw);
        if (inv.slug === slug) {
          pendingInvites.push({
            token: k.name.slice('invite:'.length),
            email: inv.email,
            role: inv.role,
            createdAt: inv.createdAt || null,
            expiresAt: inv.expiresAt || null
          });
        }
      } catch (e) {}
    }
  }
  } catch (e) { pendingInvites = null; }
  // Display names, so the roster and the runner picker can say "Jason Dupree"
  // rather than an email address. Only for people already on this race, and
  // only to someone who can write it, which is the same bar a caller already
  // has to clear to read a teammate's profile at all.
  //
  // And only once the person has joined the race themselves (see hasJoined).
  // Until then the roster has their address, which the caller typed, and
  // nothing the caller did not already know: adding an address to a race you
  // own must not be a way to learn the name or the username behind it. A
  // username is left out for good when its owner has switched off being
  // found by it, which is the same rule a search and an add by username keep.
  const people = racePeople(raceCfg);
  const named = [];
  for (const p of people) {
    if (!hasJoined(raceCfg, p.email)) { named.push({ ...p, displayName: '', username: null }); continue; }
    const prof = await loadProfile(env, p.email);
    const h = env.AUTH_KV ? await loadHandle(env, p.email) : {};
    named.push({ ...p, displayName: profileName(prof),
      username: (h.username && h.findable !== false) ? h.username : null });
  }
  let creatorName = '';
  if (raceCfg.createdBy) {
    const prof = await loadProfile(env, raceCfg.createdBy);
    creatorName = profileName(prof);
  }

  return json({
    slug,
    createdBy: raceCfg.createdBy || null,
    createdByName: creatorName,
    teamCanInvite: !!raceCfg.teamCanInvite,
    canManageAccess: canManageAccess(raceCfg, session.email),
    people: named,
    // Derived, and still sent so a client that has not picked up the new
    // shape yet renders the roster instead of an empty panel.
    editors: raceCfg.editors || [],
    viewers: raceCfg.viewers || [],
    shareLinks,
    pendingInvites
  }, {}, env, req);
}

async function handleAccessAdd(req, env) {
  const session = await requireAuth(req, env);
  if (!session || !session.email) return json({ error: 'Unauthorized' }, { status: 401 }, env, req);
  let body;
  try { body = await req.json(); }
  catch (e) { return json({ error: 'Invalid JSON' }, { status: 400 }, env, req); }
  const { slug } = body || {};
  let email = normalizeEmail(body && body.email);
  const role = body && body.role;
  // By username: only a findable one, counted per day, so this is a way to
  // add somebody you know and not a way to turn usernames into addresses.
  const byUsername = !email && typeof (body && body.username) === 'string' && body.username.trim();
  if (byUsername) {
    if (!env.AUTH_KV) return json({ error: 'Usernames need the AUTH_KV binding' }, { status: 503 }, env, req);
    if (!await countAndLimit(env, 'uadd:' + normalizeEmail(session.email), USERNAME_ADDS_PER_DAY, 86400)) {
      return json({ error: 'That is a lot of people added by username today. Try again tomorrow, or add them by email.' }, { status: 429 }, env, req);
    }
    email = await emailForUsername(env, body.username);
    if (!email) {
      return json({ error: `Nobody can be found as @${String(body.username).trim().replace(/^@/, '')}. Check the spelling, or add them by email.`, code: 'no_username' },
        { status: 404 }, env, req);
    }
  }
  // "editor" is still accepted so an older client, or a share link built before
  // roles existed, keeps working; it means what it always meant.
  const wanted = role === 'editor' ? 'crew' : role;
  if (!slug || !email || !RACE_ROLES.includes(wanted)) {
    return json({ error: `slug, email or username, role (${RACE_ROLES.join('|')}) required` }, { status: 400 }, env, req);
  }
  let raceCfg;
  try { raceCfg = await requireAccessManager(env, slug, session.email, session); }
  catch (err) { return json({ error: err.message }, { status: err.status || 500 }, env, req); }

  // The cap belongs to whoever owns the race, and it counts the people who can
  // write. Viewers are not crew and are never capped: telling somebody they may
  // not be watched is not a business model.
  if (WRITING_ROLES.has(wanted)) {
    const ent = await raceOwnerEntitlements(env, raceCfg);
    const current = racePeople(raceCfg).filter(pp => WRITING_ROLES.has(pp.role) && pp.email !== email);
    if (overCap(ent.maxCrewPerRace, current.length + 1, current.length)) {
      return json({
        error: `This race is on the ${PLANS[ent.plan].label} plan, which allows ${ent.maxCrewPerRace} crew. Upgrade to add more.`,
        code: 'plan_limit', limit: 'maxCrewPerRace', plan: ent.plan
      }, { status: 402 }, env, req);
    }
  }

  const updated = await mutateRaceConfig(env, slug, (cfg) => {
    const people = racePeople(cfg).filter(p => p.email !== email);
    people.push({ email, role: wanted });
    return setRacePeople(cfg, people);
  }, `hub: add ${wanted} ${email} to ${slug}`, session.email);

  return json({
    people: updated.people || [],
    editors: updated.editors || [],
    viewers: updated.viewers || []
  }, {}, env, req);
}

async function handleAccessRemove(req, env) {
  const session = await requireAuth(req, env);
  if (!session || !session.email) return json({ error: 'Unauthorized' }, { status: 401 }, env, req);
  let body;
  try { body = await req.json(); }
  catch (e) { return json({ error: 'Invalid JSON' }, { status: 400 }, env, req); }
  const { slug } = body || {};
  const email = normalizeEmail(body && body.email);
  if (!slug || !email) {
    return json({ error: 'slug and email required' }, { status: 400 }, env, req);
  }
  let raceCfg;
  try { raceCfg = await requireAccessManager(env, slug, session.email, session); }
  catch (err) { return json({ error: err.message }, { status: err.status || 500 }, env, req); }
  if (normalizeEmail(raceCfg.createdBy) === email) {
    return json({ error: 'Cannot remove the creator' }, { status: 400 }, env, req);
  }

  const updated = await mutateRaceConfig(env, slug, (cfg) =>
    setRacePeople(cfg, racePeople(cfg).filter(p => p.email !== email)),
    `hub: revoke access for ${email} on ${slug}`, session.email);

  return json({
    people: updated.people || [],
    editors: updated.editors || [],
    viewers: updated.viewers || []
  }, {}, env, req);
}

// Creator only, deliberately. The point of the switch is that the person who
// owns the race decides whether the rest of the team can hand out access; a
// team member who could flip it themselves would just be inviting by two steps
// instead of one.
// Your own profile, or a teammate's, and only ever through a race you both
// work. Letting any signed-in account read any email's profile would turn this
// into a way to ask "does this person have an account here", so the caller has
// to name a race they can write and the subject has to be on it.
async function handleProfileGet(req, env) {
  const session = await requireAuth(req, env);
  if (!session || !session.email) return json({ error: 'Unauthorized' }, { status: 401 }, env, req);
  if (!env.AUTH_KV) return json({ error: 'Profiles require AUTH_KV KV namespace binding' }, { status: 503 }, env, req);

  const url = new URL(req.url);
  const wanted = normalizeEmail(url.searchParams.get('email')) || normalizeEmail(session.email);
  const slug = url.searchParams.get('slug');

  if (wanted !== normalizeEmail(session.email)) {
    if (!slug) return json({ error: 'slug required to read a teammate profile' }, { status: 400 }, env, req);
    const raceCfg = await loadRaceConfigNow(env, slug);
    if (!raceCfg) return json({ error: 'Race not found' }, { status: 404 }, env, req);
    if (!canEditRace(raceCfg, session.email)) {
      return json({ error: 'Forbidden, no write access on this race' }, { status: 403 }, env, req);
    }
    // On the race, and there by their own doing. Somebody the caller has
    // only typed onto a race is answered exactly as somebody who is not on
    // it, or owning a race would be enough to read any account's profile.
    if (roleForRace(raceCfg, wanted) === null || !hasJoined(raceCfg, wanted)) {
      return json({ error: 'That person is not on this race' }, { status: 404 }, env, req);
    }
  }

  const profile = await loadProfile(env, wanted);
  // Nothing here is secret to a teammate, but say plainly whose it is so a
  // client cannot mistake someone else's numbers for the signed-in user's.
  return json({ profile, own: wanted === normalizeEmail(session.email) }, {}, env, req);
}

// Your own, only. There is no reason for one account to write another's.
async function handleProfileSave(req, env) {
  const session = await requireAuth(req, env);
  if (!session || !session.email) return json({ error: 'Unauthorized' }, { status: 401 }, env, req);
  if (!env.AUTH_KV) return json({ error: 'Profiles require AUTH_KV KV namespace binding' }, { status: 503 }, env, req);
  let body;
  try { body = await req.json(); }
  catch (e) { return json({ error: 'Invalid JSON' }, { status: 400 }, env, req); }

  const email = normalizeEmail(session.email);
  const profile = {
    email,
    firstName: typeof body.firstName === 'string' ? body.firstName.trim().slice(0, 80) : '',
    lastName: typeof body.lastName === 'string' ? body.lastName.trim().slice(0, 80) : '',
    displayName: typeof body.displayName === 'string' ? body.displayName.trim().slice(0, 80) : '',
    targets: cleanTargets(body.targets),
    phaseTargets: cleanPhaseTargets(body.phaseTargets),
    notes: typeof body.notes === 'string' ? body.notes.slice(0, PROFILE_NOTES_MAX) : '',
    updatedAt: new Date().toISOString()
  };
  await env.AUTH_KV.put('profile:' + email, JSON.stringify(profile));
  return json({ profile }, {}, env, req);
}

// ---------- a racer's own results ----------
// The profile page: every race this account is linked to as a runner, with
// that runner's legs, plus what the racer has written down about each one
// since (official time, place, a report) and races run before SendOff.
//
// Linked means the race's runner record carries this account's address,
// which is the link the settings page writes and racer mode reads. A race
// you crewed is not your race and does not appear. Private races are included:
// this page is only ever the account's own. A public profile, when there is
// one, is a separate answer with its own rules about what it may show.
//
// What the racer adds lives in KV under results:<email>, one document per
// account. It is theirs and small, and nothing else reads it.
const RESULTS_KEY = (email) => 'results:' + normalizeEmail(email);
const RESULT_TEXT = { ageGroup: 20, resultsUrl: 500, dnfWhere: 120, report: 5000, changeNext: 1000 };
const RESULT_PLACES = ['placeOverall', 'fieldOverall', 'placeGender', 'fieldGender', 'placeAge', 'fieldAge'];

async function loadResults(env, email) {
  const empty = { bySlug: {}, manual: [], notMine: [] };
  if (!env.AUTH_KV) return empty;
  try {
    const raw = await env.AUTH_KV.get(RESULTS_KEY(email));
    const j = raw ? JSON.parse(raw) : null;
    return { bySlug: (j && j.bySlug) || {}, manual: Array.isArray(j && j.manual) ? j.manual : [],
             notMine: Array.isArray(j && j.notMine) ? j.notMine : [] };
  } catch (e) { return empty; }
}

// One result, cleaned. Anything not understood is dropped rather than stored,
// and a field that is present but wrong is an error rather than a silent
// blank, so the form can say which.
function cleanResult(body, manual) {
  const out = {};
  const bad = (field, why) => { throw Object.assign(new Error(`${field}: ${why}`), { field }); };
  if (body.officialSec != null && body.officialSec !== '') {
    const s = Number(body.officialSec);
    if (!Number.isInteger(s) || s <= 0 || s > 30 * 86400) bad('officialSec', 'a finish time in seconds, up to 30 days');
    out.officialSec = s;
  }
  for (const k of RESULT_PLACES) {
    if (body[k] == null || body[k] === '') continue;
    const n = Number(body[k]);
    if (!Number.isInteger(n) || n < 1 || n > 100000) bad(k, 'a whole number from 1');
    out[k] = n;
  }
  for (const [a, b] of [['placeOverall', 'fieldOverall'], ['placeGender', 'fieldGender'], ['placeAge', 'fieldAge']]) {
    if (out[a] && out[b] && out[a] > out[b]) bad(a, `cannot be more than ${b}`);
  }
  for (const [k, max] of Object.entries(RESULT_TEXT)) {
    if (body[k] == null || body[k] === '') continue;
    if (typeof body[k] !== 'string') bad(k, 'text');
    const v = body[k].trim().slice(0, max);
    if (v) out[k] = v;
  }
  if (out.resultsUrl && !/^https?:\/\/[^\s]+$/i.test(out.resultsUrl)) bad('resultsUrl', 'a web address starting http');
  out.dnf = !!body.dnf;
  if (out.dnf) delete out.officialSec;
  if (manual) {
    const name = typeof body.name === 'string' ? body.name.trim().slice(0, 120) : '';
    if (!name) bad('name', 'required');
    out.name = name;
    if (typeof body.date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(body.date)) bad('date', 'YYYY-MM-DD');
    out.date = body.date;
    const mi = Number(body.distanceMi);
    if (!(mi > 0 && mi <= 1000)) bad('distanceMi', 'miles, more than 0');
    out.distanceMi = Math.round(mi * 100) / 100;
    if (body.climbFt != null && body.climbFt !== '') {
      const ft = Number(body.climbFt);
      if (!(ft >= 0 && ft <= 200000)) bad('climbFt', 'feet');
      out.climbFt = Math.round(ft);
    }
    if (body.location) out.location = String(body.location).trim().slice(0, 120);
    if (body.activity) {
      if (!/^[a-z-]{1,24}$/.test(String(body.activity))) bad('activity', 'an activity key');
      out.activity = String(body.activity);
    }
    if (!out.dnf && !out.officialSec) bad('officialSec', 'a finish time, or mark it a DNF');
  }
  out.updatedAt = new Date().toISOString();
  return out;
}

// A race's data, from wherever it is: D1 for any race the mirror has, git
// for one it has never seen.
async function loadRaceDataNow(env, slug) {
  const path = `races/${slug}/data.json`;
  try {
    const m = await readFromD1(env, path);
    if (m) return JSON.parse(base64ToUtf8(JSON.parse(m).content));
  } catch (e) { /* fall through to git */ }
  try {
    const r = await githubGetJson(env, path);
    return r.missing ? null : r.data;
  } catch (e) { return null; }
}

async function handleMyResults(req, env) {
  const session = await requireAuth(req, env);
  if (!session || !session.email) return json({ error: 'Unauthorized' }, { status: 401 }, env, req);
  const me = normalizeEmail(session.email);
  const results = await loadResults(env, me);

  const slugs = (await listRaceSlugs(env)) || [];
  const races = [], candidates = [], hidden = [];
  for (const slug of slugs) {
    let cfg = null;
    try { cfg = await loadRaceConfigNow(env, slug); } catch (e) { continue; }
    if (!cfg) continue;
    const runners = cfg.runners || [];
    const mine = runners.find(r => r && normalizeEmail(r.email) === me);
    if (mine) {
      const data = await loadRaceDataNow(env, slug);
      const legs = (((data && data.runners) || []).find(r => r && r.id === mine.id) || {}).legs || [];
      // Only what the page needs, and only this runner: the rest of the
      // roster, their addresses and the crew notes stay where they are.
      races.push({
        slug,
        visibility: cfg.visibility === 'private' ? 'private' : 'public',
        config: {
          name: cfg.name, location: cfg.location, startTime: cfg.startTime,
          activity: cfg.activity, courseType: cfg.courseType, course: cfg.course,
          cutoffs: cfg.cutoffs, units: cfg.units, fuelMetrics: cfg.fuelMetrics,
          fuelPresets: cfg.fuelPresets,
          runners: [{ id: mine.id, name: mine.name, bib: mine.bib, email: me }]
        },
        runner: { id: mine.id, legs }
      });
      continue;
    }
    // Not linked, but this account made the race or is on it as a racer, and
    // a runner on it is linked to nobody: very likely them, before linking
    // existed. The page offers "this is me", which is an ordinary config save.
    const role = roleForRace(cfg, me);
    const canLink = normalizeEmail(cfg.createdBy) === me || role === 'owner' || role === 'racer';
    const unlinked = runners.filter(r => r && r.id && !r.email);
    if (canLink && unlinked.length && canEditRace(cfg, me)) {
      const entry = { slug, name: cfg.name, startTime: cfg.startTime,
        runners: unlinked.map(r => ({ id: r.id, name: r.name })) };
      // "Not me" puts it aside rather than forgetting it: a race you made for
      // somebody else is not yours, but a tap by mistake should be undoable.
      (results.notMine.includes(slug) ? hidden : candidates).push(entry);
    }
  }
  return json({ email: me, races, candidates, hidden, results }, {}, env, req);
}

async function handleMyResultSave(req, env) {
  const session = await requireAuth(req, env);
  if (!session || !session.email) return json({ error: 'Unauthorized' }, { status: 401 }, env, req);
  if (!env.AUTH_KV) return json({ error: 'Results need AUTH_KV' }, { status: 503 }, env, req);
  let body;
  try { body = await req.json(); } catch (e) { return json({ error: 'Invalid JSON' }, { status: 400 }, env, req); }
  const me = normalizeEmail(session.email);
  const doc = await loadResults(env, me);
  let saved;
  try {
    if (body.slug) {
      // A result for a SendOff race: only one this account is linked to. The
      // check is the same one /my-results makes, so nobody writes a result
      // against a race they did not run.
      const cfg = await loadRaceConfigNow(env, String(body.slug));
      const linked = cfg && (cfg.runners || []).some(r => r && normalizeEmail(r.email) === me);
      if (!linked) return json({ error: 'You are not linked to a runner on that race' }, { status: 403 }, env, req);
      saved = cleanResult(body.result || {}, false);
      doc.bySlug[String(body.slug)] = saved;
    } else {
      saved = cleanResult(body.result || {}, true);
      const id = body.id && /^m-[a-f0-9-]{8,40}$/.test(String(body.id)) ? String(body.id) : 'm-' + crypto.randomUUID();
      saved.id = id;
      const i = doc.manual.findIndex(m => m.id === id);
      if (i >= 0) doc.manual[i] = saved; else {
        if (doc.manual.length >= 500) return json({ error: 'That is a lot of races. 500 is the limit.' }, { status: 400 }, env, req);
        doc.manual.push(saved);
      }
    }
  } catch (e) {
    return json({ error: e.message, field: e.field || null }, { status: 400 }, env, req);
  }
  await env.AUTH_KV.put(RESULTS_KEY(me), JSON.stringify(doc));
  return json({ result: saved, results: doc }, {}, env, req);
}

// "Not me" on a race the profile offered to link, or taking that back. Only a
// list of slugs this account has said are not its own; the race is untouched.
async function handleMyResultNotMine(req, env) {
  const session = await requireAuth(req, env);
  if (!session || !session.email) return json({ error: 'Unauthorized' }, { status: 401 }, env, req);
  if (!env.AUTH_KV) return json({ error: 'Results need AUTH_KV' }, { status: 503 }, env, req);
  let body;
  try { body = await req.json(); } catch (e) { return json({ error: 'Invalid JSON' }, { status: 400 }, env, req); }
  const slug = typeof body.slug === 'string' ? body.slug.trim() : '';
  if (!/^[a-z0-9-]{1,120}$/.test(slug)) return json({ error: 'slug required' }, { status: 400 }, env, req);
  const me = normalizeEmail(session.email);
  const doc = await loadResults(env, me);
  const set = new Set(doc.notMine);
  if (body.undo) set.delete(slug); else set.add(slug);
  doc.notMine = [...set].slice(-1000);
  await env.AUTH_KV.put(RESULTS_KEY(me), JSON.stringify(doc));
  return json({ results: doc }, {}, env, req);
}

async function handleMyResultDelete(req, env) {
  const session = await requireAuth(req, env);
  if (!session || !session.email) return json({ error: 'Unauthorized' }, { status: 401 }, env, req);
  if (!env.AUTH_KV) return json({ error: 'Results need AUTH_KV' }, { status: 503 }, env, req);
  let body;
  try { body = await req.json(); } catch (e) { return json({ error: 'Invalid JSON' }, { status: 400 }, env, req); }
  const me = normalizeEmail(session.email);
  const doc = await loadResults(env, me);
  if (body.slug) delete doc.bySlug[String(body.slug)];
  else if (body.id) doc.manual = doc.manual.filter(m => m.id !== String(body.id));
  else return json({ error: 'slug or id required' }, { status: 400 }, env, req);
  await env.AUTH_KV.put(RESULTS_KEY(me), JSON.stringify(doc));
  return json({ results: doc }, {}, env, req);
}

async function handleTeamInvite(req, env) {
  const session = await requireAuth(req, env);
  if (!session || !session.email) return json({ error: 'Unauthorized' }, { status: 401 }, env, req);
  let body;
  try { body = await req.json(); }
  catch (e) { return json({ error: 'Invalid JSON' }, { status: 400 }, env, req); }
  const { slug } = body || {};
  const allowed = !!(body && body.allowed);
  if (!slug) return json({ error: 'slug required' }, { status: 400 }, env, req);

  const raceCfg = await loadRaceConfigNow(env, slug);
  if (!raceCfg) return json({ error: 'Race not found' }, { status: 404 }, env, req);
  if (roleForRace(raceCfg, session.email) !== 'owner') {
    return json({ error: 'Only the race creator can change this' }, { status: 403 }, env, req);
  }

  const updated = await mutateRaceConfig(env, slug, (cfg) => {
    cfg.teamCanInvite = allowed;
    return cfg;
  }, `hub: ${allowed ? 'allow' : 'stop'} team invites on ${slug}`, session.email);

  return json({ teamCanInvite: !!updated.teamCanInvite }, {}, env, req);
}

async function handleInvite(req, env) {
  const session = await requireAuth(req, env);
  if (!session || !session.email) return json({ error: 'Unauthorized' }, { status: 401 }, env, req);
  if (!env.AUTH_KV) return json({ error: 'Invites require AUTH_KV KV namespace binding' }, { status: 503 }, env, req);
  let body;
  try { body = await req.json(); }
  catch (e) { return json({ error: 'Invalid JSON' }, { status: 400 }, env, req); }
  const { slug } = body || {};
  const email = normalizeEmail(body && body.email);
  const role = body && body.role;
  // "editor" is still accepted so an older client, or a share link built before
  // roles existed, keeps working; it means what it always meant.
  const wanted = role === 'editor' ? 'crew' : role;
  if (!slug || !email || !RACE_ROLES.includes(wanted)) {
    return json({ error: `slug, email, role (${RACE_ROLES.join('|')}) required` }, { status: 400 }, env, req);
  }
  try { await requireAccessManager(env, slug, session.email, session); }
  catch (err) { return json({ error: err.message }, { status: err.status || 500 }, env, req); }

  const token = randomToken(24);
  const expiresAt = Date.now() + INVITE_TTL_DAYS * 24 * 3600 * 1000;
  await env.AUTH_KV.put('invite:' + token, JSON.stringify({
    email, slug, role: wanted,
    createdBy: session.email,
    createdAt: new Date().toISOString(),
    expiresAt
  }), { expiration: Math.floor(expiresAt / 1000) });

  const base = publicBaseUrl(env, req);
  const url = (base ? base : '') + `/signup?invite=${encodeURIComponent(token)}`;
  return json({ token, url, email, slug, role, expiresAt }, {}, env, req);
}

async function handleInviteInfo(req, env) {
  if (!env.AUTH_KV) return json({ error: 'Invites require AUTH_KV KV namespace binding' }, { status: 503 }, env, req);
  const url = new URL(req.url);
  const token = url.searchParams.get('token');
  if (!token) return json({ error: 'Missing token' }, { status: 400 }, env, req);
  const raw = await env.AUTH_KV.get('invite:' + token);
  if (!raw) return json({ error: 'Invite not found or expired' }, { status: 404 }, env, req);
  let inv;
  try { inv = JSON.parse(raw); }
  catch (e) { return json({ error: 'Corrupt invite' }, { status: 500 }, env, req); }
  if (inv.expiresAt && inv.expiresAt < Date.now()) {
    return json({ error: 'Invite expired' }, { status: 410 }, env, req);
  }
  // Also indicate whether an account for this email already exists, so
  // signup.html can change its prompt accordingly.
  const existing = await lookupUser(env, inv.email);
  return json({
    email: inv.email, slug: inv.slug, role: inv.role,
    expiresAt: inv.expiresAt, accountExists: !!existing
  }, {}, env, req);
}

async function handleAcceptInvite(req, env) {
  if (!env.AUTH_KV) return json({ error: 'Invites require AUTH_KV KV namespace binding' }, { status: 503 }, env, req);
  let body;
  try { body = await req.json(); }
  catch (e) { return json({ error: 'Invalid JSON' }, { status: 400 }, env, req); }
  const { token, password } = body || {};
  if (!token || !password) return json({ error: 'token and password required' }, { status: 400 }, env, req);
  if (password.length < 8) return json({ error: 'Password must be at least 8 characters' }, { status: 400 }, env, req);

  const raw = await env.AUTH_KV.get('invite:' + token);
  if (!raw) return json({ error: 'Invite not found or expired' }, { status: 404 }, env, req);
  let inv;
  try { inv = JSON.parse(raw); }
  catch (e) { return json({ error: 'Corrupt invite' }, { status: 500 }, env, req); }
  if (inv.expiresAt && inv.expiresAt < Date.now()) {
    await env.AUTH_KV.delete('invite:' + token);
    return json({ error: 'Invite expired' }, { status: 410 }, env, req);
  }

  const existing = await lookupUser(env, inv.email);
  if (!existing) {
    try { await createUserInKv(env, inv.email, password, 'crew'); }
    catch (err) { return json({ error: err.message || 'Could not create account' }, { status: 500 }, env, req); }
  } else {
    // Existing account: require the user to prove they own it by typing the
    // correct current password. We don't change their password.
    const ok = await verifyPassword(password, existing.hash, existing.salt, existing.iterations);
    if (!ok) {
      return json({
        error: 'This email already has an account. Sign in with your existing password to accept the invite.'
      }, { status: 401 }, env, req);
    }
  }

  // Add to race ACL.
  try {
    await mutateRaceConfig(env, inv.slug, (cfg) => {
      const email = normalizeEmail(inv.email);
      const role = inv.role === 'editor' ? 'crew' : inv.role;
      const people = racePeople(cfg).filter(p => p.email !== email);
      people.push({ email, role: RACE_ROLES.includes(role) ? role : 'viewer' });
      setRacePeople(cfg, people);
      // Accepting an invite is joining the race, by the person's own hand.
      cfg.joined = [...(cfg.joined || []), email];
      return cfg;
    }, `hub: accept invite on ${inv.slug}`, inv.email);
  } catch (err) {
    return json({ error: err.message || 'Could not update race ACL' }, { status: 500 }, env, req);
  }

  await env.AUTH_KV.delete('invite:' + token);

  const exp = Date.now() + SESSION_HOURS * 3600 * 1000;
  const sessionToken = await signJwt({ sub: inv.email, email: inv.email, role: 'crew',
    ep: (existing && existing.sessionEpoch) || 0, exp }, env.JWT_SECRET);
  return json({
    token: sessionToken,
    email: inv.email, username: inv.email,
    role: 'crew',
    expiresAt: exp,
    slug: inv.slug, raceRole: inv.role,
    accountCreated: !existing
  }, {}, env, req);
}

async function handleShareLink(req, env) {
  const session = await requireAuth(req, env);
  if (!session || !session.email) return json({ error: 'Unauthorized' }, { status: 401 }, env, req);
  if (!env.AUTH_KV) return json({ error: 'Share links require AUTH_KV KV namespace binding' }, { status: 503 }, env, req);
  let body;
  try { body = await req.json(); }
  catch (e) { return json({ error: 'Invalid JSON' }, { status: 400 }, env, req); }
  const { slug, role, label, expiresInDays } = body || {};
  if (!slug || !['view', 'edit'].includes(role)) {
    return json({ error: 'slug and role (view|edit) required' }, { status: 400 }, env, req);
  }
  if (role === 'edit') {
    return json({ error: 'Edit share links are not supported: invite an account instead' }, { status: 400 }, env, req);
  }
  let shareCfg;
  try { shareCfg = await requireAccessManager(env, slug, session.email, session); }
  catch (err) { return json({ error: err.message }, { status: err.status || 500 }, env, req); }

  const shareEnt = await raceOwnerEntitlements(env, shareCfg);
  if (!shareEnt.shareLinks) {
    return json({
      error: `Share links are a Pro feature. This race is on the ${PLANS[shareEnt.plan].label} plan.`,
      code: 'plan_limit', limit: 'shareLinks', plan: shareEnt.plan
    }, { status: 402 }, env, req);
  }

  const token = randomToken(18);
  const ttlDays = (typeof expiresInDays === 'number' && expiresInDays > 0)
    ? Math.min(expiresInDays, 365) : SHARE_TTL_DAYS_DEFAULT;
  const expiresAt = Date.now() + ttlDays * 24 * 3600 * 1000;
  await env.AUTH_KV.put('share:' + token, JSON.stringify({
    slug, role, label: label || null,
    createdBy: session.email,
    createdAt: new Date().toISOString(),
    expiresAt
  }), { expiration: Math.floor(expiresAt / 1000) });

  const base = publicBaseUrl(env, req);
  const url = (base ? base : '') + `/race?id=${encodeURIComponent(slug)}&t=${encodeURIComponent(token)}`;
  return json({ token, url, slug, role, expiresAt }, {}, env, req);
}

async function handleShareRevoke(req, env) {
  const session = await requireAuth(req, env);
  if (!session || !session.email) return json({ error: 'Unauthorized' }, { status: 401 }, env, req);
  if (!env.AUTH_KV) return json({ error: 'Share links require AUTH_KV KV namespace binding' }, { status: 503 }, env, req);
  let body;
  try { body = await req.json(); }
  catch (e) { return json({ error: 'Invalid JSON' }, { status: 400 }, env, req); }
  const { token } = body || {};
  if (!token) return json({ error: 'token required' }, { status: 400 }, env, req);
  // The token may be a share link (share:), a race invite (invite:), or a
  // hub account invite (acct:): this endpoint revokes any of them.
  let kvKey = 'share:' + token;
  let raw = await env.AUTH_KV.get(kvKey);
  if (!raw) { kvKey = 'invite:' + token; raw = await env.AUTH_KV.get(kvKey); }
  if (!raw) { kvKey = 'acct:' + token; raw = await env.AUTH_KV.get(kvKey); }
  if (!raw) return json({ ok: true }, {}, env, req); // already gone
  let rec;
  try { rec = JSON.parse(raw); }
  catch (e) { return json({ error: 'Corrupt token' }, { status: 500 }, env, req); }
  if (kvKey.startsWith('acct:')) {
    // Account invites aren't race-scoped: gate on the hub admin role.
    if (session.role !== 'admin') return json({ error: 'Admins only' }, { status: 403 }, env, req);
  } else {
    try { await requireAccessManager(env, rec.slug, session.email, session); }
    catch (err) { return json({ error: err.message }, { status: err.status || 500 }, env, req); }
  }
  await env.AUTH_KV.delete(kvKey);
  return json({ ok: true }, {}, env, req);
}

// ---------- the AI as crew ----------
// An assistant invited onto one race as crew for one racer. Its credential is
// a KV record naming the race and the racer, like a share link but for
// writing intake rather than reading, and it is taken away the same way. It
// is never a person's password and never a session: it cannot open any other
// race, read the roster, or reach any endpoint but /mcp/<token>. What it can
// do there is in src/ai-crew.js.
const AI_CREW_TTL_DAYS = 30;
const AI_CREW_MAX_PER_RACE = 5;
const AI_CREW_TOKEN = /^[A-Za-z0-9_-]{20,100}$/;

async function aiCrewRecord(env, token) {
  if (!env.AUTH_KV || !token || !AI_CREW_TOKEN.test(token)) return null;
  const raw = await env.AUTH_KV.get('aicrew:' + token);
  if (!raw) return null;
  let rec;
  try { rec = JSON.parse(raw); } catch (e) { return null; }
  if (!rec || !rec.slug || !rec.runnerId) return null;
  if (rec.expiresAt && Date.now() > rec.expiresAt) return null;
  return rec;
}

async function aiCrewForRace(env, slug) {
  const out = [];
  if (!env.AUTH_KV) return out;
  const list = await env.AUTH_KV.list({ prefix: 'aicrew:' });
  for (const k of list.keys) {
    const raw = await env.AUTH_KV.get(k.name);
    if (!raw) continue;
    try {
      const rec = JSON.parse(raw);
      if (rec.slug === slug && !(rec.expiresAt && Date.now() > rec.expiresAt)) {
        out.push(Object.assign({ token: k.name.slice('aicrew:'.length) }, rec));
      }
    } catch (e) {}
  }
  return out;
}

// The address an assistant is given. The worker's own, because that is what
// answers it, and the credential is the last part of the path: a connector is
// set up by pasting one URL, and most have nowhere else to put a secret.
function aiCrewUrl(req, env, token) {
  const u = new URL(req.url);
  return `${u.origin}${env.MOUNT_PATH || ''}/mcp/${token}`;
}

async function handleAiCrewCreate(req, env) {
  const session = await requireAuth(req, env);
  if (!session || !session.email) return json({ error: 'Unauthorized' }, { status: 401 }, env, req);
  if (!env.AUTH_KV) return json({ error: 'AI crew needs the AUTH_KV namespace' }, { status: 503 }, env, req);
  let body;
  try { body = await req.json(); }
  catch (e) { return json({ error: 'Invalid JSON' }, { status: 400 }, env, req); }
  const { slug, runnerId } = body || {};
  if (!slug || !runnerId) return json({ error: 'slug and runnerId required' }, { status: 400 }, env, req);
  let cfg;
  try { cfg = await requireAccessManager(env, slug, session.email, session); }
  catch (err) { return json({ error: err.message }, { status: err.status || 500 }, env, req); }
  const ent = await raceOwnerEntitlements(env, cfg);
  if (!ent.aiCrew) {
    return json({
      error: `An AI as crew is a Pro feature. This race is on the ${PLANS[ent.plan].label} plan.`,
      code: 'plan_limit', limit: 'aiCrew', plan: ent.plan
    }, { status: 402 }, env, req);
  }
  // aiCrew.ALL: one assistant crewing every racer on the race (2026-11-21).
  const runner = runnerId === aiCrew.ALL ? { id: aiCrew.ALL } : (cfg.runners || []).find(r => r && r.id === runnerId);
  if (!runner) return json({ error: 'No such racer on this race' }, { status: 400 }, env, req);
  if (runnerId === aiCrew.ALL && !(cfg.runners || []).length) return json({ error: 'This race has no racers yet' }, { status: 400 }, env, req);
  const have = await aiCrewForRace(env, slug);
  if (have.length >= AI_CREW_MAX_PER_RACE) {
    return json({ error: `A race can have ${AI_CREW_MAX_PER_RACE} AI crew at once. Remove one first.` }, { status: 400 }, env, req);
  }
  const label = String(body.label || '').replace(/\s+/g, ' ').trim().slice(0, 40) || 'AI crew';
  // Long enough to outlast the race: a link made a month ahead should not die
  // the week before, and one made on the morning should not die mid-race.
  const now = Date.now();
  const start = Date.parse(cfg.startTime);
  const end = isNaN(start) ? now : start + ((+(cfg.cutoffs && cfg.cutoffs.totalHours) || 48) * 3600e3);
  const expiresAt = Math.min(now + 365 * 864e5, Math.max(now + AI_CREW_TTL_DAYS * 864e5, end + 7 * 864e5));
  const token = randomToken(24);
  const rec = { slug, runnerId, label, createdBy: normalizeEmail(session.email),
    createdAt: new Date(now).toISOString(), expiresAt };
  await env.AUTH_KV.put('aicrew:' + token, JSON.stringify(rec), { expiration: Math.floor(expiresAt / 1000) });
  return json({ token, url: aiCrewUrl(req, env, token), runnerId, label, expiresAt }, {}, env, req);
}

async function handleAiCrewList(req, env) {
  const session = await requireAuth(req, env);
  if (!session || !session.email) return json({ error: 'Unauthorized' }, { status: 401 }, env, req);
  const slug = new URL(req.url).searchParams.get('slug');
  if (!slug) return json({ error: 'Missing slug' }, { status: 400 }, env, req);
  let cfg;
  try { cfg = await requireRaceWriter(env, slug, session.email, session); }
  catch (err) { return json({ error: err.message }, { status: err.status || 500 }, env, req); }
  // Everybody who can write the race sees that an AI is on it, and for whom.
  // Only those who can hand out access see its address, which is its key.
  const manager = canManageAccess(cfg, session.email) || asSiteAdmin(env, session);
  const names = Object.fromEntries((cfg.runners || []).map(r => [r.id, r.name || r.id]));
  let list = [];
  try { list = await aiCrewForRace(env, slug); } catch (e) { list = null; }
  return json({ aiCrew: list && list.map(r => Object.assign({
    label: r.label, runnerId: r.runnerId,
    runnerName: r.runnerId === aiCrew.ALL ? 'every racer' : (names[r.runnerId] || r.runnerId),
    createdAt: r.createdAt, expiresAt: r.expiresAt
  }, manager ? { token: r.token, url: aiCrewUrl(req, env, r.token) } : {})), canManage: manager }, {}, env, req);
}

async function handleAiCrewRevoke(req, env) {
  const session = await requireAuth(req, env);
  if (!session || !session.email) return json({ error: 'Unauthorized' }, { status: 401 }, env, req);
  if (!env.AUTH_KV) return json({ error: 'AI crew needs the AUTH_KV namespace' }, { status: 503 }, env, req);
  let body;
  try { body = await req.json(); }
  catch (e) { return json({ error: 'Invalid JSON' }, { status: 400 }, env, req); }
  const token = body && body.token;
  if (!token || !AI_CREW_TOKEN.test(token)) return json({ error: 'token required' }, { status: 400 }, env, req);
  const raw = await env.AUTH_KV.get('aicrew:' + token);
  if (!raw) return json({ ok: true }, {}, env, req);
  let rec;
  try { rec = JSON.parse(raw); } catch (e) { rec = null; }
  if (rec && rec.slug) {
    try { await requireAccessManager(env, rec.slug, session.email, session); }
    catch (err) { return json({ error: err.message }, { status: err.status || 500 }, env, req); }
  } else if (!asSiteAdmin(env, session)) {
    return json({ error: 'Forbidden' }, { status: 403 }, env, req);
  }
  await env.AUTH_KV.delete('aicrew:' + token);
  return json({ ok: true }, {}, env, req);
}

// data.json changed the way a crew member's press changes it: read, change,
// write back under the version guard, and again if somebody else got there
// first. Then the same nudge a press sends, so open pages see it.
async function mutateRaceData(env, ctx, slug, change, who) {
  const path = `races/${slug}/data.json`;
  for (let i = 0; i < 4; i++) {
    let doc = null, sha = null;
    const m = await readFromD1(env, path);
    if (m) {
      const e = JSON.parse(m);
      doc = JSON.parse(base64ToUtf8(e.content)); sha = e.sha;
    } else {
      const r = await githubGetJson(env, path);
      doc = r.missing ? null : r.data; sha = r.sha;
    }
    if (!doc || typeof doc !== 'object') doc = { runners: [] };
    const result = change(doc);
    doc.lastUpdated = new Date().toISOString();
    const failed = await commitToD1(env, path, JSON.stringify(doc, null, 2) + '\n', who || 'ai-crew', sha);
    if (!failed) {
      await purgeReadCache(env, path);
      if (ctx && ctx.waitUntil) ctx.waitUntil(publishChange(env, path));
      return result;
    }
    if (failed.status !== 409) throw new Error(failed.error || 'Could not save that');
  }
  throw new Error('The race was busy. Try again in a moment.');
}

// ---------- a backyard's bell ----------
// With automatic send-off, a runner back by a bell left on it. The pages write
// that down as the bell rings, and everything that reads the race works it
// out anyway, but a backyard can run for days with nobody's page open in the
// small hours. So every scheduled run writes down the send-offs the bells have
// made since. The time written is the bell's, however late this run is.
//
// One query for every race that might be a backyard; the rest of the work is
// per race and only for one that has started and is not over.
async function runBells(env, ctx, now = Date.now()) {
  if (!env.DB) return { races: 0, written: 0 };
  let rows = [];
  try {
    rows = (await env.DB.prepare(`SELECT slug, config, data FROM races WHERE config LIKE '%backyard%'`).all()).results || [];
  } catch (e) { return { races: 0, written: 0 }; }
  let races = 0, written = 0;
  for (const row of rows) {
    try {
      const cfg = JSON.parse(row.config || '{}');
      if (!aiCrew.isBackyard(cfg) || (cfg.backyard && cfg.backyard.autoStart === false)) continue;
      const start = Date.parse(cfg.startTime);
      // Not yet started, or started more than ten days ago: nothing to do.
      if (!(start <= now) || now - start > 10 * 86400e3) continue;
      const data = JSON.parse(row.data || '{}');
      const ids = new Set((cfg.runners || []).map(r => r && r.id).filter(Boolean));
      const due = [...ids].map(id => {
        const r = (data.runners || []).find(x => x && x.id === id) || { id, legs: [] };
        const d = aiCrew.bellStartDue(cfg, r, now);
        return d ? { id, ...d } : null;
      }).filter(Boolean);
      races++;
      if (!due.length) continue;
      await mutateRaceData(env, ctx, row.slug, (doc) => {
        doc.runners = Array.isArray(doc.runners) ? doc.runners : [];
        for (const d of due) {
          let r = doc.runners.find(x => x && x.id === d.id);
          if (!r) { r = { id: d.id, legs: [] }; doc.runners.push(r); }
          // Again against the copy being written: a page may have got there.
          const again = aiCrew.bellStartDue(cfg, r, now);
          if (!again || again.leg !== d.leg) continue;
          r.legs = Array.isArray(r.legs) ? r.legs : [];
          let leg = r.legs.find(l => l && l.index === d.leg);
          if (!leg) { leg = { index: d.leg }; r.legs.push(leg); r.legs.sort((a, b) => a.index - b.index); }
          leg.startTime = d.startTime;
          written++;
        }
      }, 'bell');
    } catch (e) { /* one race that cannot be read is that race's alone */ }
  }
  return { races, written };
}

function mcpHeaders() {
  // Any origin: an MCP client is a program, not one of the site's pages, and
  // the credential is in the path, not in a cookie a page could ride on.
  return {
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization, Mcp-Session-Id, Mcp-Protocol-Version',
    'Access-Control-Max-Age': '86400'
  };
}

async function handleMcp(req, env, ctx, pathToken) {
  const h = mcpHeaders();
  const send = (status, body) => new Response(body == null ? null : JSON.stringify(body),
    { status, headers: Object.assign({}, h, body == null ? {} : { 'Content-Type': 'application/json' }) });
  if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: h });
  // Nothing to stream and no session to end: every answer comes back on the
  // POST that asked for it.
  if (req.method !== 'POST') return new Response(null, { status: 405, headers: Object.assign({ Allow: 'POST, OPTIONS' }, h) });
  const bearer = (req.headers.get('Authorization') || '').replace(/^Bearer\s+/i, '').trim();
  const token = pathToken || bearer || null;
  const rec = await aiCrewRecord(env, token);
  if (!rec) {
    return send(404, { jsonrpc: '2.0', id: null,
      error: { code: -32001, message: 'This SendOff AI crew link was removed or has expired. Ask the race owner for a new one.' } });
  }
  let body;
  try { body = await req.json(); }
  catch (e) { return send(400, { jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } }); }

  // Loaded once per request, on first use, and checked against the race as it
  // is now: a race deleted, a racer taken off it, or an owner no longer on a
  // plan with AI crew all close the door.
  let loaded = null;
  const load = async () => {
    if (loaded) return loaded;
    const cfg = await loadRaceConfigNow(env, rec.slug);
    if (!cfg) throw new Error('This race no longer exists.');
    const all = rec.runnerId === aiCrew.ALL;
    const runner = all ? { name: null } : (cfg.runners || []).find(r => r && r.id === rec.runnerId);
    if (!runner) throw new Error('The racer this AI crew was for is no longer on the race.');
    if (all && !(cfg.runners || []).length) throw new Error('This race has no racers on it.');
    const ent = await raceOwnerEntitlements(env, cfg);
    if (!ent.aiCrew) throw new Error('AI crew is a Pro feature, and this race is no longer on Pro.');
    const data = await loadRaceDataNow(env, rec.slug);
    loaded = { cfg, data, runnerId: rec.runnerId, runnerName: runner.name || null };
    return loaded;
  };
  const io = {
    load,
    now: () => Date.now(),
    write: async (fn) => {
      const { cfg } = await load();
      const result = await mutateRaceData(env, ctx, rec.slug, (doc) => fn(doc, cfg, rec.runnerId));
      loaded = null;
      return result;
    }
  };
  const one = async (msg) => {
    try { return await aiCrew.handleRpc(msg, io); }
    catch (e) {
      return { jsonrpc: '2.0', id: (msg && msg.id) ?? null, error: { code: -32603, message: e && e.message ? e.message : String(e) } };
    }
  };
  if (Array.isArray(body)) {
    const out = (await Promise.all(body.slice(0, 20).map(one))).filter(Boolean);
    return out.length ? send(200, out) : send(202, null);
  }
  const out = await one(body);
  return out ? send(200, out) : send(202, null);
}

// Every race created from the wizard gets a zero-padded numeric prefix on its
// slug (000042-forest-fifty), so two races sharing a name never collide. The
// counter has to see private races too, and those are deliberately absent from
// races/index.json, so it comes from listRaceSlugs rather than the manifest.
const RACE_ID_DIGITS = 6;

// Every races/<slug>/ folder name in the repo, or null if the tree listing
// failed. One GitHub call for the lot, which is why it is a tree listing and
// not a walk.
async function gitRaceSlugs(env) {
  const treeUrl = `https://api.github.com/repos/${env.GITHUB_OWNER}/${env.GITHUB_REPO}/git/trees/${encodeURIComponent(env.GITHUB_BRANCH || 'main')}?recursive=1`;
  const res = await fetch(treeUrl, {
    headers: {
      Authorization: `token ${env.GITHUB_TOKEN}`,
      Accept: 'application/vnd.github.v3+json',
      'User-Agent': 'race-dashboard-proxy'
    }
  });
  if (!res.ok) return null;
  const tree = await res.json();
  return (tree.tree || [])
    .filter(t => t.type === 'blob' && /^races\/[^/]+\/config\.json$/.test(t.path))
    .map(t => t.path.split('/')[1]);
}

// The same list from the mirror, or null when there is no database to ask.
// A deleted race is deleted from this table in the same batch that takes its
// legs and its roster, so a row here means a race that exists.
async function mirroredSlugs(env) {
  if (!env.DB) return null;
  try {
    return ((await env.DB.prepare('SELECT slug FROM races').all()).results || [])
      .map(r => r.slug).filter(Boolean);
  } catch (e) { return null; }
}

// Every race this deployment knows about, from both stores, or null when
// neither could answer.
//
// Both, and not whichever one is the authority, because the two do not hold
// the same races. Git has everything made before the mirror; the mirror has
// everything made since git stopped being written. A list from either alone is
// a list with a hole in it, and what falls in the hole is different at each
// caller: the race-number counter hands out a number already in use, /my-races
// leaves a private race off the hub, and the admin view shows an account fewer
// races than it has.
async function listRaceSlugs(env) {
  const [git, mirrored] = await Promise.all([
    gitRaceSlugs(env).catch(() => null),
    mirroredSlugs(env)
  ]);
  if (git === null && mirrored === null) return null;
  return [...new Set([...(git || []), ...(mirrored || [])])];
}

// Highest prefix in use, plus one. Slugs without a numeric prefix (the races
// that predate this scheme) simply don't count toward the maximum. The number
// alone tells the caller nothing about who owns which race, so any signed-in
// user may ask for one.
async function handleNextRaceId(req, env) {
  const session = await requireAuth(req, env);
  if (!session || !session.email) return json({ error: 'Unauthorized' }, { status: 401 }, env, req);

  const slugs = await listRaceSlugs(env);
  if (!slugs) return json({ error: 'Could not list existing races' }, { status: 502 }, env, req);

  let max = 0;
  for (const slug of slugs) {
    const m = /^(\d+)-/.exec(slug);
    if (!m) continue;
    const n = parseInt(m[1], 10);
    if (n > max) max = n;
  }
  return json({ id: String(max + 1).padStart(RACE_ID_DIGITS, '0') }, {}, env, req);
}

async function handleMyRaces(req, env) {
  const session = await requireAuth(req, env);
  if (!session || !session.email) return json({ error: 'Unauthorized' }, { status: 401 }, env, req);

  const r = await githubGetJson(env, 'races/index.json');
  const publicEntries = (r.data && r.data.races) || [];

  // Public races are already listed; we add private races the user has access
  // to. Those are deliberately absent from the manifest, so they have to be
  // enumerated, and listRaceSlugs asks both stores: an unlisted race made
  // since race writes moved to D1 is in the mirror and nowhere else, and a
  // tree listing alone would leave its own creator's hub without it.
  const slugs = await listRaceSlugs(env);
  if (!slugs) {
    return json({ races: publicEntries }, {}, env, req);
  }

  const seen = new Set(publicEntries.map(e => e.slug));
  const privateAccessible = [];
  for (const slug of slugs) {
    if (seen.has(slug)) continue;
    let cfg = null;
    try { cfg = await loadRaceConfigNow(env, slug); } catch (e) { continue; }
    if (!cfg) continue;
    // A race you are on belongs on your hub because you are on it, not because
    // a public file happens to mention it. This used to require the config to
    // say `private`, which meant a public race missing from the manifest was
    // listed for nobody at all: not on the hub, because the hub reads the
    // manifest, and not here either. Its own crew could still open it by link
    // and had no way to find the link.
    //
    // Found on 2026-09-23 with a race in exactly that state. The manifest
    // entry had been removed by hand while the stored config still said
    // public, which is not something the app does to itself: the visibility
    // endpoint writes the config first and the manifest second, so a manifest
    // write that fails leaves a race that is already private and is found
    // below. It stranded a real race anyway, and the fix is to stop the
    // listing depending on the manifest at all.
    if (!canViewRace(cfg, session.email)) continue;
    // Somebody with no role on a public race can view it, which is what makes
    // it public; that is not a reason to put it on their own list.
    if (cfg.visibility !== 'private' && !roleForRace(cfg, session.email)) continue;
    privateAccessible.push({
      slug,
      name: cfg.name,
      location: cfg.location,
      startTime: cfg.startTime,
      courseType: cfg.courseType,
      activity: cfg.activity,
      totalDistanceMi: cfg.course ? +aiCrew.totalDistanceMi(cfg).toFixed(2) : 0,
      ...(aiCrew.isTimed(cfg) ? { format: aiCrew.isBackyard(cfg) ? 'backyard' : 'timed' } : {}),
      runnerNames: (cfg.runners || []).map(r => r.name),
      cutoffHours: cfg.cutoffs && cfg.cutoffs.totalHours || null,
      visibility: cfg.visibility === 'private' ? 'private' : 'public',
      // So the hub card can say unlisted rather than private for a race that
      // was on the hub once. Not a person's data: it is a fact about what this
      // race has already published, and only its own crew are sent it.
      everPublic: !!cfg.everPublic,
      mine: normalizeEmail(cfg.createdBy) === normalizeEmail(session.email),
      myRole: roleForRace(cfg, session.email),
      role: roleForRace(cfg, session.email) || 'viewer'
    });
    seen.add(slug);
  }

  // We deliberately don't annotate public-race entries with the caller's
  // role, that would mean fetching every config.json on each /my-races
  // call. Editor status for public races is determined when the user opens
  // race.html (which fetches config.json once for that race and renders the
  // manage-access panel accordingly).
  // The public manifest is a file anyone can read, so it names nobody. Which
  // of those races are the caller's own is answered here instead, where there
  // is a session to answer it for.
  const annotated = [];
  for (const e of publicEntries) {
    const cfg = await loadRaceConfigNow(env, e.slug).catch(() => null);
    const role = cfg ? roleForRace(cfg, session.email) : null;
    annotated.push(Object.assign({}, e, {
      mine: !!(cfg && normalizeEmail(cfg.createdBy) === normalizeEmail(session.email)),
      myRole: role
    }));
  }
  return json({ races: [...annotated, ...privateAccessible] }, {}, env, req);
}

// ---------- changing who can see a race ----------
// Visibility was settable once, at creation, and pinned by handleCommit on
// every write afterwards. That pin is right and stays: `visibility` is an ACL
// field, and a file write must never be able to move one. What was missing was
// a door, so the only way to unlist a race was to delete it and make it again,
// which for a race anybody had actually worked was no option at all.
//
// This is the door. It is narrow on purpose: it reads the stored config,
// changes exactly one field, and writes it back. Nothing the caller sends ever
// reaches the stored document, so there is no shape of request that can move a
// second field through here.

// The stored config row and the token a write has to echo. Its own read rather
// than readFromD1, which is gated on READ_FROM_D1: writes go to D1 regardless,
// and reading the wrong store here would mean writing with a version token the
// authority has never heard of.
async function d1ConfigRow(env, slug) {
  if (!env.DB || !slug) return null;
  try {
    const r = (await env.DB.prepare(
      'SELECT config, config_sha FROM races WHERE slug = ?').bind(slug).all()).results[0];
    if (!r || !r.config || r.config === '{}' || !r.config_sha) return null;
    return { text: r.config, sha: r.config_sha };
  } catch (e) { return null; }
}

// Read, change, write, through whichever store is the authority, retrying on a
// conflict the way every other mutator here does.
async function mutateStoredRaceConfig(env, slug, mutate, message, actor) {
  const path = `races/${slug}/config.json`;
  let lastErr = null;
  for (let attempt = 0; attempt < 4; attempt++) {
    {
      const row = await d1ConfigRow(env, slug);
      if (row) {
        let cfg = null;
        try { cfg = JSON.parse(row.text); } catch (e) { cfg = null; }
        if (cfg) {
          const next = mutate(cfg) || cfg;
          const failed = await commitToD1(
            env, path, JSON.stringify(next, null, 2) + '\n', actor, row.sha);
          if (!failed) { await purgeReadCache(env, path); return next; }
          if (failed.status !== 409) throw new Error(failed.error);
          lastErr = new Error(failed.error);
          continue;   // somebody else wrote between the read and the write
        }
      }
      // No row: a race made before the mirror. It is in git, and git is where
      // this has to go.
    }
    const r = await githubGetJson(env, path);
    if (r.missing) throw new Error(`Race not found: ${slug}`);
    const next = mutate(r.data) || r.data;
    try {
      const put = await githubPutJson(env, path, next, r.sha, message, actor);
      // The mirror, last and best-effort, exactly as handleCommit does it: git
      // has taken the write and it is true whatever happens here. Without it a
      // deployment that still writes git would leave the row behind, and the
      // visibility column on that row is what the hub filters on.
      try {
        await mirrorToD1(env, path, JSON.stringify(next, null, 2) + '\n', actor,
          ((put && put.content) || {}).sha || null);
      } catch (e) { /* the admin page is what says the two disagree */ }
      await purgeReadCache(env, path);
      return next;
    } catch (err) {
      lastErr = err;
      if (!/\b409\b/.test(err.message)) throw err;
    }
  }
  throw lastErr || new Error('Too many conflicts changing that race');
}

// The course follows the visibility, because it is the one file that would
// otherwise stay published. A GPX is a list of coordinates and the most
// revealing file a race has; leaving it in a public repository for a race
// somebody just took off the hub would make the unlisting a lie.
//
// Returns null when it is done, or a reason. A race with no course at all is
// done: there is nothing to move and that is not a failure.
// The two raw-file git calls the moves below need. Not githubPutJson, which
// serializes an object; these carry a GPX and an HTML page.
const ghUrl = (env, path) =>
  `https://api.github.com/repos/${env.GITHUB_OWNER}/${env.GITHUB_REPO}/contents/${ghPath(path)}`;
const ghHeaders = (env) => ({
  Authorization: `token ${env.GITHUB_TOKEN}`,
  Accept: 'application/vnd.github.v3+json',
  'Content-Type': 'application/json',
  'User-Agent': 'race-dashboard-proxy'
});
async function gitPutRaw(env, path, text, message, sha) {
  const body = { message: commitMessage(message), branch: env.GITHUB_BRANCH || 'main',
                 content: utf8ToBase64(text) };
  if (sha) body.sha = sha;
  const res = await fetch(ghUrl(env, path),
    { method: 'PUT', headers: ghHeaders(env), body: JSON.stringify(body) });
  await purgeReadCache(env, path);
  return res;
}
async function gitDeleteRaw(env, path, sha, message) {
  const res = await fetch(ghUrl(env, path), {
    method: 'DELETE', headers: ghHeaders(env),
    body: JSON.stringify({ message: commitMessage(message), sha,
                           branch: env.GITHUB_BRANCH || 'main' })
  });
  await purgeReadCache(env, path);
  return res;
}

// A loop removed, or given a file under another name, leaves a course file
// nothing names any more. It goes when the config that stopped naming it is
// saved: from the bucket for an unlisted race, from the repository for a
// public one, since a course file is a list of coordinates either way.
// course.gpx is the race's own and is never removed here.
async function dropRemovedCourseFiles(env, path, before, content) {
  if (!before || !/^races\/[^/]+\/config\.json$/.test(path)) return;
  let after;
  try { after = JSON.parse(content); } catch (e) { return; }
  const keep = new Set(courseFilesOf(after));
  const slug = racePathSlug(path);
  for (const name of courseFilesOf(before)) {
    if (name === 'course.gpx' || keep.has(name)) continue;
    const file = `races/${slug}/${name}`;
    if (env.MEDIA) await deletePrivateCourse(env, slug, name);
    try {
      const res = await githubGet(env, file);
      if (res.ok) {
        const j = await res.json();
        if (j && j.sha) await gitDeleteRaw(env, file, j.sha, `hub: ${slug}, ${name} is on no loop now`);
      }
    } catch (e) { /* a leftover file, not a failed save */ }
    try { await purgeReadCache(env, file); } catch (e) {}
  }
}

// Every course file the race has, one at a time, and the first reason one
// could not be moved, or null.
async function moveCourseForVisibility(env, slug, want, actor, cfg) {
  let why = null;
  for (const name of courseFilesOf(cfg)) {
    const err = await moveCourseFile(env, slug, name, want);
    if (err && !why) why = name === 'course.gpx' ? err : `${name}: ${err}`;
  }
  return why;
}

async function moveCourseFile(env, slug, name, want) {
  const path = `races/${slug}/${name}`;

  if (want === 'private') {
    const res = await githubGet(env, path);
    if (res.status === 404) return null;
    if (!res.ok) return `could not read the course (${res.status})`;
    if (!env.MEDIA) return 'a private race needs the media bucket for its course';
    let j;
    try { j = await res.json(); } catch (e) { return 'the course came back unreadable'; }
    // GitHub's contents API stops inlining a blob over a megabyte: it answers
    // with an empty body and encoding "none". A detailed GPX can be that big,
    // and without this the copy would be an empty file and the delete below
    // would then destroy the only real one.
    if (j.encoding !== 'base64' || !j.content) {
      return 'the course is too large to move automatically, so it is still in the repo';
    }
    try { await putPrivateCourse(env, slug, name, base64ToUtf8(j.content)); }
    catch (e) { return 'a private race needs the key store for its course'; }
    // Only after the copy has landed. The other order loses the course
    // outright if the bucket write fails.
    const del = await gitDeleteRaw(env, path, j.sha,
      `hub: unlist ${slug}, course out of the repo`);
    // The copy is safe either way, so a failed delete is worth saying and not
    // worth failing over: the race is unlisted and the file is a leftover.
    return del.ok ? null : `the course is in private storage but the old copy is still in the repo`;
  }

  // Going public. The course comes back to git so a spectator with no account
  // gets the map off Pages without a round trip through the worker.
  if (!env.MEDIA) return null;
  let obj = null;
  try { obj = await getPrivateCourse(env, slug, name); } catch (e) { return 'could not read the stored course'; }
  if (!obj) return null;
  const text = await obj.text();
  const res = await gitPutRaw(env, path, text, `hub: list ${slug}, course into the repo`);
  if (!res.ok) return `could not publish the course (${res.status})`;
  await deletePrivateCourse(env, slug, name);   // a leftover object would not be a failure
  return null;
}

// The share page, and the reason unlisting is not finished without it.
//
// tools/make-og.py builds one per public race: races/<slug>/index.html, which
// carries that race's preview tags and forwards into the app, and og.png, the
// card those tags point at. Both are static files on Pages, so they answer
// without the worker ever seeing the request. An "unlisted" race that still
// has an index.html is not unlisted: the address still opens, the preview card
// still renders the race name and the runner's name in a chat window, and the
// only thing the unlisting actually did was take it off a list.
//
// Listing puts the page back, because the hub links to /races/<slug>/ and a
// race listed without one is a card that 404s. Not the card image: nothing
// here can render a PNG. That is the share-cards workflow's job, and it is
// already triggered by the manifest write this makes a moment earlier, so the
// page written here is what stands for the minute or two until the real card
// lands. test/share-pages.mjs is what says so if it never does.
//
// The template below is tools/make-og.py's STUB. Two copies of one page in two
// languages is a thing that drifts, so test/share-pages.mjs holds them
// together; change one and that test names the other.
function sharePageHtml(env, slug, cfg) {
  const base = (env.PUBLIC_BASE_URL || 'https://sendoff.run').replace(/\/+$/, '');
  // Quotes as well as angle brackets. Every use below sits inside a double
  // quoted attribute on a page served from the apex domain, and a race name is
  // whatever somebody typed: `The "Big" Race` would close the attribute, and
  // the character after it decides what that becomes.
  const esc = (v) => String(v == null ? '' : v)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  const day = (iso) => raceDay(iso, cfg.timezone, { month: 'short', day: 'numeric', year: 'numeric' }) ||
    String(iso || '').slice(0, 10);
  // The slug goes into attributes and into the redirect below, so it is
  // escaped too. The endpoint only accepts a slug of letters, digits and
  // dashes, which is what every slug the wizard makes is, so this never has
  // anything to do; it is here because the redirect is a JavaScript string
  // literal and HTML escaping would not save that one on its own.
  slug = esc(slug);
  const names = (cfg.runners || []).map(r => r.name).filter(Boolean);
  const meta = [day(cfg.startTime), cfg.location || '', names.join(' · ')]
    .filter(Boolean).join(' · ');
  const title = esc(cfg.name || slug);
  const desc = esc(meta ? `${meta}: follow live on SendOff.` : 'Follow live on SendOff.');

  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>${title} · SendOff</title>
<meta name="theme-color" content="#0a0f14">
<meta name="description" content="${desc}">
<link rel="canonical" href="${base}/race?id=${slug}">
<meta property="og:type" content="website">
<meta property="og:site_name" content="SendOff">
<meta property="og:title" content="${title}">
<meta property="og:description" content="${desc}">
<meta property="og:url" content="${base}/races/${slug}/">
<meta property="og:image" content="${base}/races/${slug}/og.png">
<meta property="og:image:width" content="1200">
<meta property="og:image:height" content="630">
<meta property="og:image:alt" content="${title}: follow live on SendOff">
<meta name="twitter:card" content="summary_large_image">
<meta name="twitter:title" content="${title}">
<meta name="twitter:description" content="${desc}">
<meta name="twitter:image" content="${base}/races/${slug}/og.png">
<link rel="icon" href="/brand/sendoff-favicon.svg" type="image/svg+xml">
<link rel="icon" type="image/png" sizes="32x32" href="/brand/favicon-32.png">
<link rel="apple-touch-icon" href="/brand/apple-touch-icon.png">
<link rel="manifest" href="/manifest.webmanifest">
<meta name="apple-mobile-web-app-title" content="SendOff">
<style>
  html,body{margin:0;height:100%;background:#0A0F14;color:#F0ECE3;
    font-family:"IBM Plex Sans",ui-sans-serif,system-ui,sans-serif}
  main{height:100%;display:flex;flex-direction:column;align-items:center;
    justify-content:center;gap:14px;text-align:center;padding:24px}
  a{color:#0FB8BF}
</style>
<script>
  // Forward into the app, carrying any share token through untouched.
  var q = location.search.replace(/^\?/, '');
  location.replace('/race?id=${slug}' + (q ? '&' + q : '') + location.hash);
</script>
</head>
<body>
<main>
  <p>Opening ${title}…</p>
  <p><a href="/race?id=${slug}">Continue to the race &rarr;</a></p>
</main>
</body>
</html>
`;
}

// Returns null when it is done, or a reason. Like the course, a page that was
// never built is not a failure: there is nothing to take down.
async function moveSharePageForVisibility(env, slug, want, cfg, actor) {
  const stub = `races/${slug}/index.html`;
  const card = `races/${slug}/og.png`;

  if (want === 'private') {
    const left = [];
    // The finish cards and the list they are drawn from name racers too.
    const extra = [];
    try {
      const dir = await githubGet(env, `races/${slug}`);
      if (dir.ok) {
        const items = await dir.json();
        for (const it of Array.isArray(items) ? items : []) {
          if (it && it.type === 'file' && /^(finishers\.json|finish-[A-Za-z0-9_-]+\.(html|png))$/.test(it.name)) extra.push(it.path);
        }
      }
    } catch (e) { /* the two below are still taken down */ }
    for (const path of [stub, card, ...extra]) {
      const res = await githubGet(env, path);
      if (res.status === 404) continue;
      if (!res.ok) { left.push(path); continue; }
      let j;
      try { j = await res.json(); } catch (e) { left.push(path); continue; }
      const del = await gitDeleteRaw(env, path, j.sha,
        `hub: unlist ${slug}, share page off the site`);
      if (!del.ok) left.push(path);
    }
    // And the race itself. A finished public race has its config.json and
    // data.json committed by archiveRace, and a race from before the database
    // has them there because that was where it lived. Either way they are
    // files on the site: every split, every note the crew wrote, readable by
    // address after the race was taken off the hub. Found in review,
    // 2026-11-12, where unlisting a finished race left both behind.
    //
    // Each goes only once the database holds it, and for a race from before
    // the database it is copied in first: the other order deletes the only
    // copy there is.
    const kept = [];
    for (const file of ['config.json', 'data.json']) {
      const path = `races/${slug}/${file}`;
      let cur;
      try { cur = await githubGetJson(env, path); } catch (e) { kept.push(path); continue; }
      if (cur.missing) continue;
      if (!(await readFromD1(env, path))) {
        await mirrorToD1(env, path, cur.text, actor, cur.sha);
        if (!(await readFromD1(env, path))) { kept.push(path); continue; }
      }
      const del = await gitDeleteRaw(env, path, cur.sha,
        `hub: unlist ${slug}, ${file} off the site`);
      if (!del.ok) kept.push(path);
    }
    // Named, because what is left is a page that still opens the race.
    const why = [];
    if (left.length) why.push(`the share page is still published (${left.join(', ')})`);
    if (kept.length) why.push(`the race's own files are still published (${kept.join(', ')})`);
    return why.length ? why.join('; ') : null;
  }

  // Going public. Written even if one is already there: the name, the date or
  // the roster may have changed while the race was off the hub, and the page
  // carries all three.
  const existing = await githubGet(env, stub);
  let sha = null;
  if (existing.ok) { try { sha = (await existing.json()).sha; } catch (e) { sha = null; } }
  const res = await gitPutRaw(env, stub, sharePageHtml(env, slug, cfg),
    `hub: list ${slug}, share page back on the site`, sha);
  if (!res.ok) return `could not publish the share page (${res.status})`;
  return null;
}

// What the hub lists for a public race. The same fields the wizard writes, so
// a race listed from here is indistinguishable from one listed at creation.
function manifestEntry(slug, cfg) {
  const crs = cfg.course || {};
  // Same reading as Race.course.totalDistanceMi: a loop described by its aid
  // stations has no loopDistanceMi, and taking that at face value would list
  // the race at zero miles.
  // Loops in a pattern add up lap by lap, and a timed race has no distance.
  const total = +aiCrew.totalDistanceMi(cfg).toFixed(2);
  const entry = {
    slug,
    name: cfg.name,
    location: cfg.location,
    startTime: cfg.startTime,
    courseType: cfg.courseType,
    units: cfg.units,
    activity: cfg.activity,
    totalDistanceMi: total,
    ...(aiCrew.isTimed(cfg) ? { format: aiCrew.isBackyard(cfg) ? 'backyard' : 'timed' } : {}),
    runnerNames: (cfg.runners || []).map(r => r.name),
    cutoffHours: (cfg.cutoffs && cfg.cutoffs.totalHours) || null
  };
  // Absent rather than null, to match what the wizard writes.
  for (const k of Object.keys(entry)) if (entry[k] === undefined) delete entry[k];
  return entry;
}

async function handleRaceVisibility(req, env, ctx) {
  const session = await requireAuth(req, env);
  if (!session || !session.email) return json({ error: 'Unauthorized' }, { status: 401 }, env, req);

  let body;
  try { body = await req.json(); }
  catch (e) { return json({ error: 'Invalid JSON' }, { status: 400 }, env, req); }

  // The shape every slug the wizard makes has. Stricter than the path checks
  // the other race endpoints do, because this one writes the slug into an HTML
  // page and into a JavaScript string on it.
  const slug = clip(body && body.slug, 200);
  if (!slug || !/^[a-z0-9][a-z0-9-]*$/i.test(slug)) {
    return json({ error: 'Missing or invalid slug' }, { status: 400 }, env, req);
  }
  const want = body && body.visibility;
  if (want !== 'public' && want !== 'private') {
    return json({ error: 'visibility must be "public" or "private"' }, { status: 400 }, env, req);
  }

  const raceCfg = await loadRaceConfigNow(env, slug);
  if (!raceCfg) return json({ error: 'Race not found' }, { status: 404 }, env, req);

  // The creator, or a site admin. Creator is the same bar as deleting and a
  // stricter one than editing: an editor was invited to help run a race, not to
  // decide who may see it.
  //
  // Admins are here because this is also the moderation lever. A race set up
  // and then never run sits on the public hub forever with nothing behind it,
  // and the person who made it has by definition stopped paying attention: if
  // only they could take it down, nobody ever would. Deleting stays
  // creator-only, because that destroys somebody's race and this does not.
  const isCreator = !!raceCfg.createdBy &&
    normalizeEmail(raceCfg.createdBy) === normalizeEmail(session.email);
  const asAdmin = !isCreator && session.role === 'admin';
  if (!isCreator && !asAdmin) {
    return json({ error: 'Only the race creator can change who can see it' },
      { status: 403 }, env, req);
  }

  const now = String(raceCfg.visibility || 'public');
  if (now === want) {
    return json({ slug, visibility: want, changed: false }, {}, env, req);
  }

  // The same gate creation applies, against the race owner rather than the
  // caller. Not applied to an admin taking a race down: an owner's plan is a
  // reason they cannot hide their own race, never a reason a dead race has to
  // stay on the hub.
  if (want === 'private' && !asAdmin) {
    const ent = await raceOwnerEntitlements(env, raceCfg);
    if (!ent.privateRaces) {
      return json({
        error: `Private races are a Pro feature. You are on the ${PLANS[ent.plan].label} plan.`,
        code: 'plan_limit', limit: 'privateRaces', plan: ent.plan
      }, { status: 402 }, env, req);
    }
  }

  // The config first. Everything below is about where a race is advertised;
  // this is the fact the rest of the worker reads, and nothing else should
  // move until it has.
  try {
    await mutateStoredRaceConfig(env, slug, (cfg) => {
      cfg.visibility = want;
      // Remembered, because taking a race off the hub cannot take back what
      // was published while it was on it: the hub entry, the share page, the
      // preview card and the course file are commits in a public repository
      // and stay in its history. Without this the race reads as plainly
      // private the moment it flips, which is the more comfortable answer and
      // the wrong one. Never unset: going public again makes it public, and
      // coming back is the same one-way door a second time.
      if (now === 'public') cfg.everPublic = true;
      return cfg;
    }, `hub: ${want === 'private' ? 'unlist' : 'list'} race ${slug}`, session.email);
  } catch (err) {
    return json({ error: `Could not change the race: ${err.message || err}` },
      { status: 502 }, env, req);
  }

  // Then the manifest, which is what the hub and every share card read. A
  // race held for review goes public without going on it, and without its
  // share page: both carry the name. Letting the name through lists it.
  const held = want === 'public' && !!(await loadHold(env, slug));
  let manifestErr = null;
  try {
    await mutateJsonAt(env, 'races/index.json', (data) => {
      const out = data && Array.isArray(data.races) ? data : { races: [] };
      out.races = (out.races || []).filter(r => r.slug !== slug);
      if (want === 'public' && !held) out.races.push(manifestEntry(slug, raceCfg));
      out.lastUpdated = new Date().toISOString();
      return out;
    }, `hub: ${want === 'private' ? 'unregister' : 'register'} race ${slug}`,
       session.email, 'empty');
  } catch (e) {
    manifestErr = e.message || String(e);
  }

  // Both of these return a reason rather than throwing, and both are wrapped
  // anyway: a bucket or a network that fails in a way neither anticipated must
  // not turn a config change that already landed into a 500 the caller reads
  // as "nothing happened".
  let courseErr = null, shareErr = null;
  try { courseErr = await moveCourseForVisibility(env, slug, want, session.email, raceCfg); }
  catch (e) { courseErr = `could not move the course: ${e.message || e}`; }
  if (!held) {
    try { shareErr = await moveSharePageForVisibility(env, slug, want, raceCfg, session.email); }
    catch (e) { shareErr = `could not move the share page: ${e.message || e}`; }
  }
  // Unlisting takes a finished race's archive out of the repository, so
  // listing it again puts it back, the way the next split written would have.
  // After the response, like every other archive.
  if (want === 'public' && !held && ctx && ctx.waitUntil) ctx.waitUntil(archiveIfDone(env, slug));

  // Reported rather than thrown. The race has changed, and an operator being
  // told which half did not finish can act on it; a 500 that hides a completed
  // config write cannot be acted on at all.
  return json({
    slug, visibility: want, changed: true,
    ...(held ? { held: true } : {}),
    manifestErr: manifestErr || null,
    courseErr: courseErr || null,
    shareErr: shareErr || null
  }, {}, env, req);
}

// ---------- race deletion ----------
// The creator, or a site admin. Deliberately stricter than editing: an editor
// was invited to help run a race, not to destroy one.
//
// Admins were left out at first, on the grounds that deleting destroys
// somebody's race and unlisting does not. Asked for on 2026-11-17: unlisting
// hides a dead race but leaves it in the database for good, and a race made
// by mistake, as a test, or for somebody who has asked for it to go had no
// way out unless its creator came back to do it. Behind the same switch as
// every other admin power over a race (ADMIN_RACE_ACCESS), and the privacy
// page says so.
// Everything a race is, removed: the database rows, the keys named after it,
// its photographs and private courses, its place on the hub and its files in
// the repository. The permission check is the caller's (handleRaceDelete, and
// an account deleting itself with the races it made). Returns { status } and
// what went: 200 clean, 207 partly, 5xx stopped before anything was lost.
async function removeRace(env, slug, raceCfg, actor) {
  // The database first, because it is what answers a read. Deleting the git
  // files and the manifest entry took the race off the hub and out of the
  // repository and left it being served: /get and /public both read the
  // mirror, so a "deleted" race stayed readable by anyone holding its slug.
  // Children before parents, in one batch so a half-delete is not possible.
  let dbErr = null;
  if (env.DB) {
    try {
      await env.DB.batch([
        env.DB.prepare('DELETE FROM legs WHERE slug = ?').bind(slug),
        env.DB.prepare('DELETE FROM race_people WHERE slug = ?').bind(slug),
        env.DB.prepare('DELETE FROM races WHERE slug = ?').bind(slug)
      ]);
    } catch (e) { dbErr = (e && e.message) ? e.message : String(e); }
  }
  if (dbErr) {
    // Stop. Carrying on would strip the race from git and the hub and leave
    // the copy that actually gets served sitting there.
    return { status: 503, error: `Could not remove the race from the database: ${dbErr}` };
  }

  // The keys that carry the slug in their name, so they go directly and cost
  // no list. acl: is the one that matters: it is the roster, which is a list
  // of people's addresses, and it used to outlive the race it belonged to
  // forever. dsc:fin: is who has already been announced as finishing, which
  // would otherwise silence the announcements if the slug were ever reused.
  // held: and nameok: are a review of this race's name, which goes with it.
  if (env.AUTH_KV) {
    for (const key of [ACL_KEY(slug), 'dsc:fin:' + slug, 'created:' + slug, HELD_KEY(slug), NAME_OK_KEY(slug)]) {
      try { await env.AUTH_KV.delete(key); } catch (e) { /* best effort */ }
    }
  }
  if (env.AUTH_KV) {
    // AI crew links and push registrations go the same way as share links
    // and invites, and for a stronger reason: both are keyed to the slug and
    // nothing else, so a race made later under the same slug would have
    // inherited an assistant that can write its splits and phones that are
    // nudged about it. Found in review, 2026-11-12.
    const gonePush = [];
    for (const prefix of ['share:', 'invite:', 'aicrew:', 'push:sub:']) {
      try {
        let cursor;
        do {
          const list = await env.AUTH_KV.list({ prefix, cursor });
          for (const k of (list.keys || [])) {
            const raw = await env.AUTH_KV.get(k.name);
            if (!raw) continue;
            try {
              if (JSON.parse(raw).slug === slug) {
                await env.AUTH_KV.delete(k.name);
                if (prefix === 'push:sub:') gonePush.push(k.name.slice(prefix.length));
              }
            } catch (e) { /* not JSON we wrote; leave it alone */ }
          }
          cursor = list.list_complete ? null : list.cursor;
        } while (cursor);
      } catch (e) { /* tokens for a deleted race fail their slug check anyway */ }
    }
    // The index the cron walks, written once however many registrations went.
    if (gonePush.length) {
      try {
        // By its id, and by the race it names for an entry that carries one.
        await editPushIndex(env, idx => idx.filter(e =>
          !gonePush.includes(pushIdOf(e)) && !(e && typeof e === 'object' && e.slug === slug)));
      } catch (e) { /* runNudges drops an entry whose registration is gone */ }
    }
  }

  // Both of the above run before anything touches git, which is a change of
  // order and not just of place. They used to sit at the end, after the tree
  // listing, so a git call failing left the roster behind with the race that
  // owned it already gone from the database: addresses stranded in KV with
  // nothing left pointing at them. Git is the archive now. The stores that
  // answer a read, and the ones holding people's addresses, go first.

  // The photographs, with the rest of what answers a read. A deleted race that
  // leaves its pictures on a public bucket has not been deleted, and of
  // everything a race holds these are the part somebody would most mind.
  const mediaErr = await deleteRaceMedia(env, slug);
  // And the course, for an unlisted race whose GPX is in R2 rather than git.
  // A list of coordinates is not a thing to leave behind.
  if (env.MEDIA) {
    // The files the config names, and anything else under the race's course
    // prefix: a loop removed in settings leaves its file behind, and it is a
    // list of coordinates all the same.
    await deleteAllPrivateCourses(env, slug, courseFilesOf(raceCfg));
  }

  // Then the manifest. If a file delete then fails we are left with
  // orphaned files, which are invisible and harmless; the other order leaves a
  // listed race whose config 404s, which is the failure we are here to fix.
  let manifestErr = null;
  try {
    await mutateJsonAt(env, 'races/index.json', (data) => {
      const out = data && Array.isArray(data.races) ? data : { races: [] };
      out.races = (out.races || []).filter(r => r.slug !== slug);
      out.lastUpdated = new Date().toISOString();
      return out;
    }, `hub: unregister race ${slug}`, actor, 'empty');
  } catch (e) {
    manifestErr = e.message || String(e);
  }

  // The tree carries a sha per blob, which is exactly what a delete needs.
  const treeUrl = `https://api.github.com/repos/${env.GITHUB_OWNER}/${env.GITHUB_REPO}/git/trees/${encodeURIComponent(env.GITHUB_BRANCH || 'main')}?recursive=1`;
  const treeRes = await fetch(treeUrl, {
    headers: {
      Authorization: `token ${env.GITHUB_TOKEN}`,
      Accept: 'application/vnd.github.v3+json',
      'User-Agent': 'race-dashboard-proxy'
    }
  });
  if (!treeRes.ok) {
    return { status: 502, error: 'Could not list the race files', manifestErr };
  }
  const tree = await treeRes.json();
  const prefix = `races/${slug}/`;
  const files = (tree.tree || []).filter(t => t.type === 'blob' && t.path.startsWith(prefix));

  const deleted = [], failed = [];
  for (const f of files) {
    const res = await fetch(
      `https://api.github.com/repos/${env.GITHUB_OWNER}/${env.GITHUB_REPO}/contents/${ghPath(f.path)}`, {
        method: 'DELETE',
        headers: {
          Authorization: `token ${env.GITHUB_TOKEN}`,
          Accept: 'application/vnd.github.v3+json',
          'Content-Type': 'application/json',
          'User-Agent': 'race-dashboard-proxy'
        },
        body: JSON.stringify({
          message: commitMessage(`hub: delete race ${slug} (${f.path.slice(prefix.length)})`),
          sha: f.sha,
          branch: env.GITHUB_BRANCH || 'main'
        })
      });
    if (res.ok) deleted.push(f.path);
    else failed.push({ path: f.path, status: res.status });
  }

  // Share links and pending invites for a race that no longer exists are dead
  // weight, and an invite accepted afterwards would fail on the missing config
  // with an error nobody can act on. Both key spaces are paginated: a listing
  // that stops at the first page would leave tokens behind on a busy account.

  return { status: (failed.length || manifestErr || mediaErr) ? 207 : 200, deleted, failed, manifestErr, mediaErr };
}

async function handleRaceDelete(req, env) {
  const session = await requireAuth(req, env);
  if (!session || !session.email) return json({ error: 'Unauthorized' }, { status: 401 }, env, req);

  let body;
  try { body = await req.json(); }
  catch (e) { return json({ error: 'Invalid JSON' }, { status: 400 }, env, req); }

  const slug = clip(body && body.slug, 200);
  if (!slug || slug.includes('/') || slug === '.' || slug === '..') {
    return json({ error: 'Missing or invalid slug' }, { status: 400 }, env, req);
  }

  // Through the mirror, which is the authority, or a race created since race
  // writes moved to D1 has no config in git and cannot be deleted at all: the
  // lookup 404s at its own creator.
  const raceCfg = await loadRaceConfigNow(env, slug);
  if (!raceCfg) return json({ error: 'Race not found' }, { status: 404 }, env, req);

  const me = normalizeEmail(session.email);
  const isCreator = !!raceCfg.createdBy && normalizeEmail(raceCfg.createdBy) === me;
  if (!isCreator && !asSiteAdmin(env, session)) {
    return json({ error: 'Only the race creator can delete it' }, { status: 403 }, env, req);
  }
  // An admin deleting somebody else's race says why, and the creator is sent
  // that reason. Checked here rather than only in the page, so no client can
  // delete a race out from under somebody without one.
  const byAdmin = !isCreator;
  const reason = byAdmin ? String((body && body.reason) || '').trim().slice(0, 1000) : '';
  if (byAdmin && reason.length < 3) {
    return json({ error: 'Say why you are deleting this race. The person who made it is sent the reason.' },
      { status: 400 }, env, req);
  }
  const raceName = String(raceCfg.name || slug);
  const creator = raceCfg.createdBy ? normalizeEmail(raceCfg.createdBy) : '';

  const gone = await removeRace(env, slug, raceCfg, session.email);
  if (gone.status >= 500) {
    return json({ error: gone.error, ...(gone.manifestErr ? { manifestErr: gone.manifestErr } : {}) }, { status: gone.status }, env, req);
  }
  const { deleted, failed, manifestErr, mediaErr } = gone;

  // The race is gone from the database by now, which is what makes it gone
  // to everybody, so the creator is told even if some files were left over.
  // The admin is told whether the mail went: mailed true, or why not.
  let mail = {};
  if (byAdmin) {
    if (!creator) mail = { mailed: false, mailErr: 'the race does not say who made it' };
    else {
      const err = await sendMail(env, { to: creator, from: mailFrom(env, 'notify'),
        ...raceDeletedMail(env, raceName, reason) });
      mail = err ? { mailed: false, mailErr: err } : { mailed: true };
      if (err) console.error('race-deleted mail failed:', err);
    }
  }

  if (failed.length || manifestErr || mediaErr) {
    return json({ ok: false, deleted, failed, manifestErr, mediaErr, ...mail }, { status: 207 }, env, req);
  }
  return json({ ok: true, deleted, ...mail }, {}, env, req);
}

// To the person who made a race a site admin has deleted, with the reason the
// admin gave. Not who the admin was: the reason is the useful part, and a
// question goes to the address everything else on the site points at.
function raceDeletedMail(env, name, reason) {
  const h1 = `<h1 style="margin:0 0 14px;font-size:22px;line-height:1.25;color:${MAIL_INK}">` +
             `Your race was deleted</h1>`;
  return {
    subject: 'Your SendOff race was deleted',
    html: mailShell(env, `${name} was deleted by SendOff.`,
      h1 +
      `<p style="margin:0 0 14px">One of SendOff's admins deleted <strong>${escHtml(name)}</strong>, ` +
      `with everything logged on it, its roster and its course. Its share links no longer work.</p>` +
      `<p style="margin:0 0 4px;font-size:13px;color:${MAIL_MUTED}">The reason they gave:</p>` +
      `<p style="margin:0 0 18px;padding:10px 14px;border-left:3px solid ${MAIL_LINK};background:${MAIL_PAGE};` +
        `white-space:pre-wrap">${escHtml(reason)}</p>` +
      `<p style="margin:0;font-size:13px;color:${MAIL_MUTED}">If you think this was a mistake, write to ` +
      `<a href="mailto:info@sendoff.run" style="color:${MAIL_LINK}">info@sendoff.run</a>.</p>`),
    text: `Your race was deleted\n\nOne of SendOff's admins deleted ${name}, with everything logged on it, ` +
          `its roster and its course. Its share links no longer work.\n\nThe reason they gave:\n\n${reason}\n\n` +
          `If you think this was a mistake, write to info@sendoff.run.\n\n` +
          `SendOff, live crew tracking for ultras. ${mailBase(env)}\n`
  };
}

// ---------- billing (Stripe) ----------
// Built 2026-11-23 and switched off: see src/billing.js for what each setting
// does and ROADMAP.md for turning it on. Nothing here charges anybody unless
// BILLING is set and the Stripe keys are in place.
async function readBilling(env, email) {
  if (!env.AUTH_KV || !email) return null;
  const raw = await env.AUTH_KV.get('billing:' + normalizeEmail(email));
  if (!raw) return null;
  try { return JSON.parse(raw); } catch (e) { return null; }
}

function billingBase(env) {
  return (env.PUBLIC_BASE_URL || 'https://sendoff.run').replace(/\/+$/, '');
}

// What the account page needs: whether to offer anything at all, the plan
// now, and the subscription if there is one. A person with a subscription
// always sees it, even with billing switched back off, so they can manage it.
async function handleBillingGet(req, env) {
  const session = await requireAuth(req, env);
  if (!session || !session.email) return json({ error: 'Unauthorized' }, { status: 401 }, env, req);
  const email = normalizeEmail(session.email);
  const user = await lookupUser(env, email);
  const bill = await readBilling(env, email);
  const open = billing.openTo(env, session);
  const ent = entitlementsFor(user);
  return json({
    enabled: open || !!bill,
    canSubscribe: open && !!user && user.source === 'kv' && !(bill && billing.paidStatus(bill.status)),
    canManage: !!(bill && bill.customerId && env.STRIPE_SECRET_KEY),
    intervals: open ? Object.keys(billing.prices(env)) : [],
    trialDays: open ? billing.trialFor(env, bill, await trialUsedBefore(env, email)) : 0,
    plan: ent.plan, paid: !!ent.paid,
    subscription: bill ? { status: bill.status, interval: bill.interval, currentPeriodEnd: bill.currentPeriodEnd,
      trialEnd: bill.trialEnd || null, cancelAtPeriodEnd: !!bill.cancelAtPeriodEnd } : null
  }, {}, env, req);
}

async function handleBillingCheckout(req, env) {
  const session = await requireAuth(req, env);
  if (!session || !session.email) return json({ error: 'Unauthorized' }, { status: 401 }, env, req);
  if (!billing.openTo(env, session)) return json({ error: 'Not found' }, { status: 404 }, env, req);
  let body = {};
  try { body = await req.json(); } catch (e) {}
  const interval = body && body.interval === 'year' ? 'year' : 'month';
  if (!billing.prices(env)[interval]) return json({ error: `No ${interval}ly price is set up` }, { status: 400 }, env, req);
  const email = normalizeEmail(session.email);
  const user = await lookupUser(env, email);
  if (!user || user.source !== 'kv') {
    return json({ error: 'This account has no stored record to put a plan on.' }, { status: 400 }, env, req);
  }
  const bill = await readBilling(env, email);
  if (bill && billing.paidStatus(bill.status)) {
    return json({ error: 'You are already on Pro. Manage it from the account page.' }, { status: 409 }, env, req);
  }
  try {
    const s = await billing.stripe(env, 'checkout/sessions',
      billing.checkoutBody(env, { email, customerId: bill && bill.customerId, interval, base: billingBase(env),
        trial: billing.trialFor(env, bill, await trialUsedBefore(env, email)) }));
    return json({ url: s.url }, {}, env, req);
  } catch (err) { return json({ error: err.message }, { status: err.status || 502 }, env, req); }
}

async function handleBillingPortal(req, env) {
  const session = await requireAuth(req, env);
  if (!session || !session.email) return json({ error: 'Unauthorized' }, { status: 401 }, env, req);
  const bill = await readBilling(env, normalizeEmail(session.email));
  if (!bill || !bill.customerId || !env.STRIPE_SECRET_KEY) return json({ error: 'No subscription to manage' }, { status: 404 }, env, req);
  try {
    const s = await billing.stripe(env, 'billing_portal/sessions',
      { customer: bill.customerId, return_url: `${billingBase(env)}/profile` });
    return json({ url: s.url }, {}, env, req);
  } catch (err) { return json({ error: err.message }, { status: err.status || 502 }, env, req); }
}

// A subscription's state, written to the account it belongs to. Events can
// arrive out of order and more than once, so an older event never overwrites
// a newer one for the same subscription, and a finished subscription never
// takes Pro off an account that has since started a new one.
// Whether this address has had a trial before, on this account or one since
// deleted (billing.trialFingerprint).
async function trialUsedBefore(env, email) {
  if (!env.AUTH_KV || !email) return false;
  return (await env.AUTH_KV.get('trialused:' + await billing.trialFingerprint(env, email))) !== null;
}

async function applySubscription(env, email, sub, eventCreated) {
  email = normalizeEmail(email);
  // Recorded first, whatever else this event turns out to be: a subscription
  // that ever had a trial means the address has had its one. Kept when the
  // account is deleted; holds only the date.
  if (sub && sub.trial_end) {
    const k = 'trialused:' + await billing.trialFingerprint(env, email);
    if ((await env.AUTH_KV.get(k)) === null) await env.AUTH_KV.put(k, new Date().toISOString().slice(0, 10));
  }
  const was = (await readBilling(env, email)) || {};
  const now = billing.fromSubscription(sub);
  if (was.subscriptionId === now.subscriptionId && (was.lastEventAt || 0) > eventCreated) return 'stale';
  if (was.subscriptionId && was.subscriptionId !== now.subscriptionId &&
      billing.paidStatus(was.status) && !billing.paidStatus(now.status)) return 'older subscription';
  const rec = Object.assign({}, was, now, { email, lastEventAt: eventCreated, updatedAt: new Date().toISOString() });
  await env.AUTH_KV.put('billing:' + email, JSON.stringify(rec));
  if (now.customerId) await env.AUTH_KV.put('stripecust:' + now.customerId, email);
  const user = await lookupUser(env, email);
  if (user && user.source === 'kv') {
    await putUserRecord(env, email, { paidPlan: billing.paidStatus(now.status) ? 'pro' : null });
  }
  return 'applied';
}

async function stripeGet(env, path) {
  const res = await fetch('https://api.stripe.com/v1/' + path, {
    headers: { Authorization: `Bearer ${env.STRIPE_SECRET_KEY}`, 'Stripe-Version': '2024-06-20' }
  });
  if (!res.ok) throw new Error(`Stripe answered ${res.status}`);
  return res.json();
}

async function handleStripeWebhook(req, env) {
  if (!env.STRIPE_WEBHOOK_SECRET || !env.AUTH_KV) return new Response('Not found', { status: 404 });
  const raw = await req.text();
  if (!(await billing.verify(raw, req.headers.get('Stripe-Signature'), env.STRIPE_WEBHOOK_SECRET))) {
    return new Response('Bad signature', { status: 400 });
  }
  let event;
  try { event = JSON.parse(raw); } catch (e) { return new Response('Bad JSON', { status: 400 }); }
  const obj = event && event.data && event.data.object;
  if (!obj) return new Response('ok');
  // Seen before: Stripe retries anything it did not hear a 2xx for.
  if (event.id && await env.AUTH_KV.get('stripeevt:' + event.id)) return new Response('ok');
  const created = +event.created || 0;
  try {
    if (event.type === 'checkout.session.completed' && obj.mode === 'subscription') {
      const email = obj.client_reference_id || (obj.metadata && obj.metadata.email) || obj.customer_email;
      if (email && obj.subscription && env.STRIPE_SECRET_KEY) {
        const sub = typeof obj.subscription === 'string' ? await stripeGet(env, 'subscriptions/' + obj.subscription) : obj.subscription;
        await applySubscription(env, email, sub, created);
      }
    } else if (/^customer\.subscription\.(created|updated|deleted|paused|resumed)$/.test(event.type || '')) {
      const email = (obj.metadata && obj.metadata.email) ||
        (obj.customer && await env.AUTH_KV.get('stripecust:' + (typeof obj.customer === 'string' ? obj.customer : obj.customer.id)));
      if (email) await applySubscription(env, email, obj, created);
    }
  } catch (err) {
    // A 500 has Stripe try again later, which is what a failed read wants.
    console.error('stripe webhook:', err && err.message ? err.message : err);
    return new Response('Try again', { status: 500 });
  }
  if (event.id) await env.AUTH_KV.put('stripeevt:' + event.id, '1', { expirationTtl: 7 * 86400 });
  return new Response('ok');
}

// ---------- router ----------
export default {
  async fetch(request, env, ctx) {
    try {
      return await route(request, env, ctx);
    } catch (err) {
      // Without this, a throw anywhere below reaches the Workers runtime and
      // comes back as a bare 500 with no CORS headers on it. To a page on
      // another origin that is indistinguishable from the network being down:
      // the browser reports "Failed to fetch" and the message, which is the
      // one useful thing, never arrives. Every uncaught bug in here looked
      // like an outage.
      //
      // The message is safe to hand back. Nothing in this worker puts a secret
      // in one, and the alternative is a person staring at "Failed to fetch"
      // with nothing to tell anybody.
      const msg = (err && err.message) ? err.message : String(err);
      // A roster that could not be read is not a bug in here and it is not a
      // permission decision, it is a store that is briefly unreachable. 503
      // says so, and the client's queue already holds a press on a 503 and
      // retries it, which for somebody standing at an aid station is the
      // difference between a lost split and a slow one.
      //
      // The same for a race the database could not be asked about: it is not
      // missing, and answering as if it were is how a failed read used to
      // become a new race.
      if (err && (err.aclUnavailable || err.raceUnavailable)) {
        return json({ error: msg, retryable: true }, { status: 503 }, env, request);
      }
      return json({ error: msg, unhandled: true }, { status: 500 }, env, request);
    }
  },
  // Every five minutes (wrangler.toml, [triggers]): the send-off nudges.
  async scheduled(event, env, ctx) {
    ctx.waitUntil(runNudges(env).catch(() => {}));
    ctx.waitUntil(runBells(env, ctx).catch(() => {}));
    ctx.waitUntil(migrateLegacyCourses(env).catch(() => {}));
  }
};
export { runNudges, nudgeAfterSec, waitingAt, nudgeDue, pushEndpointOk, migrateLegacyCourses, runBells };

async function route(request, env, ctx) {
    {
      // The AI crew's door, ahead of everything else: it answers its own
      // preflight, because an MCP client is not one of the site's origins.
      const p = new URL(request.url).pathname.slice((env.MOUNT_PATH || '').length).replace(/\/+$/, '');
      const m = /^\/mcp(?:\/([A-Za-z0-9_-]{1,100}))?$/.exec(p);
      if (m) return handleMcp(request, env, ctx, m[1] || null);
    }
    if (request.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: corsHeaders(env, request) });
    }
    const url = new URL(request.url);
    const mount = env.MOUNT_PATH || '';
    let path = url.pathname;
    if (mount && path.startsWith(mount)) path = path.slice(mount.length) || '/';
    path = path.replace(/\/+$/, '') || '/';

    if (request.method === 'GET'  && path === '/live')            return handleLive(request, env);
    if (request.method === 'GET'  && path === '/health')          return json({ ok: true, kv: !!env.AUTH_KV }, {}, env, request);
    if (request.method === 'POST' && path === '/discord/flush')    return handleDiscordFlush(request, env);
    if (request.method === 'POST' && path === '/feedback')         return handleFeedback(request, env);
    if (request.method === 'POST' && path === '/report')           return handleReport(request, env);
    if (request.method === 'GET'  && path === '/reports')          return handleReportList(request, env);
    if (request.method === 'POST' && path === '/reports/resolve')  return handleReportResolve(request, env, ctx);
    if (request.method === 'GET'  && path === '/feedback-list')    return handleFeedbackList(request, env);
    if (request.method === 'GET'  && path === '/feedback-count')   return handleFeedbackCount(request, env);
    if (request.method === 'POST' && path === '/feedback/delete')  return handleFeedbackDelete(request, env);
    if (request.method === 'POST' && path === '/access-request')  return handleAccessRequest(request, env);
    if (request.method === 'GET'  && path === '/access-requests') return handleAccessRequests(request, env);
    if (request.method === 'POST' && path === '/access-request/delete') return handleAccessRequestDelete(request, env);
    if (request.method === 'POST' && path === '/login')           return handleLogin(request, env);
    if (request.method === 'POST' && path === '/login/google')    return handleLoginGoogle(request, env);
    if (request.method === 'POST' && path === '/login/facebook')  return handleLoginFacebook(request, env);
    if (request.method === 'GET'  && path === '/auth-providers')  return handleAuthProviders(request, env);
    if (request.method === 'GET'  && path === '/auth-links')      return handleAuthLinks(request, env);
    if (request.method === 'GET'  && path === '/username')        return handleUsernameGet(request, env);
    if (request.method === 'GET'  && path === '/username/check')  return handleUsernameCheck(request, env);
    if (request.method === 'POST' && path === '/username')        return handleUsernameSet(request, env);
    if (request.method === 'POST' && path === '/username/findable') return handleUsernameFindable(request, env);
    if (request.method === 'GET'  && path === '/users/search')    return handleUserSearch(request, env);
    if (request.method === 'GET'  && path === '/public-profile')  return handlePublicProfile(request, env);
    if (request.method === 'GET'  && path === '/public-profile-settings') return handlePublicProfileSettingsGet(request, env);
    if (request.method === 'POST' && path === '/public-profile-settings') return handlePublicProfileSettingsSave(request, env);
    if (request.method === 'POST' && path === '/auth-links/google')   return handleAuthLinkConnect(request, env, 'google');
    if (request.method === 'POST' && path === '/auth-links/facebook') return handleAuthLinkConnect(request, env, 'facebook');
    if (request.method === 'POST' && path === '/auth-links/remove')   return handleAuthLinkRemove(request, env);
    if (request.method === 'POST' && path === '/accept-invite')   return handleAcceptInvite(request, env);
    if (request.method === 'POST' && path === '/change-password') return handleChangePassword(request, env);
    if (request.method === 'POST' && path === '/reset-link')      return handleResetLink(request, env);
    if (request.method === 'GET'  && path === '/reset-info')      return handleResetInfo(request, env);
    if (request.method === 'POST' && path === '/reset-password')  return handleResetPassword(request, env);
    if (request.method === 'GET'  && path === '/invite-info')     return handleInviteInfo(request, env);
    if (request.method === 'POST' && path === '/commit')          return handleCommit(request, env, ctx);
    if (request.method === 'GET'  && path === '/get')             return handleGet(request, env);
    if (request.method === 'GET'  && path === '/public')          return handlePublicRead(request, env);
    if (request.method === 'POST' && path === '/archive')         return handleArchive(request, env);
    if (request.method === 'POST' && path === '/media')           return handleMediaUpload(request, env, ctx);
    if (request.method === 'GET'  && path === '/media')           return handleMediaList(request, env);
    if (request.method === 'POST' && path === '/media/delete')    return handleMediaDelete(request, env, ctx);
    if (request.method === 'POST' && path === '/media/react')     return handleMediaReact(request, env, ctx);
    if (request.method === 'GET'  && path === '/push/key')         return handlePushKey(request, env);
    if (request.method === 'POST' && path === '/push/subscribe')   return handlePushSubscribe(request, env);
    if (request.method === 'POST' && path === '/push/unsubscribe') return handlePushUnsubscribe(request, env);
    if (request.method === 'POST' && path === '/push/message')     return handlePushMessage(request, env);
    if (request.method === 'GET'  && path === '/media-file')      return handleMediaFile(request, env);
    if (request.method === 'POST' && path === '/invite')          return handleInvite(request, env);
    if (request.method === 'POST' && path === '/share-link')      return handleShareLink(request, env);
    if (request.method === 'POST' && path === '/share/revoke')    return handleShareRevoke(request, env);
    if (request.method === 'POST' && path === '/ai-crew')         return handleAiCrewCreate(request, env);
    if (request.method === 'GET'  && path === '/ai-crew')         return handleAiCrewList(request, env);
    if (request.method === 'POST' && path === '/ai-crew/revoke')  return handleAiCrewRevoke(request, env);
    if (request.method === 'POST' && path === '/access/add')      return handleAccessAdd(request, env);
    if (request.method === 'POST' && path === '/access/remove')   return handleAccessRemove(request, env);
    if (request.method === 'GET'  && path === '/access')          return handleAccessList(request, env);
    if (request.method === 'POST' && path === '/access/team-invite') return handleTeamInvite(request, env);
    if (request.method === 'GET'  && path === '/profile')         return handleProfileGet(request, env);
    if (request.method === 'POST' && path === '/profile')         return handleProfileSave(request, env);
    if (request.method === 'GET'  && path === '/my-races')        return handleMyRaces(request, env);
    if (request.method === 'GET'  && path === '/my-results')      return handleMyResults(request, env);
    if (request.method === 'POST' && path === '/my-results/save') return handleMyResultSave(request, env);
    if (request.method === 'POST' && path === '/my-results/delete') return handleMyResultDelete(request, env);
    if (request.method === 'POST' && path === '/my-results/not-mine') return handleMyResultNotMine(request, env);
    if (request.method === 'GET'  && path === '/next-race-id')    return handleNextRaceId(request, env);
    if (request.method === 'POST' && path === '/race/delete')     return handleRaceDelete(request, env);
    if (request.method === 'POST' && path === '/account-invite')  return handleAccountInvite(request, env);
    if (request.method === 'GET'  && path === '/account-invite-info') return handleAccountInviteInfo(request, env);
    if (request.method === 'POST' && path === '/accept-account-invite') return handleAcceptAccountInvite(request, env);
    if (request.method === 'GET'  && path === '/acl-status')      return handleAclStatus(request, env);
    if (request.method === 'POST' && path === '/race/visibility') return handleRaceVisibility(request, env, ctx);
    if (request.method === 'GET'  && path === '/mail-status')     return handleMailStatus(request, env);
    if (request.method === 'GET'  && path === '/d1-status')       return handleD1Status(request, env);
    if (request.method === 'POST' && path === '/d1-backfill')     return handleD1Backfill(request, env);
    if (request.method === 'GET'  && path === '/entitlements')    return handleEntitlements(request, env);
    if (request.method === 'POST' && path === '/account/plan')    return handleAccountPlan(request, env);
    if (request.method === 'GET'  && path === '/billing')          return handleBillingGet(request, env);
    if (request.method === 'POST' && path === '/billing/checkout') return handleBillingCheckout(request, env);
    if (request.method === 'POST' && path === '/billing/portal')   return handleBillingPortal(request, env);
    if (request.method === 'POST' && path === '/stripe/webhook')   return handleStripeWebhook(request, env);
    if (request.method === 'POST' && path === '/account/name')    return handleAccountName(request, env);
    if (request.method === 'GET'  && path === '/accounts')        return handleAccounts(request, env);
    if (request.method === 'GET'  && path === '/held')            return handleHeldList(request, env);
    if (request.method === 'POST' && path === '/held/approve')    return handleHeldApprove(request, env);
    if (request.method === 'POST' && path === '/account/delete')  return handleAccountDelete(request, env);
    if (request.method === 'GET'  && path === '/account/delete-me') return handleSelfDeletePreview(request, env);
    if (request.method === 'POST' && path === '/account/delete-me') return handleSelfDelete(request, env);
    if (request.method === 'GET'  && path === '/account-races')   return handleAccountRaces(request, env);

    return json({ error: 'Not found', path }, { status: 404 }, env, request);
}
