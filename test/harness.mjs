// Serves the real site on localhost, with a stub standing in for the worker,
// so a real browser with a real service worker can be put into airplane mode.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';

const ROOT = new URL('..', import.meta.url).pathname.replace(/\/$/, '');
const PORT = 8787;
const ME = 'crew@example.com';
// The fixture the browser tests use, not a race anybody might delete. This
// named a real unlisted race until that race was tidied away.
const SLUG = 'zz-fixture-unlisted';

const TYPES = { '.html':'text/html', '.js':'application/javascript', '.css':'text/css',
  '.json':'application/json', '.svg':'image/svg+xml', '.gpx':'application/gpx+xml',
  '.png':'image/png', '.webmanifest':'application/manifest+json', '.woff2':'font/woff2' };

// Races from the repository, then the fixtures beside this file.
//
// The browser tests used to name a real unlisted race out of races/, because
// they need one and the repository had one. Deleting that race broke them, and
// the failure looked like a bug in the app: no crew pages, no role, and a hang.
// A test that a person can break by tidying up is not testing what it says.
const FIXTURES = path.join(ROOT, 'test', 'fixtures', 'races');

// Whatever this run has written, by path, newest wins. Held in memory and gone
// when the harness restarts, which every test does, so no test can leave a
// fixture edited for the next one. It exists so a save can round-trip: a page
// that saves and then reloads to confirm needs the reload to see what it just
// wrote, and without this every save test would be testing the request and not
// the outcome.
const WRITTEN = new Map();

const fileAt = (p) => {
  if (WRITTEN.has(p)) return WRITTEN.get(p);
  for (const base of [ROOT, path.join(ROOT, 'test', 'fixtures')]) {
    const full = path.join(base, p);
    if (fs.existsSync(full)) return fs.readFileSync(full, 'utf8');
  }
  return null;
};
const raceFile = (slug, file) => fileAt(path.posix.join('races', slug, file));

// Photos uploaded during a run. Reset by restarting the harness, which every
// test does.
const MEDIA = [];
// Reactions on those photos: photo id -> emoji -> the set of who reacted,
// where who is the Authorization header, which stands in for an account.
const REACTED = new Map();
const reactionsOf = (id, who) => {
  const byEmoji = REACTED.get(id) || new Map();
  const reactions = {}, mine = [];
  for (const [e, set] of byEmoji) { if (set.size) reactions[e] = set.size; if (who && set.has(who)) mine.push(e); }
  return { reactions, mine };
};
// What the profile page has written down, for this run only.
const RESULTS = { bySlug: {}, manual: [], notMine: [] };
let googleOn = false, facebookOn = false;
const authLinks = { google: null, facebook: null };
// Paying for Pro: off as shipped, the way the real worker is. /api/billing-on
// and /api/billing-subscribed stand in for BILLING being set and for Stripe
// having confirmed a payment. A checkout sends the page straight back to the
// profile with billing=done, as Stripe would after paying.
let billingState = 'off', lastBillingAsk = null, lastDeleteMe = null;
let lastReport = null, lastResolve = null;
let REPORTS = [{ key: 'rpt:2026-12-06T10:00:00Z-a', kind: 'photo', slug: 'zz-fixture-unlisted', raceName: 'Fixture race',
  photoId: 'p1', photoUrl: 'https://media.example/p1.jpg', reason: 'inappropriate', reasonText: 'Nudity, violence or something else inappropriate',
  details: 'Not for kids', email: 'viewer@example.com', account: null, sentAt: '2026-12-06T10:00:00Z' }];
// Usernames: this stub's own, and a small directory of other people. The
// worker's rules are tested against the worker; here 'taken' is taken.
const myHandle = { username: null, findable: true, nextChangeAt: null };
const DIRECTORY = [{ username: 'jasmine_r', displayName: 'Jasmine R', email: 'jasmine@example.com' },
                   { username: 'jasper', displayName: 'Jasper Lee', email: 'jasper@example.com' }];
const addedPeople = [];
const pubSettings = { public: false, indexable: false, races: {} };
let myProfile = { email: ME, firstName: '', lastName: '', displayName: '', targets: {}, phaseTargets: [], notes: '' };

// Whether an invite comes back with a rendered message beside the link. An
// older worker does not send one, and the page has to cope by not offering a
// button that could only fail, which is a thing worth being able to ask for.
let noMail = false;
let LAST_INVITE = null, requestsOn = false, LAST_NAME = null;

// Whether the roster names somebody else as the creator, for the check that
// the creator-only sections stay hidden. And whether a visibility save is
// refused, for the check that the page says so.
let notCreator = false;
let visibilityFails = false;
// Not on the race at all, which is what a site admin is for a race somebody
// else made: the config comes back with no role and the roster is refused.
let notOnRace = false;
let aiCrewLinks = [];

// Whether hub.json advertises the live push. Off by default: a page that
// believes in it opens a websocket, and this server does not speak one.
const pushLog = [];
let livePush = false;
let heldRaces = [{ slug: 'zz-held-race', name: 'Bullsh*t Backyard', words: ['shit'],
  by: 'crew@example.com', at: '2026-10-16T18:00:00.000Z' }];
const approvedHeld = [];
// An account with no Pro entitlements, for the screens that have to say so
// before somebody presses something that cannot work.
let freePlan = false;

const server = http.createServer((req, res) => {
  const url = new URL(req.url, `http://localhost:${PORT}`);
  const send = (code, body, type) => {
    res.writeHead(code, { 'Content-Type': type || 'text/plain',
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Headers': 'Authorization,Content-Type',
      'Date': new Date().toUTCString() });
    res.end(body);
  };
  if (req.method === 'OPTIONS') return send(204, '');

  // hub.json points the site at the stub worker. `live` stays off unless a
  // test asks for it: with it on, every page opens a websocket, and only the
  // one test that stands in for that socket has anything to connect to.
  if (url.pathname === '/hub.json') {
    return send(200, JSON.stringify({
      auth: { proxyUrl: `http://localhost:${PORT}/api` },
      ...(livePush ? { live: true } : {})
    }), 'application/json');
  }
  if (url.pathname === '/live-on') { livePush = true; return send(200, '{"ok":true}', 'application/json'); }

  // --- the stub worker ---
  // A write. Held in memory, so the read that follows it sees it.
  if (url.pathname === '/api/commit') {
    let body = '';
    req.on('data', c => { body += c; });
    return req.on('end', () => {
      if (!req.headers.authorization) return send(401, '{"error":"Unauthorized"}', 'application/json');
      let j;
      try { j = JSON.parse(body); } catch (e) { return send(400, '{"error":"Invalid JSON"}', 'application/json'); }
      if (!j || !j.path || typeof j.content !== 'string') {
        return send(400, '{"error":"Missing path or content"}', 'application/json');
      }
      // What the worker does with a writer who has no role on the race. The
      // stub used to take any write from anybody with a token, which meant a
      // page could say "Saved" here and be refused in production.
      if (notOnRace && /^races\/[^/]+\//.test(j.path)) {
        return send(403, '{"error":"Forbidden, no write access on this race"}', 'application/json');
      }
      WRITTEN.set(j.path, j.content);
      send(200, JSON.stringify({ content: { path: j.path, sha: 'stub-sha-' + WRITTEN.size } }),
           'application/json');
    });
  }
  if (url.pathname === '/api/get') {
    const p = url.searchParams.get('path') || '';
    // The hub manifest is not inside a race, and a save that touches it
    // (aid stations move a race's total distance) has to be able to read it
    // first or the save fails on its second write.
    if (p === 'races/index.json') {
      if (!req.headers.authorization) return send(401, '{"error":"Unauthorized"}', 'application/json');
      const text = fileAt(p) || '{"races":[]}\n';
      return send(200, JSON.stringify({ sha: 'stub-sha', path: p,
        content: Buffer.from(text, 'utf8').toString('base64'), encoding: 'base64' }),
        'application/json');
    }
    const m = p.match(/^races\/([^/]+)\/(.+)$/);
    if (!m) return send(400, '{}', 'application/json');
    // Who is asking. A session, or a share token that names this race, or
    // nobody, which the real worker answers with a 401. A stub token is
    // "stub-<slug>", so a token for the wrong race fails the way a real one
    // would.
    const signedIn = !!req.headers.authorization;
    const tok = url.searchParams.get('t');
    const tokenOk = tok === 'stub-' + m[1];
    if (!signedIn && !tokenOk) return send(401, '{"error":"Unauthorized"}', 'application/json');
    let text = raceFile(m[1], m[2]);
    if (text == null) return send(404, '{"message":"Not Found"}', 'application/json');
    // A race nobody but its people can see. The worker answers a caller with
    // no role on it with a 403, whatever else that caller is allowed to do.
    if (notOnRace && !tokenOk) {
      let vis = null;
      try { vis = JSON.parse(raceFile(m[1], 'config.json') || 'null').visibility; } catch (e) {}
      if (vis !== 'public') {
        return send(403, '{"error":"Forbidden, not invited to this race"}', 'application/json');
      }
    }
    // What the real worker does: injects the caller's role, and the published
    // file names nobody. A token holder is nobody: it grants reading, not a
    // role.
    if (m[2] === 'config.json') {
      const cfg = JSON.parse(text);
      // The role the real worker works out from createdBy and the roster, not
      // a fixed one. It used to be 'crew' for everybody, which made the
      // fixture's own creator a crew member on their own race and hid every
      // creator-only section on the settings page from the tests.
      const mine = String(cfg.createdBy || '').toLowerCase() === ME && !notCreator;
      delete cfg.people; delete cfg.createdBy;
      cfg.myRole = (signedIn && !notOnRace) ? (mine ? 'owner' : 'crew') : null;
      // The dry run predates the activity field; give it one here so the
      // browser check can see the label render.
      if (!cfg.activity) cfg.activity = 'trail-run';
      text = JSON.stringify(cfg, null, 2) + '\n';
    }
    return send(200, JSON.stringify({ sha: 'stub-sha', path: p,
      content: Buffer.from(text, 'utf8').toString('base64'), encoding: 'base64' }),
      'application/json');
  }
  // The published copy. Public races only, no session read at all, and an
  // ETag so a poll that finds nothing new is a 304. Mirrors the real worker's
  // /public closely enough that the client cannot tell the difference.
  if (url.pathname === '/api/public') {
    const p = url.searchParams.get('path') || '';
    const m = p.match(/^races\/([^/]+)\/([^/]+)$/);
    if (!m) return send(404, '{"error":"Not found"}', 'application/json');
    const cfgText = raceFile(m[1], 'config.json');
    let visibility = null;
    try { visibility = JSON.parse(cfgText || 'null').visibility; } catch (e) {}
    // Not public is answered exactly as not found, same as the worker.
    if (visibility !== 'public') return send(404, '{"error":"Not found"}', 'application/json');
    let text = raceFile(m[1], m[2]);
    if (text == null) return send(404, '{"error":"Not found"}', 'application/json');
    if (m[2] === 'config.json') {
      const cfg = JSON.parse(text);
      delete cfg.people; delete cfg.createdBy;
      cfg.myRole = null;
      if (!cfg.activity) cfg.activity = 'trail-run';
      text = JSON.stringify(cfg, null, 2) + '\n';
    }
    const etag = 'W/"pub-' + createHash('sha1').update(text).digest('hex').slice(0, 12) + '"';
    if ((req.headers['if-none-match'] || '').split(',').some(v => v.trim() === etag)) {
      res.writeHead(304, { ETag: etag, 'Cache-Control': 'public, max-age=3',
        'Access-Control-Allow-Origin': '*', 'Access-Control-Expose-Headers': 'ETag' });
      return res.end();
    }
    res.writeHead(200, { 'Content-Type': 'application/json', ETag: etag,
      'Cache-Control': 'public, max-age=3', 'Access-Control-Allow-Origin': '*',
      'Access-Control-Expose-Headers': 'ETag' });
    return res.end(JSON.stringify({ sha: 'stub-sha', path: p,
      content: Buffer.from(text, 'utf8').toString('base64'), encoding: 'base64' }));
  }
  // The profile page. Races are the ones whose runner record carries this
  // stub's address, read from the same files every other endpoint serves, so a
  // test links a racer the way the page does: by saving the config.
  // Sign in with Google. Off until a test turns it on, the way an unset
  // GOOGLE_CLIENT_ID leaves it off. The worker's checks on the token are
  // tested against the worker; here a credential is just a word.
  // The send-off reminder. The real worker keeps these in KV and sends the
  // push; here a test reads back what the page registered.
  if (url.pathname === '/api/push/key') return send(200, JSON.stringify({ key: 'BA' + 'A'.repeat(85) }), 'application/json');
  if (url.pathname === '/api/push/subscribe' || url.pathname === '/api/push/unsubscribe') {
    let body = '';
    req.on('data', c => body += c);
    req.on('end', () => { pushLog.push({ path: url.pathname.slice(10), ...JSON.parse(body || '{}') }); send(200, '{"ok":true}', 'application/json'); });
    return;
  }
  if (url.pathname === '/api/push-log') return send(200, JSON.stringify(pushLog), 'application/json');
  if (url.pathname === '/api/google-on') { googleOn = true; return send(200, '{"ok":true}', 'application/json'); }
  if (url.pathname === '/api/facebook-on') { facebookOn = true; return send(200, '{"ok":true}', 'application/json'); }
  if (url.pathname === '/api/auth-providers') {
    return send(200, JSON.stringify({ google: googleOn ? 'test-client.apps.googleusercontent.com' : null,
      facebook: facebookOn ? '123456789' : null }), 'application/json');
  }
  // The Account box's sign-in methods. The worker's rules are tested against
  // the worker; here a credential or token is a word: 'good' is this
  // account's, 'other' carries another address.
  // Deleting your own account: the races it would take, then the deletion,
  // which needs the password "pw". Nothing is actually deleted here.
  if (url.pathname === '/api/account/delete-me') {
    if (!req.headers.authorization) return send(401, '{"error":"Unauthorized"}', 'application/json');
    if (req.method === 'GET') {
      return send(200, JSON.stringify({ email: ME, paidSubscription: false, racesOn: 2,
        racesMade: [{ slug: 'zz-fixture-unlisted', name: 'Sangre de Cristo 100' }] }), 'application/json');
    }
    let body = '';
    req.on('data', c => { body += c; });
    return req.on('end', () => {
      let j = {}; try { j = JSON.parse(body || '{}'); } catch (e) {}
      lastDeleteMe = j;
      if (j.password !== 'pw') return send(403, '{"error":"That password is not right."}', 'application/json');
      send(200, JSON.stringify({ ok: true, racesDeleted: (j.races || []).length, rostersLeft: 2 }), 'application/json');
    });
  }
  if (url.pathname === '/api/delete-me-last') return send(200, JSON.stringify(lastDeleteMe), 'application/json');
  if (url.pathname === '/api/billing-on') { billingState = 'on'; return send(200, '{"ok":true}'); }
  if (url.pathname === '/api/billing-subscribed') { billingState = 'subscribed'; return send(200, '{"ok":true}'); }
  if (url.pathname === '/api/billing-trialing') { billingState = 'trialing'; return send(200, '{"ok":true}'); }
  if (url.pathname === '/api/billing' && req.method === 'GET') {
    if (!req.headers.authorization) return send(401, '{"error":"Unauthorized"}', 'application/json');
    const sub = billingState === 'subscribed' || billingState === 'trialing';
    return send(200, JSON.stringify(billingState === 'off'
      ? { enabled: false, canSubscribe: false, canManage: false, intervals: [], trialDays: 0, plan: 'pro', paid: false, subscription: null }
      : { enabled: true, canSubscribe: !sub, canManage: sub, intervals: ['month', 'year'], trialDays: sub ? 0 : 30,
          plan: sub ? 'pro' : 'free', paid: sub,
          subscription: !sub ? null : billingState === 'trialing'
            ? { status: 'trialing', interval: 'month', currentPeriodEnd: '2027-01-04T00:00:00Z', trialEnd: '2027-01-04T00:00:00Z', cancelAtPeriodEnd: false }
            : { status: 'active', interval: 'month', currentPeriodEnd: '2026-12-23T00:00:00Z', cancelAtPeriodEnd: false } }), 'application/json');
  }
  if (url.pathname === '/api/billing/checkout' || url.pathname === '/api/billing/portal') {
    let body = '';
    req.on('data', c => { body += c; });
    return req.on('end', () => {
      if (billingState === 'off') return send(404, '{"error":"Not found"}', 'application/json');
      let j = {}; try { j = JSON.parse(body || '{}'); } catch (e) {}
      lastBillingAsk = { path: url.pathname, interval: j.interval || null };
      send(200, JSON.stringify({ url: url.pathname.endsWith('checkout') ? '/profile.html?billing=done' : '/profile.html' }), 'application/json');
    });
  }
  if (url.pathname === '/api/billing-last') return send(200, JSON.stringify(lastBillingAsk), 'application/json');
  if (url.pathname === '/api/auth-links' && req.method === 'GET') {
    if (!req.headers.authorization) return send(401, '{"error":"Unauthorized"}', 'application/json');
    return send(200, JSON.stringify({ email: ME, password: true, google: authLinks.google, facebook: authLinks.facebook,
      available: { google: googleOn, facebook: facebookOn } }), 'application/json');
  }
  if (url.pathname === '/api/auth-links/google' || url.pathname === '/api/auth-links/facebook' || url.pathname === '/api/auth-links/remove') {
    let body = '';
    req.on('data', c => { body += c; });
    return req.on('end', () => {
      if (!req.headers.authorization) return send(401, '{"error":"Unauthorized"}', 'application/json');
      const j = JSON.parse(body || '{}');
      if (url.pathname.endsWith('/remove')) {
        authLinks[j.provider] = null;
        return send(200, JSON.stringify({ ok: true }), 'application/json');
      }
      const p = url.pathname.endsWith('/google') ? 'google' : 'facebook';
      const word = p === 'google' ? j.credential : j.accessToken;
      if (word === 'other') {
        return send(403, JSON.stringify({ error: `That ${p === 'google' ? 'Google' : 'Facebook'} account is for other@example.com, not ${ME}. Connect one that uses ${ME}.`, code: 'wrong_email' }), 'application/json');
      }
      if (word !== 'good') return send(400, '{"error":"Could not be checked"}', 'application/json');
      authLinks[p] = { linkedAt: '2026-10-01T15:00:00Z' };
      send(200, JSON.stringify({ ok: true }), 'application/json');
    });
  }
  // This stub's own profile, kept in memory: what the profile box saves and
  // reads back.
  if (url.pathname === '/api/profile') {
    if (!req.headers.authorization) return send(401, '{"error":"Unauthorized"}', 'application/json');
    if (req.method === 'GET') return send(200, JSON.stringify({ profile: myProfile, own: true }), 'application/json');
    let body = '';
    req.on('data', c => { body += c; });
    return req.on('end', () => {
      const j = JSON.parse(body || '{}');
      myProfile = { email: ME, firstName: j.firstName || '', lastName: j.lastName || '', displayName: j.displayName || '',
        targets: j.targets || {}, phaseTargets: j.phaseTargets || [], notes: j.notes || '' };
      send(200, JSON.stringify({ profile: myProfile }), 'application/json');
    });
  }
  // Public profiles. The worker's filtering is tested against the worker;
  // here the public answer is Sangre's racer, times only, when it is on.
  if (url.pathname === '/api/public-profile-settings') {
    if (!req.headers.authorization) return send(401, '{"error":"Unauthorized"}', 'application/json');
    if (req.method === 'GET') return send(200, JSON.stringify({ ...pubSettings, username: myHandle.username }), 'application/json');
    let body = '';
    req.on('data', c => { body += c; });
    return req.on('end', () => {
      const j = JSON.parse(body || '{}');
      if (j.public === true && !myHandle.username) {
        return send(400, JSON.stringify({ error: 'Pick a username first: it is the address of your public profile.', code: 'no_username' }), 'application/json');
      }
      if (typeof j.public === 'boolean') pubSettings.public = j.public;
      if (typeof j.indexable === 'boolean') pubSettings.indexable = j.indexable;
      if (j.race && j.race.key) {
        const cur = pubSettings.races[j.race.key] || {};
        for (const f of ['hide', 'report', 'fuel']) if (typeof j.race[f] === 'boolean') cur[f] = j.race[f];
        pubSettings.races[j.race.key] = cur;
      }
      send(200, JSON.stringify({ ...pubSettings, username: myHandle.username }), 'application/json');
    });
  }
  if (url.pathname === '/api/public-profile') {
    const u = (url.searchParams.get('u') || '').toLowerCase();
    if (!pubSettings.public || !myHandle.username || u !== myHandle.username.toLowerCase()) {
      return send(404, '{"error":"Not found"}', 'application/json');
    }
    const slug = '000001-sangre-de-cristo-100';
    const cfg = JSON.parse(raceFile(slug, 'config.json') || '{}');
    const data = JSON.parse(raceFile(slug, 'data.json') || '{}');
    const runner = (cfg.runners || [])[0] || {};
    const legs = (((data.runners || []).find(r => r.id === runner.id) || {}).legs || [])
      .map(l => ({ index: l.index, startTime: l.startTime, endTime: l.endTime }));
    const races = (pubSettings.races[slug] || {}).hide ? [] : [{ slug,
      config: { name: cfg.name, location: cfg.location, startTime: cfg.startTime, activity: cfg.activity,
        courseType: cfg.courseType, course: cfg.course, cutoffs: cfg.cutoffs, units: cfg.units, fuelMetrics: [],
        runners: [{ id: runner.id, name: runner.name }] },
      runner: { id: runner.id, legs }, entered: null, fuel: false }];
    return send(200, JSON.stringify({ username: myHandle.username,
      name: myProfile.displayName || myHandle.username, indexable: pubSettings.indexable, races, manual: [] }), 'application/json');
  }
  if (url.pathname === '/api/username' && req.method === 'GET') {
    if (!req.headers.authorization) return send(401, '{"error":"Unauthorized"}', 'application/json');
    return send(200, JSON.stringify(myHandle), 'application/json');
  }
  if (url.pathname === '/api/username/check') {
    if (!req.headers.authorization) return send(401, '{"error":"Unauthorized"}', 'application/json');
    const n = (url.searchParams.get('name') || '').replace(/^@/, '');
    const reason = n.length < 3 ? 'A username is 3 to 20 characters.'
      : (n.toLowerCase() === 'taken' || DIRECTORY.some(d => d.username === n.toLowerCase())) ? 'That username is taken.' : null;
    return send(200, JSON.stringify(reason ? { ok: false, reason } : { ok: true }), 'application/json');
  }
  if (url.pathname === '/api/users/search') {
    if (!req.headers.authorization) return send(401, '{"error":"Unauthorized"}', 'application/json');
    const q = (url.searchParams.get('q') || '').replace(/^@/, '').toLowerCase();
    const results = q.length < 2 ? [] : DIRECTORY.filter(d => d.username.startsWith(q))
      .map(({ username, displayName }) => ({ username, displayName }));
    return send(200, JSON.stringify({ results }), 'application/json');
  }
  if (url.pathname === '/api/username' || url.pathname === '/api/username/findable' || url.pathname === '/api/access/add') {
    let body = '';
    req.on('data', c => { body += c; });
    return req.on('end', () => {
      if (!req.headers.authorization) return send(401, '{"error":"Unauthorized"}', 'application/json');
      const j = JSON.parse(body || '{}');
      if (url.pathname.endsWith('/findable')) { myHandle.findable = !!j.findable; return send(200, JSON.stringify(myHandle), 'application/json'); }
      if (url.pathname === '/api/access/add') {
        let person = null;
        if (j.username) {
          const d = DIRECTORY.find(x => x.username === String(j.username).replace(/^@/, '').toLowerCase());
          if (!d) return send(404, JSON.stringify({ error: `Nobody can be found as @${j.username}. Check the spelling, or add them by email.`, code: 'no_username' }), 'application/json');
          person = { email: d.email, role: j.role, displayName: d.displayName, username: d.username };
        } else person = { email: j.email, role: j.role, displayName: '', username: null };
        addedPeople.push(person);
        return send(200, JSON.stringify({ people: addedPeople }), 'application/json');
      }
      const n = String(j.username || '').replace(/^@/, '');
      if (n.toLowerCase() === 'taken') return send(409, JSON.stringify({ error: 'That username is taken.', code: 'taken' }), 'application/json');
      const changing = !!myHandle.username;
      myHandle.username = n || null;
      myHandle.nextChangeAt = changing ? new Date(Date.now() + 30 * 864e5).toISOString() : null;
      send(200, JSON.stringify(myHandle), 'application/json');
    });
  }
  // Sign in with Facebook, the same way: an access token is just a word here.
  if (url.pathname === '/api/login/facebook') {
    let body = '';
    req.on('data', c => { body += c; });
    return req.on('end', () => {
      if (!facebookOn) return send(404, '{"error":"Facebook sign-in is not set up"}', 'application/json');
      const { accessToken } = JSON.parse(body || '{}');
      if (accessToken === 'good') {
        return send(200, JSON.stringify({ token: 'stub', email: ME, username: ME, role: 'owner',
          expiresAt: Date.now() + 7 * 24 * 3600e3, via: 'facebook' }), 'application/json');
      }
      if (accessToken === 'noemail') {
        return send(403, JSON.stringify({ error: 'Facebook did not share an email address, so SendOff cannot tell which account is yours. Sign in with your password instead.', code: 'no_email' }), 'application/json');
      }
      if (accessToken === 'nobody') {
        return send(403, JSON.stringify({ error: 'There is no SendOff account for stranger@example.com yet. SendOff is invite only while it is in beta: request one, or accept your invite first.', code: 'no_account' }), 'application/json');
      }
      send(401, '{"error":"Facebook sign-in could not be checked"}', 'application/json');
    });
  }
  if (url.pathname === '/api/login/google') {
    let body = '';
    req.on('data', c => { body += c; });
    return req.on('end', () => {
      if (!googleOn) return send(404, '{"error":"Google sign-in is not set up"}', 'application/json');
      const { credential } = JSON.parse(body || '{}');
      if (credential === 'good') {
        return send(200, JSON.stringify({ token: 'stub', email: ME, username: ME, role: 'owner',
          expiresAt: Date.now() + 7 * 24 * 3600e3, via: 'google' }), 'application/json');
      }
      if (credential === 'nobody') {
        return send(403, JSON.stringify({ error: 'There is no SendOff account for stranger@example.com yet. SendOff is invite only while it is in beta: request one, or accept your invite first.', code: 'no_account' }), 'application/json');
      }
      send(401, '{"error":"Google sign-in could not be checked"}', 'application/json');
    });
  }
  if (url.pathname === '/api/my-results' && req.method === 'GET') {
    if (!req.headers.authorization) return send(401, '{"error":"Unauthorized"}', 'application/json');
    const slugs = new Set();
    for (const base of [path.join(ROOT, 'races'), FIXTURES]) {
      try { for (const d of fs.readdirSync(base, { withFileTypes: true })) if (d.isDirectory()) slugs.add(d.name); } catch (e) {}
    }
    for (const k of WRITTEN.keys()) { const m = /^races\/([^/]+)\/config\.json$/.exec(k); if (m) slugs.add(m[1]); }
    const races = [], candidates = [], hidden = [];
    for (const slug of slugs) {
      let cfg; try { cfg = JSON.parse(raceFile(slug, 'config.json') || 'null'); } catch (e) { cfg = null; }
      if (!cfg) continue;
      const mine = (cfg.runners || []).find(r => r && String(r.email || '').toLowerCase() === ME);
      if (mine) {
        let data = null; try { data = JSON.parse(raceFile(slug, 'data.json') || 'null'); } catch (e) {}
        const legs = (((data && data.runners) || []).find(r => r.id === mine.id) || {}).legs || [];
        const { runners, crewNotes, createdBy, people, ...rest } = cfg;
        races.push({ slug, visibility: cfg.visibility === 'private' ? 'private' : 'public',
          config: { ...rest, runners: [{ id: mine.id, name: mine.name, email: ME }] }, runner: { id: mine.id, legs } });
      } else if (String(cfg.createdBy || '').toLowerCase() === ME) {
        const unlinked = (cfg.runners || []).filter(r => r && r.id && !r.email);
        if (unlinked.length) (RESULTS.notMine.includes(slug) ? hidden : candidates).push({ slug, name: cfg.name,
          startTime: cfg.startTime, runners: unlinked.map(r => ({ id: r.id, name: r.name })) });
      }
    }
    return send(200, JSON.stringify({ email: ME, races, candidates, hidden, results: RESULTS }), 'application/json');
  }
  if (url.pathname === '/api/my-results/not-mine') {
    let body = '';
    req.on('data', c => { body += c; });
    return req.on('end', () => {
      if (!req.headers.authorization) return send(401, '{"error":"Unauthorized"}', 'application/json');
      const j = JSON.parse(body || '{}');
      const set = new Set(RESULTS.notMine);
      if (j.undo) set.delete(j.slug); else set.add(j.slug);
      RESULTS.notMine = [...set];
      send(200, JSON.stringify({ results: RESULTS }), 'application/json');
    });
  }
  if (url.pathname === '/api/my-results/save' || url.pathname === '/api/my-results/delete') {
    let body = '';
    req.on('data', c => { body += c; });
    return req.on('end', () => {
      if (!req.headers.authorization) return send(401, '{"error":"Unauthorized"}', 'application/json');
      const j = JSON.parse(body || '{}');
      if (url.pathname.endsWith('/delete')) {
        if (j.slug) delete RESULTS.bySlug[j.slug];
        if (j.id) RESULTS.manual = RESULTS.manual.filter(m => m.id !== j.id);
        return send(200, JSON.stringify({ results: RESULTS }), 'application/json');
      }
      // The worker's validation is tested against the worker. Here, only the
      // one refusal the page has to show: a race from before SendOff needs a name.
      const r = { ...(j.result || {}), updatedAt: new Date().toISOString() };
      if (r.dnf) delete r.officialSec;
      if (j.slug) RESULTS.bySlug[j.slug] = r;
      else {
        if (!r.name) return send(400, JSON.stringify({ error: 'name: required', field: 'name' }), 'application/json');
        r.id = j.id || 'm-' + (RESULTS.manual.length + 1) + '-00000000';
        const i = RESULTS.manual.findIndex(m => m.id === r.id);
        if (i >= 0) RESULTS.manual[i] = r; else RESULTS.manual.push(r);
      }
      send(200, JSON.stringify({ result: r, results: RESULTS }), 'application/json');
    });
  }
  if (url.pathname === '/api/my-races') {
    const cfg = JSON.parse(raceFile(SLUG, 'config.json') || '{}');
    return send(200, JSON.stringify({ races: [{ slug: SLUG, name: cfg.name,
      startTime: cfg.startTime, location: cfg.location, visibility: 'private',
      activity: 'trail-run', mine: true, myRole: 'crew' }] }), 'application/json');
  }
  // Drained before answering, the way the real endpoint does; a reply sent
  // before the body arrives can leave the socket half read.
  if (url.pathname === '/api/feedback') {
    req.on('data', () => {});
    return req.on('end', () => send(200, '{"ok":true}', 'application/json'));
  }
  // Reports (2026-12-06): what the page sends, kept for the test to read, and
  // a list for the admin page with what it resolves.
  if (url.pathname === '/api/report') {
    let body = '';
    req.on('data', c => { body += c; });
    return req.on('end', () => { try { lastReport = JSON.parse(body); } catch (e) {} send(200, '{"ok":true}', 'application/json'); });
  }
  if (url.pathname === '/api/report-last') return send(200, JSON.stringify(lastReport), 'application/json');
  if (url.pathname === '/api/reports') {
    return send(200, JSON.stringify({ items: REPORTS }), 'application/json');
  }
  if (url.pathname === '/api/reports/resolve') {
    let body = '';
    req.on('data', c => { body += c; });
    return req.on('end', () => {
      try { const b = JSON.parse(body); lastResolve = b; REPORTS = REPORTS.filter(r => r.key !== b.key); } catch (e) {}
      send(200, '{"ok":true}', 'application/json');
    });
  }
  if (url.pathname === '/api/resolve-last') return send(200, JSON.stringify(lastResolve), 'application/json');
  if (url.pathname === '/api/feedback-count') {
    const since = url.searchParams.get('since') || '';
    const stamps = ['2026-09-26T17:41:00Z', '2026-09-27T09:00:00Z'];
    return send(200, JSON.stringify({ total: stamps.length,
      new: stamps.filter(x => !since || x > since).length,
      newest: stamps[stamps.length - 1] }), 'application/json');
  }
  if (url.pathname === '/api/feedback-list') {
    // Newest first, the way the real endpoint sorts.
    return send(200, JSON.stringify({ items: [
      { key: 'fb:2', message: 'No address on this one.', email: null, account: null,
        page: '/index.html', version: 'v68', offline: false, queued: 0,
        writtenAt: '2026-09-27T09:00:00Z', sentAt: '2026-09-27T09:00:00Z' },
      { key: 'fb:1', message: 'The elevation on leg 4 reads 2,800 ft\nbut the GPX says 1,900.',
        email: 'watcher@example.com', account: null, page: '/race.html?id=r1', race: 'r1',
        version: 'v68', offline: true, queued: 2, agent: 'Mobile Safari',
        writtenAt: '2026-09-26T14:03:00Z', sentAt: '2026-09-26T17:41:00Z' }
    ] }), 'application/json');
  }
  // Photos. Enough of R2 and the media table to exercise the client: an
  // in-memory list per race, and the bytes handed back on a data: URL so a
  // browser really renders what was uploaded. The point under test on this
  // side is what leaves the phone, which is the resize and the stripping.
  if (url.pathname === '/api/media' && req.method === 'POST') {
    if (!req.headers.authorization) return send(401, '{"error":"Unauthorized"}', 'application/json');
    const chunks = [];
    req.on('data', c => chunks.push(c));
    req.on('end', () => {
      const body = Buffer.concat(chunks);
      const slug = url.searchParams.get('id');
      const row = {
        id: 'm' + (MEDIA.length + 1),
        legIndex: parseInt(url.searchParams.get('leg'), 10),
        runnerId: url.searchParams.get('runner') || null,
        caption: url.searchParams.get('caption') || '',
        width: parseInt(url.searchParams.get('w'), 10) || null,
        height: parseInt(url.searchParams.get('h'), 10) || null,
        bytes: body.length,
        contentType: req.headers['content-type'] || '',
        slug,
        createdAt: new Date().toISOString(),
        url: 'data:' + (req.headers['content-type'] || 'image/jpeg') + ';base64,' + body.toString('base64')
      };
      MEDIA.push(row);
      send(200, JSON.stringify({ media: row }), 'application/json');
    });
    return;
  }
  if (url.pathname === '/api/media' && req.method === 'GET') {
    const slug = url.searchParams.get('id');
    return send(200, JSON.stringify({
      media: MEDIA.filter(m => m.slug === slug).map(m => ({ ...m, ...reactionsOf(m.id, req.headers.authorization) })), configured: true
    }), 'application/json');
  }
  // A reaction, which takes an account, as the worker's does.
  if (url.pathname === '/api/media/react') {
    let body = '';
    req.on('data', c => { body += c; });
    return req.on('end', () => {
      const who = req.headers.authorization;
      if (!who) return send(401, '{"error":"Sign in to react to a photo."}', 'application/json');
      let j = {}; try { j = JSON.parse(body || '{}'); } catch (e) {}
      if (!MEDIA.some(m => m.id === j.id)) return send(404, '{"error":"That photo is gone"}', 'application/json');
      const byEmoji = REACTED.get(j.id) || REACTED.set(j.id, new Map()).get(j.id);
      const set = byEmoji.get(j.emoji) || byEmoji.set(j.emoji, new Set()).get(j.emoji);
      if (j.on === false) set.delete(who); else set.add(who);
      send(200, JSON.stringify({ id: j.id, ...reactionsOf(j.id, who) }), 'application/json');
    });
  }
  if (url.pathname === '/api/media/delete') {
    const chunks = [];
    req.on('data', c => chunks.push(c));
    req.on('end', () => {
      let id = null;
      try { id = JSON.parse(Buffer.concat(chunks).toString('utf8')).id; } catch (e) {}
      const at = MEDIA.findIndex(m => m.id === id);
      if (at >= 0) MEDIA.splice(at, 1);
      send(200, '{"ok":true}', 'application/json');
    });
    return;
  }

  // An account invite, with the rendered message beside the link. The message
  // is deliberately not a copy of the worker's template: reproducing that here
  // would be the second copy of a mail the design exists to have only one of,
  // and what the browser test is asking is whether the page carries whatever
  // it was handed. /api/account-invite-nomail is how it asks what an older
  // worker, which returns the link alone, looks like.
  if (url.pathname === '/api/account-invite-nomail') { noMail = true; return send(200, '{"ok":true}'); }
  // The invite asked for last, so a test can see what the admin page sent;
  // and an opt-in requests queue with one row in it, for the same reason.
  if (url.pathname === '/api/account/name') {
    let body = ''; req.on('data', c => { body += c; });
    return req.on('end', () => { try { LAST_NAME = JSON.parse(body); } catch (e) {}
      send(200, JSON.stringify({ ok: true, ...(LAST_NAME || {}) }), 'application/json'); });
  }
  if (url.pathname === '/api/last-name') return send(200, JSON.stringify(LAST_NAME || {}), 'application/json');
  if (url.pathname === '/api/last-invite') return send(200, JSON.stringify(LAST_INVITE || {}), 'application/json');
  if (url.pathname === '/api/requests-on') { requestsOn = true; return send(200, '{"ok":true}'); }
  if (url.pathname === '/api/access-requests' && requestsOn) {
    return send(200, JSON.stringify({ requests: [{ key: 'areq:stub-1', kind: 'invite', email: 'asker@example.com',
      name: 'Avery Asker', race: 'Big Hill 100', note: '', requestedAt: '2026-10-10T12:00:00.000Z' }] }), 'application/json');
  }
  if (url.pathname === '/api/account-invite' || url.pathname === '/api/reset-link') {
    const isReset = url.pathname === '/api/reset-link';
    let body = '';
    req.on('data', c => { body += c; });
    return req.on('end', () => {
      if (!req.headers.authorization) return send(401, '{"error":"Unauthorized"}', 'application/json');
      let j = {}; try { j = JSON.parse(body); } catch (e) {}
      const link = isReset ? 'http://localhost:8787/reset?reset=stub-reset'
                           : 'http://localhost:8787/signup?account=stub-account';
      if (!isReset) LAST_INVITE = j;
      const out = { token: isReset ? 'stub-reset' : 'stub-account', url: link, email: j.email,
                    expiresAt: Date.now() + 14 * 24 * 3600e3, emailed: false, emailError: null };
      if (!noMail) {
        out.mail = {
          subject: isReset ? 'Reset your SendOff password' : 'Your SendOff invite',
          html: '<html><body><h1>' + (isReset ? 'Set a new password' : 'You are in.') + '</h1>' +
                '<img src="/brand/wordmark-email.png" alt="SendOff">' +
                '<a href="' + link + '">' +
                (isReset ? 'Choose a new password' : 'Set up your account') + '</a></body></html>',
          text: (isReset ? 'Set a new password. ' : 'You are in. ') + link
        };
      }
      send(200, JSON.stringify(out), 'application/json');
    });
  }

  // Races whose names are held for review, with the shape the real endpoint
  // returns, and letting one through, which takes it off the list.
  if (url.pathname === '/api/held') {
    if (!req.headers.authorization) return send(401, '{"error":"Unauthorized"}', 'application/json');
    return send(200, JSON.stringify({ held: heldRaces }), 'application/json');
  }
  if (url.pathname === '/api/held/approve') {
    let body = '';
    req.on('data', c => { body += c; });
    return req.on('end', () => {
      if (!req.headers.authorization) return send(401, '{"error":"Unauthorized"}', 'application/json');
      let j = {}; try { j = JSON.parse(body || '{}'); } catch (e) {}
      if (!heldRaces.some(h => h.slug === j.slug)) return send(404, '{"error":"That race is not held"}', 'application/json');
      heldRaces = heldRaces.filter(h => h.slug !== j.slug);
      approvedHeld.push(j.slug);
      send(200, JSON.stringify({ ok: true, slug: j.slug, listed: true }), 'application/json');
    });
  }
  if (url.pathname === '/held-approved') return send(200, JSON.stringify(approvedHeld), 'application/json');

  // Enough accounts to have something to search and filter, with the shape the
  // real endpoint returns: a name off the profile, blank for anybody who has
  // not filled one in, a username for those who picked one, and the role and
  // plan the filters work on.
  if (url.pathname === '/api/accounts') {
    if (!req.headers.authorization) return send(401, '{"error":"Unauthorized"}', 'application/json');
    const mk = (email, name, role, plan, earlyAccess, username) => ({
      email, name, profileName: name, adminName: '', role, plan, earlyAccess, source: 'kv', inEnv: false, removable: true,
      username: username || null
    });
    return send(200, JSON.stringify({
      accounts: [
        mk('admin@example.com', 'Ada Lovelace', 'admin', 'pro', true, 'ada'),
        mk('crew@example.com', 'Casey Kim', 'crew', 'pro', true),
        mk('jason@example.com', 'Jason Dupree', 'crew', 'free', true, 'jd_runs'),
        mk('nameless@example.com', '', 'crew', 'free', false, 'quiet.one')
      ],
      pendingInvites: [{ token: 'stub-pending', email: 'waiting@example.com', name: 'Wren Waiting',
                         createdBy: 'admin@example.com', createdAt: '2026-10-01T15:00:00.000Z',
                         expiresAt: Date.now() + 14 * 24 * 3600e3 }]
    }), 'application/json');
  }

  // The roster, which is also how a page learns who made the race: the config
  // in a public repository no longer names anybody. Manage access and the two
  // creator-only sections beside it all hang off this answer.
  // An AI invited as crew: the links a race has, making one, removing one.
  // Held in memory like everything else here; the worker's own rules are in
  // worker/test/ai-crew.mjs.
  if (url.pathname === '/api/ai-crew' || url.pathname === '/api/ai-crew/revoke') {
    if (!req.headers.authorization) return send(401, '{"error":"Unauthorized"}', 'application/json');
    if (req.method === 'GET') {
      const slug = url.searchParams.get('slug') || '';
      return send(200, JSON.stringify({ canManage: true, aiCrew: aiCrewLinks.filter(a => a.slug === slug) }), 'application/json');
    }
    let body = '';
    req.on('data', c => { body += c; });
    return req.on('end', () => {
      let j = {}; try { j = JSON.parse(body || '{}'); } catch (e) {}
      if (url.pathname === '/api/ai-crew/revoke') {
        aiCrewLinks = aiCrewLinks.filter(a => a.token !== j.token);
        return send(200, '{"ok":true}', 'application/json');
      }
      let cfg = {}; try { cfg = JSON.parse(raceFile(j.slug, 'config.json') || '{}'); } catch (e) {}
      // "*" crews every racer, as the worker allows.
      const r = j.runnerId === '*' ? { id: '*', name: 'every racer' } : (cfg.runners || []).find(x => x.id === j.runnerId);
      if (!r) return send(400, '{"error":"No such racer on this race"}', 'application/json');
      const token = 'stubaicrew' + String(aiCrewLinks.length + 1).padStart(22, '0');
      const link = { slug: j.slug, token, url: `https://worker.example/mcp/${token}`, label: j.label || 'AI crew',
        runnerId: r.id, runnerName: r.name || r.id, createdAt: new Date().toISOString(), expiresAt: Date.now() + 30 * 864e5 };
      aiCrewLinks.push(link);
      send(200, JSON.stringify(link), 'application/json');
    });
  }
  if (url.pathname === '/api/access') {
    if (!req.headers.authorization) return send(401, '{"error":"Unauthorized"}', 'application/json');
    const slug = url.searchParams.get('slug') || '';
    if (!slug) return send(400, '{"error":"Missing slug"}', 'application/json');
    // The real worker refuses the roster to anybody who cannot write the race,
    // site admin or not: it is a list of addresses.
    if (notOnRace) return send(403, '{"error":"Not allowed"}', 'application/json');
    return send(200, JSON.stringify({
      slug,
      createdBy: notCreator ? 'someone.else@example.com' : ME,
      createdByName: notCreator ? 'Someone Else' : 'Casey Kim',
      teamCanInvite: false,
      canManageAccess: true,
      people: [{ email: ME, role: 'owner', displayName: 'Casey Kim' }, ...addedPeople],
      editors: [], viewers: [], shareLinks: [], pendingInvites: []
    }), 'application/json');
  }
  // What the page asks for when somebody who is not the creator opens it, so
  // a test can check that the creator-only sections are not there.
  if (url.pathname === '/api/not-creator') { notCreator = true; return send(200, '{"ok":true}'); }
  if (url.pathname === '/api/not-on-race') { notCreator = true; notOnRace = true; return send(200, '{"ok":true}'); }

  // What the plan allows. The default is the generous answer, which is what
  // every account actually gets today: DEFAULT_PLAN is pro, and early access
  // grandfathers the two things Free does not have.
  if (url.pathname === '/api/entitlements') {
    if (!req.headers.authorization) return send(401, '{"error":"Unauthorized"}', 'application/json');
    return send(200, JSON.stringify(freePlan
      ? { plan: 'free', label: 'Free', maxRunnersPerRace: 1, maxCrewPerRace: 2,
          privateRaces: false, shareLinks: false, offlineLogging: true }
      : { plan: 'pro', label: 'Pro', maxRunnersPerRace: null, maxCrewPerRace: null,
          privateRaces: true, shareLinks: true, offlineLogging: true }), 'application/json');
  }
  if (url.pathname === '/api/free-plan') { freePlan = true; return send(200, '{"ok":true}'); }

  // Which races an account is on, which is the whole of what the admin page
  // shows about a race: no splits, no roster, no course. The hub lever beside
  // each row reads its visibility from here.
  if (url.pathname === '/api/account-races') {
    if (!req.headers.authorization) return send(401, '{"error":"Unauthorized"}', 'application/json');
    const email = (url.searchParams.get('email') || '').toLowerCase();
    const cfg = JSON.parse(raceFile(SLUG, 'config.json') || '{}');
    const owner = String(cfg.createdBy || '').toLowerCase();
    const races = email === owner
      ? [{ slug: SLUG, name: cfg.name, visibility: cfg.visibility || 'public',
           role: 'owner', isCreator: true }]
      : [];
    return send(200, JSON.stringify({ email, races }), 'application/json');
  }

  // Moving a race on or off the hub. Held in memory like a commit, so the
  // config read that follows a save sees what the save did.
  if (url.pathname === '/api/race/visibility') {
    let body = '';
    req.on('data', c => { body += c; });
    return req.on('end', () => {
      if (!req.headers.authorization) return send(401, '{"error":"Unauthorized"}', 'application/json');
      let j; try { j = JSON.parse(body); } catch (e) { return send(400, '{"error":"Invalid JSON"}', 'application/json'); }
      const want = j && j.visibility;
      if (want !== 'public' && want !== 'private') {
        return send(400, '{"error":"visibility must be \\"public\\" or \\"private\\""}', 'application/json');
      }
      if (visibilityFails) return send(403, '{"error":"Only the race creator can change who can see it"}', 'application/json');
      const path = `races/${j.slug}/config.json`;
      const text = fileAt(path);
      if (text) {
        const cfg = JSON.parse(text);
        const changed = cfg.visibility !== want;
        cfg.visibility = want;
        WRITTEN.set(path, JSON.stringify(cfg, null, 2) + '\n');
        return send(200, JSON.stringify({ slug: j.slug, visibility: want, changed,
          manifestErr: null, courseErr: null, shareErr: null }), 'application/json');
      }
      send(404, '{"error":"Race not found"}', 'application/json');
    });
  }
  // Deleting a race: answered as the worker answers a clean delete, without
  // touching the fixture, which later tests still read.
  if (url.pathname === '/api/race/delete') {
    let body = '';
    req.on('data', c => { body += c; });
    return req.on('end', () => {
      if (!req.headers.authorization) return send(401, '{"error":"Unauthorized"}', 'application/json');
      let j; try { j = JSON.parse(body); } catch (e) { return send(400, '{"error":"Invalid JSON"}', 'application/json'); }
      // A reason means an admin deleting somebody else's race, and the worker
      // emails the creator; "mail-fails" in it stands for that mail failing.
      const mail = !j.reason ? {} : /mail-fails/i.test(j.reason)
        ? { mailed: false, mailErr: 'destination address not verified' } : { mailed: true };
      send(200, JSON.stringify({ ok: true, slug: j.slug, deleted: [], ...mail }), 'application/json');
    });
  }
  // Makes visibility saves fail, for the half-done path, until they are turned
  // back on. A run that needs a race actually moved after using this has to say
  // so: the flag used to be set once and stay set, which silently turned a
  // later save into a 403 nothing was looking at.
  if (url.pathname === '/api/visibility-fails') { visibilityFails = true; return send(200, '{"ok":true}'); }
  if (url.pathname === '/api/visibility-works') { visibilityFails = false; return send(200, '{"ok":true}'); }

  if (url.pathname.startsWith('/api/')) return send(200, '{}', 'application/json');

  // --- the site ---
  // Cloudflare Pages redirects a .html address to its extensionless form, and
  // serves the extensionless one. Modelled here because not modelling it hid a
  // real bug: every URL in the service worker's precache list ends in .html,
  // nothing in production lands on one, and a navigation that missed the cache
  // fell through to the app shell. The harness served both forms happily, so
  // every test passed while the live site sent people to the marketing page.
  //
  // A harness that is easier to satisfy than the host is not a test.
  if (/\.html$/.test(url.pathname)) {
    res.writeHead(308, { Location: url.pathname.replace(/\.html$/, '') + (url.search || '') });
    return res.end();
  }
  let full = path.join(ROOT, decodeURIComponent(url.pathname));
  // What _redirects does on the host: a public profile's address is the
  // profile page, with the address left as it was.
  if (/^\/(@|u\/)[^/]+\/?$/.test(decodeURIComponent(url.pathname))) full = path.join(ROOT, 'profile.html');
  // A fixture race is served at the same address a real one would be, so the
  // published-file path the app falls back to works for it as well.
  const fx = /^\/races\/([^/]+)\/(.+)$/.exec(decodeURIComponent(url.pathname));
  if (fx && !fs.existsSync(full)) {
    const alt = path.join(FIXTURES, fx[1], fx[2]);
    if (fs.existsSync(alt)) full = alt;
  }
  // A private race has no published copy. The host answers its files with the
  // 404 page, and the fallback chain in readRaceFile depends on that: a
  // harness that serves them anyway hands every page a copy of a race the
  // worker has just refused, and hides what a person actually sees.
  if (fx && /^(config|data)\.json$|^course\.gpx$/.test(fx[2])) {
    let vis = null;
    try { vis = JSON.parse(raceFile(fx[1], 'config.json') || 'null').visibility; } catch (e) {}
    if (vis && vis !== 'public') full = path.join(ROOT, '__no_such_file__');
  }
  if (!fs.existsSync(full) && fs.existsSync(full + '.html')) full += '.html';
  if (full.startsWith(ROOT) && fs.existsSync(full) && fs.statSync(full).isDirectory()) {
    // A file beside a directory of the same name wins. This repo has both
    // admin.html and admin/ (which holds the password hasher), and the harness
    // answered /admin with its 404 page while the live host serves admin.html,
    // so nothing on the admin page could be opened in a browser test at all.
    // Checked against sendoff.run rather than assumed: /admin.html 308s to
    // /admin there, and /admin returns the admin page.
    if (fs.existsSync(full + '.html')) full += '.html';
    else full = path.join(full, 'index.html');
  }
  if (!full.startsWith(ROOT) || !fs.existsSync(full) || fs.statSync(full).isDirectory()) {
    // What the host does, rather than a bare string. Cloudflare Pages answers
    // any path it does not have with the project's 404.html, and that page is
    // not only a message: it forwards /races/<slug>/ into the app for races
    // whose own page has not been built yet. A harness that answers 'not
    // found' cannot see whether that works.
    const page = path.join(ROOT, '404.html');
    if (fs.existsSync(page)) return send(404, fs.readFileSync(page), 'text/html; charset=utf-8');
    return send(404, 'not found');
  }
  send(200, fs.readFileSync(full), TYPES[path.extname(full)] || 'application/octet-stream');
});
export default server;
server.listen(PORT, () => console.log('ready on ' + PORT));
