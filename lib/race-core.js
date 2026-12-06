// Shared helpers for the race-dashboard hub.
// Exposes window.Race: see the expose block at the bottom of this file.

(function () {
  'use strict';

  // ---------- formatters ----------
  const fmt = {
    duration(seconds) {
      if (seconds == null || isNaN(seconds) || seconds < 0) return '–';
      const h = Math.floor(seconds / 3600);
      const m = Math.floor((seconds % 3600) / 60);
      const s = Math.floor(seconds % 60);
      const pad = n => String(n).padStart(2, '0');
      return `${pad(h)}:${pad(m)}:${pad(s)}`;
    },
    durationShort(seconds) {
      // Drops leading 00: for sub-hour values.
      return fmt.duration(seconds).replace(/^00:/, '');
    },
    pace(secondsPerMile) {
      if (secondsPerMile == null || isNaN(secondsPerMile)) return '–';
      const m = Math.floor(secondsPerMile / 60);
      const s = Math.floor(secondsPerMile % 60);
      return `${m}:${String(s).padStart(2, '0')}`;
    },
    // A clock time, in the race's time zone when the race has one (pass its
    // config), else in the viewer's own, which is what every race made
    // before zones existed has always shown.
    clockTime(iso, cfg) {
      if (!iso) return '–';
      return tz.format(iso, cfg, { hour: 'numeric', minute: '2-digit' });
    },
    clockTimeSec(iso, cfg) {
      if (!iso) return '–';
      return tz.format(iso, cfg, { hour: 'numeric', minute: '2-digit', second: '2-digit' });
    },
    dateRange(startIso, endIso, cfg) {
      if (!startIso) return '–';
      const opts = { month: 'short', day: 'numeric' };
      const s = tz.format(startIso, cfg, opts);
      if (!endIso) return s;
      const e = tz.format(endIso, cfg, opts);
      return s === e ? s : `${s} – ${e}`;
    },
    hoursToHm(hours) {
      if (hours == null || isNaN(hours)) return '–';
      // Whole minutes first, so 13.9999 hours is 14h and never "13h 60m".
      const total = Math.round(hours * 60);
      const h = Math.floor(total / 60), m = total % 60;
      return m === 0 ? `${h}h` : `${h}h ${m}m`;
    }
  };

  // ---------- the race's time zone ----------
  // A race happens somewhere, and its times belong to that place: the start,
  // the cutoffs a race director publishes as "Sun 1:00 PM", a split typed in
  // by hand. cfg.timezone holds an IANA name (America/Chicago). Every time
  // typed in is read in it, and every time shown is shown in it, so a crew
  // member whose phone is still on home time and family watching from three
  // zones away all see the race's own clock.
  //
  // A race made before zones existed has none, and shows times in each
  // viewer's own zone, as it always did: tz.of returns null and everything
  // below falls back to the device.
  const tz = {
    of(cfg) {
      const z = cfg && cfg.timezone;
      return z && tz.valid(z) ? z : null;
    },
    device() {
      try { return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'; } catch (e) { return 'UTC'; }
    },
    valid(z) {
      if (!z || typeof z !== 'string') return false;
      try { new Intl.DateTimeFormat('en-US', { timeZone: z }); return true; } catch (e) { return false; }
    },
    // A zone name, or a config to take it from, or nothing for the device.
    _zone(cfgOrZone) {
      if (!cfgOrZone) return undefined;
      if (typeof cfgOrZone === 'string') return tz.valid(cfgOrZone) ? cfgOrZone : undefined;
      return tz.of(cfgOrZone) || undefined;
    },
    format(iso, cfgOrZone, opts) {
      const d = new Date(iso);
      if (isNaN(d)) return '–';
      try { return d.toLocaleString([], { ...opts, timeZone: tz._zone(cfgOrZone) }); }
      catch (e) { return d.toLocaleString([], opts); }
    },
    // The wall clock of a moment in a zone: { y, mo, d, h, mi, s, wd }.
    parts(ms, cfgOrZone) {
      const f = new Intl.DateTimeFormat('en-US', { timeZone: tz._zone(cfgOrZone), hourCycle: 'h23',
        year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric', weekday: 'short' });
      const o = {};
      for (const p of f.formatToParts(new Date(ms))) o[p.type] = p.value;
      return { y: +o.year, mo: +o.month, d: +o.day, h: +o.hour % 24, mi: +o.minute, s: +o.second, wd: o.weekday };
    },
    // Minutes the zone is ahead of UTC at that moment (Chicago in summer: -300).
    offsetMin(ms, cfgOrZone) {
      const p = tz.parts(ms, cfgOrZone);
      return Math.round((Date.UTC(p.y, p.mo - 1, p.d, p.h, p.mi, p.s) - Math.floor(ms / 1000) * 1000) / 60000);
    },
    // A wall clock in a zone to the moment it names. Twice round, so a time
    // either side of a daylight saving change lands on the right offset.
    wallToMs(y, mo, d, h, mi, cfgOrZone) {
      const guess = Date.UTC(y, mo - 1, d, h, mi);
      let ms = guess - tz.offsetMin(guess, cfgOrZone) * 60000;
      ms = guess - tz.offsetMin(ms, cfgOrZone) * 60000;
      return ms;
    },
    // The shape cfg.startTime has always had: local wall time with the
    // zone's offset at that moment, 2026-10-03T07:00:00-05:00.
    isoWithOffset(ms, cfgOrZone) {
      const p = tz.parts(ms, cfgOrZone), off = tz.offsetMin(ms, cfgOrZone);
      const pad = (n, w = 2) => String(Math.abs(n)).padStart(w, '0');
      return `${pad(p.y, 4)}-${pad(p.mo)}-${pad(p.d)}T${pad(p.h)}:${pad(p.mi)}:${pad(p.s)}` +
        `${off < 0 ? '-' : '+'}${pad(Math.floor(Math.abs(off) / 60))}:${pad(Math.abs(off) % 60)}`;
    },
    // "CDT", or the zone's name where the short form is only an offset.
    label(cfgOrZone, at) {
      const zone = tz._zone(cfgOrZone);
      try {
        const p = new Intl.DateTimeFormat('en-US', { timeZone: zone, timeZoneName: 'short' })
          .formatToParts(new Date(at || Date.now())).find(x => x.type === 'timeZoneName');
        return p ? p.value : (zone || '');
      } catch (e) { return zone || ''; }
    },
    // YYYY-MM-DD and HH:MM of a moment in the zone, for a date and a time input.
    toInputs(ms, cfgOrZone) {
      const p = tz.parts(ms, cfgOrZone), pad = (n) => String(n).padStart(2, '0');
      return { date: `${p.y}-${pad(p.mo)}-${pad(p.d)}`, time: `${pad(p.h)}:${pad(p.mi)}` };
    },
    fromInputs(date, time, cfgOrZone) {
      const dm = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(date || ''));
      const tm = /^(\d{1,2}):(\d{2})/.exec(String(time || ''));
      if (!dm || !tm) return null;
      return tz.wallToMs(+dm[1], +dm[2], +dm[3], +tm[1], +tm[2], cfgOrZone);
    },
    // The days a cutoff can fall on: the start's day and the ones after,
    // named the way a race director would, "Sat, Oct 3".
    days(startIso, cfgOrZone, n) {
      const start = Date.parse(startIso);
      if (isNaN(start)) return [];
      const p = tz.parts(start, cfgOrZone);
      const out = [];
      for (let i = 0; i < (n || 4); i++) {
        // Noon on that calendar day, which exists in every zone on every day.
        const ms = tz.wallToMs(p.y, p.mo, p.d + i, 12, 0, cfgOrZone);
        const v = tz.toInputs(ms, cfgOrZone).date;
        out.push({ value: v, label: tz.format(ms, cfgOrZone, { weekday: 'short', month: 'short', day: 'numeric' }) });
      }
      return out;
    },
    // A cutoff stored as hours from the start, as the day and time a race
    // publishes, and back.
    hoursToWall(startIso, hours, cfgOrZone) {
      const start = Date.parse(startIso);
      if (isNaN(start) || hours == null || hours === '' || isNaN(+hours)) return null;
      return tz.toInputs(tz.cutoffMs(start, hours), cfgOrZone);
    },
    wallToHours(startIso, date, time, cfgOrZone) {
      const start = Date.parse(startIso), ms = tz.fromInputs(date, time, cfgOrZone);
      if (isNaN(start) || ms == null) return null;
      return tz.minuteHours((ms - start) / 3600e3);
    },
    // Hours, to the nearest whole minute. A cutoff is published to the minute
    // and stored as hours from the start. It used to be stored to a hundredth
    // of an hour, which is 36 seconds: 6:20 PM went in as 13.33 hours, came
    // back as 6:19:48, and was shown as 6:19. Five of the nine cutoffs at Rio
    // del Lago read a minute early. Now it is the whole number of minutes,
    // divided by sixty and left at full precision.
    minuteHours(h) {
      const n = +h;
      if (h == null || h === '' || !isFinite(n)) return h;
      return Math.round(n * 60) / 60;
    },
    // The moment a cutoff falls: so many hours after the start, on the whole
    // minute. Everything that turns cutoff hours into a clock time goes
    // through here, because a third of an hour is not a number a computer
    // holds exactly, and a clock that is a millisecond short of 6:20 shows
    // 6:19. It also puts right a cutoff saved the old way, wherever it is
    // read from.
    cutoffMs(start, hours) {
      const s = typeof start === 'number' ? start : Date.parse(start);
      return s + Math.round(+hours * 60) * 60000;
    },
    // "Sun 1:00 PM", for a cutoff.
    dayClock(ms, cfgOrZone) {
      return tz.format(ms, cfgOrZone, { weekday: 'short', hour: 'numeric', minute: '2-digit' });
    },
    // Which day of the race a moment is on, 0 for the start's own day.
    dayIndex(startIso, ms, cfgOrZone) {
      const a = Date.parse(startIso);
      if (isNaN(a) || ms == null || isNaN(ms)) return 0;
      const d = (x) => Date.parse(tz.toInputs(x, cfgOrZone).date + 'T12:00:00Z');
      return Math.round((d(ms) - d(a)) / 864e5);
    },
    // A clock time typed in, put on the day of `baseMs` in the zone, and
    // moved `dayShift` days either way. 00:30 means 00:30 at the race.
    atClock(baseMs, h, mi, s, cfgOrZone, dayShift) {
      const p = tz.parts(baseMs, cfgOrZone);
      return tz.wallToMs(p.y, p.mo, p.d + (dayShift || 0), h, mi, cfgOrZone) + (s || 0) * 1000;
    },
    // A cutoff picker: the race's days and a time box, as a race director
    // publishes a cutoff. `attrs` goes on both controls, which carry
    // data-part="day" and data-part="time". With no start yet there are no
    // days to offer, so it says so instead.
    cutoffInputs(startIso, cfgOrZone, wall, attrs, label) {
      const days = tz.days(startIso, cfgOrZone, 6);
      if (!days.length) return `<span class="cut-wait">Set the start date first</span>`;
      const esc = (t) => String(t == null ? '' : t).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
      const day = wall && wall.date, time = (wall && wall.time) || '';
      // A day outside the list (a cutoff a week out) is kept rather than lost.
      const extra = day && !days.some(d => d.value === day) ? `<option value="${esc(day)}" selected>${esc(day)}</option>` : '';
      return `<span class="cut-pick">` +
        `<select ${attrs} data-part="day" aria-label="${esc(label || 'Cutoff')} day">` + extra +
        days.map(d => `<option value="${d.value}"${d.value === day ? ' selected' : ''}>${esc(d.label)}</option>`).join('') +
        `</select><input type="time" ${attrs} data-part="time" value="${esc(time)}" aria-label="${esc(label || 'Cutoff')} time" />` +
        `</span>`;
    },
    // Every zone the browser knows, with the ones most races are in first.
    COMMON: ['America/New_York', 'America/Chicago', 'America/Denver', 'America/Phoenix', 'America/Los_Angeles',
      'America/Anchorage', 'Pacific/Honolulu', 'America/Toronto', 'America/Vancouver', 'Europe/London',
      'Europe/Paris', 'Europe/Berlin', 'Australia/Sydney', 'Pacific/Auckland', 'UTC'],
    all() {
      try { if (Intl.supportedValuesOf) return Intl.supportedValuesOf('timeZone'); } catch (e) {}
      return tz.COMMON.slice();
    },
    // The <option>s for a picker: common zones, then every zone.
    optionsHtml(selected) {
      const esc = (t) => String(t).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
      const name = (z) => `${z.replace(/_/g, ' ')} (${tz.label(z)})`;
      const opt = (z) => `<option value="${esc(z)}"${z === selected ? ' selected' : ''}>${esc(name(z))}</option>`;
      const common = tz.COMMON.filter(tz.valid);
      const rest = tz.all().filter(z => !common.includes(z));
      // A zone the race already has, kept even if this browser does not list it.
      const extra = selected && !common.includes(selected) && !rest.includes(selected) ? opt(selected) : '';
      return extra + `<optgroup label="Common">${common.map(opt).join('')}</optgroup>` +
        `<optgroup label="All time zones">${rest.map(opt).join('')}</optgroup>`;
    }
  };

  // ---------- units (per-race display preference) ----------
  // Distances and elevations are always STORED canonically (miles, feet).
  // A race's optional `units` setting only changes how they're displayed and
  // entered. Missing/partial settings fall back to miles + feet.
  const KM_PER_MI = 1.609344;
  const M_PER_FT = 0.3048;
  const units = {
    of(cfg) {
      const u = (cfg && cfg.units) || {};
      return {
        distance: u.distance === 'km' ? 'km' : 'mi',
        elevation: u.elevation === 'm' ? 'm' : 'ft'
      };
    },
    distanceLabel(cfg) { return units.of(cfg).distance; },
    elevationLabel(cfg) { return units.of(cfg).elevation; },
    paceLabel(cfg) { return 'min / ' + units.of(cfg).distance; },
    // miles → display-unit number
    distanceVal(mi, cfg) {
      if (mi == null || isNaN(mi)) return null;
      return units.of(cfg).distance === 'km' ? mi * KM_PER_MI : +mi;
    },
    // feet → display-unit number
    elevationVal(ft, cfg) {
      if (ft == null || isNaN(ft)) return null;
      return units.of(cfg).elevation === 'm' ? ft * M_PER_FT : +ft;
    },
    // display-unit input → miles (for setup/edit forms)
    toMiles(val, cfg) {
      const n = parseFloat(val);
      if (isNaN(n)) return null;
      return units.of(cfg).distance === 'km' ? n / KM_PER_MI : n;
    },
    // display-unit input → feet (for setup/edit forms)
    toFeet(val, cfg) {
      const n = parseFloat(val);
      if (isNaN(n)) return null;
      return units.of(cfg).elevation === 'm' ? n / M_PER_FT : n;
    },
    // formatted "5.9 mi" / "9.5 km"
    distance(mi, cfg, decimals) {
      const v = units.distanceVal(mi, cfg);
      if (v == null) return '–';
      return v.toFixed(decimals == null ? 1 : decimals) + ' ' + units.of(cfg).distance;
    },
    // formatted "6,219 ft" / "1,895 m"
    elevation(ft, cfg) {
      const v = units.elevationVal(ft, cfg);
      if (v == null) return '–';
      return Math.round(v).toLocaleString() + ' ' + units.of(cfg).elevation;
    },
    // sec-per-mile → pace string in the race's distance unit
    pace(secPerMile, cfg) {
      if (secPerMile == null || isNaN(secPerMile)) return '–';
      const sec = units.of(cfg).distance === 'km' ? secPerMile / KM_PER_MI : secPerMile;
      return fmt.pace(sec);
    }
  };

  // ---------- slug ----------
  function slug(s) {
    return (s || '')
      .toString().toLowerCase().trim()
      .replace(/['']/g, '')
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 60) || 'race';
  }

  // ---------- query string ----------
  function qs(name) {
    const v = new URLSearchParams(location.search).get(name);
    if (v !== null) return v;
    // A race has two addresses that mean the same thing: race.html?id=<slug>,
    // which is the app, and /races/<slug>/, which is the page carrying that
    // race's own social card. The second is the one worth sharing, so it is
    // the one the address bar ends up showing, and a page served there has no
    // query to read the slug out of.
    if (name === 'id') {
      const m = location.pathname.match(/^\/races\/([^/]+)\/?$/);
      if (m) return decodeURIComponent(m[1]);
    }
    return null;
  }

  // The address to hand somebody for a race. Only a public race has a page of
  // its own: tools/make-og.py builds those from the public manifest, so an
  // unlisted race never gets one and keeps the app URL.
  function raceHref(slug, isPublic) {
    return isPublic
      ? `races/${encodeURIComponent(slug)}/`
      : `race?id=${encodeURIComponent(slug)}`;
  }

  // ---------- polling ----------
  // Every page that watches a race used to run setInterval(load, 10000) and
  // keep running it forever, whatever was happening. Three things wrong with
  // that, in order of how much they cost:
  //
  // 1. A hidden tab polls exactly as hard as one somebody is looking at. A
  //    phone in a vest pocket with the race page open asks twice every ten
  //    seconds all night. Spectator reads are the one axis that grows without
  //    bound (see ROADMAP), and most of them are nobody watching.
  // 2. A finished race is polled at the same rate as one in progress, forever,
  //    and it has nothing left to say.
  // 3. setInterval stacks. If a load takes longer than the interval, which is
  //    exactly what happens when the signal is bad, the next one starts before
  //    the last finished and it gets worse from there. Chaining a timeout off
  //    the end of each run cannot do that.
  //
  // The budget this buys back is what pays for a faster interval while
  // somebody is actually looking, which is the only time faster is worth
  // anything.
  function poll(fn, opts) {
    const o = opts || {};
    const interval = typeof o.interval === 'function' ? o.interval : () => o.interval || 10000;
    let timer = null, stopped = false, running = false;

    const clear = () => { if (timer) { clearTimeout(timer); timer = null; } };

    async function run() {
      clear();
      if (stopped || running) return;
      // Nobody is looking. Stop asking; visibilitychange will start it again.
      if (typeof document !== 'undefined' && document.hidden) return;
      running = true;
      try { await fn(); } catch (e) { /* a poll that throws must not end polling */ }
      running = false;
      schedule();
    }

    function schedule() {
      clear();
      if (stopped) return;
      if (typeof document !== 'undefined' && document.hidden) return;
      const ms = Math.max(1000, interval());
      timer = setTimeout(run, ms);
    }

    function onVisible() {
      if (stopped) return;
      // Coming back to a page is the moment its contents matter most, so this
      // refreshes at once rather than waiting out an interval.
      if (!document.hidden) run(); else clear();
    }

    if (typeof document !== 'undefined') document.addEventListener('visibilitychange', onVisible);
    schedule();

    return {
      now: run,
      stop() {
        stopped = true; clear();
        if (typeof document !== 'undefined') document.removeEventListener('visibilitychange', onVisible);
      }
    };
  }

  // ---------- live push (prototype) ----------
  // A socket that says "something changed", so a page can read at once instead
  // of waiting out a poll. Off unless hub.json says live: true, and the worker
  // refuses unless its Durable Object binding exists, so this is two switches
  // away from doing anything.
  //
  // It never replaces polling. A socket can be blocked by a captive portal, a
  // corporate proxy, or a phone that has decided to sleep it, and none of those
  // announce themselves. So the poll keeps running underneath at a slower
  // interval, and the socket's job is only to make the common case quick.
  // onChange is called with the message the worker sent, { type, slug, file,
  // at }, or null when there was nothing to parse. A caller that ignores the
  // argument behaves exactly as it did before there was one.
  function live(slug, onChange) {
    let ws = null, closed = false, tries = 0, timer = null, proxy = null;
    const state = { connected: false, close };

    // Waited for, not read. hub.json says whether there is a push at all and
    // where it lives, and it arrives over the network: this used to read
    // hub.data() on the spot and give up when it was still null, with no
    // retry. pit.html and racer.html call this from inside an async function,
    // after awaits, so theirs had landed. race.html calls it at the end of its
    // script, in the same tick it starts, so the race page has never once
    // opened a socket. It polled instead, which is why nothing looked broken:
    // splits arrived within a poll and a config edit took up to two minutes.
    //
    // Found 2026-09-22, chasing a drop bag change that would not appear.
    Promise.resolve(hub.data() || hub.load()).then((h) => {
      if (closed) return;
      // A session's proxy if there is one, otherwise the address hub.json
      // gives everybody. This used to require a session, which quietly made
      // the push a feature for signed-in crew only: the spectators, who are
      // the many and the whole reason a fan-out is worth having, went on
      // polling. /live takes no auth and serves public races only, so there
      // was never a reason for the client to insist on one.
      const sess = auth.cfg();
      proxy = (sess && sess.proxyUrl) || hub.proxyUrl();
      if (!h || !h.live || !proxy) return;
      open();
    }).catch(() => { /* no push; the poll underneath is still running */ });

    function url() {
      const base = String(proxy).replace(/^http/, 'ws').replace(/\/+$/, '');
      return `${base}/live?race=${encodeURIComponent(slug)}`;
    }

    function open() {
      if (closed) return;
      try { ws = new WebSocket(url()); } catch (e) { return retry(); }
      ws.onopen = () => { tries = 0; state.connected = true; };
      // The message is handed on, where it used to be thrown away. It names
      // which file changed, and the pages use that to decide whether to
      // re-read the config as well as the splits: a config read is cached for
      // a minute on purpose, and this is what says the cache is wrong now.
      // Anything unparseable, or a worker that predates the field, arrives as
      // null, which every caller treats as "something changed, ask again".
      ws.onmessage = (ev) => {
        let msg = null;
        try { msg = JSON.parse(ev && ev.data); } catch (e) { msg = null; }
        try { onChange(msg); } catch (e) {}
      };
      ws.onerror = () => { try { ws.close(); } catch (e) {} };
      ws.onclose = () => { state.connected = false; retry(); };
    }

    // Backoff, because a worker that is refusing (no binding, private race)
    // will refuse every time, and a page open all day must not spend the day
    // asking. Caps at a minute.
    function retry() {
      if (closed || timer) return;
      const wait = Math.min(60000, 1000 * Math.pow(2, Math.min(tries++, 6)));
      timer = setTimeout(() => { timer = null; open(); }, wait);
    }

    function close() {
      closed = true;
      if (timer) { clearTimeout(timer); timer = null; }
      try { if (ws) ws.close(); } catch (e) {}
    }

    // open() is called above, once hub.json has answered.
    return state;
  }

  // Which of the three things a race is, for deciding how often to ask about
  // it. Deliberately forgiving: anything it cannot work out is 'live', because
  // polling a finished race too often is cheap and polling a live one too
  // rarely is the failure that matters.
  function raceState(cfg, data) {
    if (!cfg) return 'live';
    const start = cfg.startTime ? Date.parse(cfg.startTime) : NaN;
    if (isFinite(start) && Date.now() < start - 5 * 60000) return 'upcoming';
    if (everyRunnerDone(cfg, data)) return 'finished';
    // A backyard ends when its runners do, not on a clock.
    if (course.isBackyard(cfg)) return 'live';
    const hours = (cfg.cutoffs && cfg.cutoffs.totalHours) || 36;
    if (isFinite(start) && Date.now() > start + hours * 3600000) return 'finished';
    return 'live';
  }

  // Every runner has logged every leg: the strict reading of "the race is over".
  //
  // Separate from raceState because raceState also calls a race finished once
  // the cutoff has passed, and the two disagree about exactly the race that
  // matters: one that blew its cutoff with somebody still walking it in. For
  // deciding how often to poll, the clock is the right answer and being wrong
  // costs nothing. For deciding whether anybody is still out on the course, it
  // is the wrong answer and being wrong swaps the map under them.
  function everyRunnerDone(cfg, data) {
    const runners = (cfg && cfg.runners) || [];
    if (!runners.length || !data) return false;
    if (course.isTimed(cfg)) {
      return runners.every(r => course.runnerDone(cfg, (data.runners || []).find(x => x.id === r.id) || { legs: [] }));
    }
    const total = course.legCount(cfg);
    if (!total) return false;
    return runners.every(r => {
      const d = (data.runners || []).find(x => x.id === r.id);
      return d && (course.dropped(cfg, d) || (d.legs || []).filter(l => l && l.endTime).length >= total);
    });
  }

  // How often to ask, by what the race is doing. Live is faster than the ten
  // seconds this replaces, which the hidden-tab saving pays for.
  const POLL_MS = { live: 5000, upcoming: 30000, finished: 120000 };

  // ---------- hub config (hub.json) ----------
  // hub.json at repo root carries optional auth.proxyUrl. When set,
  // writes go through the worker; otherwise pages use direct PAT mode.
  const HUB_KEY = 'so:hub';
  const hub = {
    _data: null,
    _promise: null,
    // What load() found, once it has. Null before that.
    data() { return this._data; },
    async load() {
      if (this._data) return this._data;
      if (this._promise) return this._promise;
      this._promise = (async () => {
        try {
          const res = await fetch('hub.json', { cache: 'no-cache' });
          if (res.ok) {
            this._data = await res.json();
            try { localStorage.setItem(HUB_KEY, JSON.stringify(this._data)); } catch (e) {}
            return this._data;
          }
        } catch (e) { /* fall through to what was saved */ }
        // Whether this site puts writes through the proxy is a property of the
        // site. It changes about never, and certainly not because a phone lost
        // signal. Treating an unreachable hub.json as "no proxy" put the page
        // into PAT mode, where the question "may this person edit" is answered
        // by whether the device holds a token, which offline is always no. The
        // crew member lost the pit and racer links at the moment they needed
        // them. So the last hub.json this device saw is the answer when the
        // network has none.
        this._data = hub._saved() || {};
        return this._data;
      })();
      // The first moment there can be a session to send as, so anything
      // saved on this phone and not yet sent goes now. See the queue.
      this._promise.then(() => { try { queue.flush(); } catch (e) {} }, () => {});
      return this._promise;
    },

    _saved() {
      if (typeof localStorage === 'undefined') return null;
      try { return JSON.parse(localStorage.getItem(HUB_KEY)) || null; }
      catch (e) { return null; }
    },
    // Synchronous getter: only valid after load() has resolved at least once.
    proxyUrl() { return this._data?.auth?.proxyUrl || null; },
    isProxyMode() { return !!this.proxyUrl(); }
  };

  // ---------- config / session storage ----------
  // Two storage shapes live side-by-side:
  //   direct mode:  race-hub-config-v1  = { token, owner, repo, branch }
  //   proxy mode:   race-hub-session-v1 = { proxyUrl, session, email, role, expiresAt }
  // Only the one matching the active mode is consulted.
  const CONFIG_KEY  = 'race-hub-config-v1';
  const SESSION_KEY = 'race-hub-session-v1';
  // sessionStorage key for a share-token captured from race.html?t=<token>.
  // Lives only for the current tab; not persisted.
  const SHARE_TOKEN_KEY = 'race-hub-share-token-v1';

  const config = {
    load() {
      try { return JSON.parse(localStorage.getItem(CONFIG_KEY)) || null; }
      catch (e) { return null; }
    },
    save(c) { localStorage.setItem(CONFIG_KEY, JSON.stringify(c)); },
    clear() { localStorage.removeItem(CONFIG_KEY); },
    has() {
      const c = config.load();
      return !!(c && c.token && c.owner && c.repo && c.branch);
    },
    detectDefaults() {
      const host = location.hostname;
      let owner = '', repo = '';
      if (host.endsWith('.github.io')) {
        owner = host.split('.')[0];
        const parts = location.pathname.split('/').filter(Boolean);
        if (parts.length && !parts[0].endsWith('.html')) repo = parts[0];
      }
      return { token: '', owner, repo, branch: 'main', marker: '' };
    }
  };

  // Set by mountAccountWidget() once the account bar exists; called by
  // auth.saveSession/clearSession so the bar reflects sign-in/out immediately
  // on any page, without a reload.
  let accountWidgetRender = null;
  // The admin feedback badge, fetched at most once per page load. See the note
  // where it is used.
  let feedbackCountOnce = null;
  // The page's header links, lifted out once and re-homed in the menu on every
  // render. Null until the widget has mounted and looked.
  let navLinks = null;
  // What nav._build last produced, so the same links are not rebuilt. See there.
  let navSig = null;
  // The header separator tidy runs once per page, independently of the hoist.
  let metaTidied = false;

  const auth = {
    // Returns 'proxy' | 'direct' based on hub.json. Defaults to 'direct'.
    mode() { return hub.isProxyMode() ? 'proxy' : 'direct'; },

    // Session state for proxy mode.
    loadSession() {
      try { return JSON.parse(localStorage.getItem(SESSION_KEY)) || null; }
      catch (e) { return null; }
    },
    saveSession(s) {
      // Back-compat: prefer email over username.
      const out = { ...s };
      if (!out.email && out.username) out.email = out.username;
      localStorage.setItem(SESSION_KEY, JSON.stringify(out));
      if (accountWidgetRender) accountWidgetRender();
    },
    clearSession() {
      localStorage.removeItem(SESSION_KEY);
      // The saved copies of race files go too. They hold a roster and, for
      // crew, runner-to-account links; the next person to pick this phone up
      // is not necessarily the one who was crewing on it.
      lastSeen.clear();
      if (accountWidgetRender) accountWidgetRender();
    },

    // Has a usable auth state (PAT or unexpired session) for the current mode?
    has() {
      if (auth.mode() === 'proxy') {
        const s = auth.loadSession();
        return !!(s && s.session && s.proxyUrl && (!s.expiresAt || s.expiresAt > Date.now() + 60_000));
      }
      return config.has();
    },

    email() {
      if (auth.mode() !== 'proxy') return null;
      const s = auth.loadSession();
      return s ? (s.email || s.username || null) : null;
    },

    // A site admin, which is a different thing from a role on a race. The
    // session carries it because the worker put it there at login; the worker
    // checks it again on every call, so this only decides what to draw.
    isAdmin() {
      if (auth.mode() !== 'proxy') return false;
      const s = auth.loadSession();
      return !!(s && s.role === 'admin');
    },

    // Build the "cfg" object the gh.* functions need. Returns null if not authed.
    cfg() {
      if (auth.mode() === 'proxy') {
        const s = auth.loadSession();
        if (!s) return null;
        return {
          mode: 'proxy', proxyUrl: s.proxyUrl, session: s.session,
          email: s.email || s.username, username: s.email || s.username
        };
      }
      const c = config.load();
      if (!c) return null;
      return { mode: 'direct', token: c.token, owner: c.owner, repo: c.repo, branch: c.branch };
    },

    async login(email, password) {
      const proxyUrl = hub.proxyUrl();
      if (!proxyUrl) throw new Error('Proxy not configured in hub.json');
      const res = await fetch(proxyUrl.replace(/\/+$/, '') + '/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email, password })
      });
      if (!res.ok) {
        let msg = `Login failed (${res.status})`;
        try { const j = await res.json(); if (j.error) msg = j.error; } catch (e) {}
        throw new Error(msg);
      }
      const data = await res.json();
      auth.saveSession({
        proxyUrl: proxyUrl.replace(/\/+$/, ''),
        session: data.token,
        email: data.email || data.username,
        role: data.role,
        expiresAt: data.expiresAt
      });
      return data;
    },

    // Sign in with Google: the worker checks the token Google handed the page
    // and answers exactly as /login does, so the session saved is the same.
    async loginGoogle(credential) {
      const proxyUrl = hub.proxyUrl();
      if (!proxyUrl) throw new Error('Proxy not configured in hub.json');
      const res = await fetch(proxyUrl.replace(/\/+$/, '') + '/login/google', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ credential })
      });
      let data = null;
      try { data = await res.json(); } catch (e) {}
      if (!res.ok) throw new Error((data && data.error) || `Google sign-in failed (${res.status})`);
      auth.saveSession({
        proxyUrl: proxyUrl.replace(/\/+$/, ''),
        session: data.token,
        email: data.email || data.username,
        role: data.role,
        expiresAt: data.expiresAt
      });
      return data;
    },

    // Sign in with Facebook: the worker asks Facebook whether the token is
    // SendOff's, and answers exactly as /login does.
    async loginFacebook(accessToken) {
      const proxyUrl = hub.proxyUrl();
      if (!proxyUrl) throw new Error('Proxy not configured in hub.json');
      const res = await fetch(proxyUrl.replace(/\/+$/, '') + '/login/facebook', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ accessToken })
      });
      let data = null;
      try { data = await res.json(); } catch (e) {}
      if (!res.ok) throw new Error((data && data.error) || `Facebook sign-in failed (${res.status})`);
      auth.saveSession({
        proxyUrl: proxyUrl.replace(/\/+$/, ''),
        session: data.token,
        email: data.email || data.username,
        role: data.role,
        expiresAt: data.expiresAt
      });
      return data;
    },

    // Which other ways to sign in the worker has switched on. Asked once per
    // page; a worker that predates the question answers 404, which is none.
    providers() {
      if (!auth._providers) {
        const proxyUrl = hub.proxyUrl();
        auth._providers = !proxyUrl ? Promise.resolve({})
          : fetch(proxyUrl.replace(/\/+$/, '') + '/auth-providers')
              .then(r => r.ok ? r.json() : {}).catch(() => ({}));
      }
      return auth._providers;
    },

    logout() { auth.clearSession(); }
  };

  // ---------- share-token (anonymous access via ?t=<token>) ----------
  // race.html stashes ?t=<token> in sessionStorage on load so subsequent
  // worker GETs can validate the token. The token is scoped to the URL's slug.
  const share = {
    get() {
      try { return sessionStorage.getItem(SHARE_TOKEN_KEY) || null; }
      catch (e) { return null; }
    },
    set(token) {
      try { sessionStorage.setItem(SHARE_TOKEN_KEY, token); } catch (e) {}
    },
    clear() {
      try { sessionStorage.removeItem(SHARE_TOKEN_KEY); } catch (e) {}
    },
    // Initialize from window.location.search if a ?t=<token> is present.
    captureFromUrl() {
      const t = qs('t');
      if (t) share.set(t);
      return share.get();
    }
  };

  // ---------- proxy API client (invite / share / access / my-races) ----------
  // Wraps fetch calls against the worker for things beyond file IO.
  // For endpoints anybody may reach. Same proxy, same shape, but the base
  // comes from hub.json rather than from a session, and the token is attached
  // only if there is one: somebody watching a race on a shared link has no
  // account and is still worth hearing from.
  async function publicCall(path, opts) {
    const base = hub.proxyUrl();
    if (!base) throw new Error('This site has no login worker configured.');
    opts = opts || {};
    const s = auth.loadSession();
    const res = await netFetch(base + path, {
      method: opts.method || 'GET',
      headers: {
        ...(s && s.session ? { Authorization: 'Bearer ' + s.session } : {}),
        ...(opts.body ? { 'Content-Type': 'application/json' } : {})
      },
      body: opts.body ? JSON.stringify(opts.body) : undefined
    });
    let payload = null;
    try { payload = await res.json(); } catch (e) {}
    if (!res.ok) {
      const err = new Error((payload && payload.error) || `${path} ${res.status}`);
      err.status = res.status; throw err;
    }
    return payload;
  }

  async function proxyCall(path, opts) {
    const cfg = auth.cfg();
    if (!cfg || cfg.mode !== 'proxy') throw new Error('Sign in required');
    opts = opts || {};
    const res = await fetch(cfg.proxyUrl + path, {
      method: opts.method || 'GET',
      headers: {
        Authorization: 'Bearer ' + cfg.session,
        ...(opts.body ? { 'Content-Type': 'application/json' } : {}),
        ...(opts.headers || {})
      },
      body: opts.body ? JSON.stringify(opts.body) : undefined
    });
    if (res.status === 401) {
      auth.clearSession();
      const err = new Error('Session expired: please sign in again.');
      err.status = 401; throw err;
    }
    let payload = null;
    try { payload = await res.json(); } catch (e) {}
    if (!res.ok) {
      const msg = (payload && payload.error) || `${path} ${res.status}`;
      // The whole answer too, for a refusal that says what to show instead.
      const err = new Error(msg); err.status = res.status; err.body = payload; throw err;
    }
    return payload;
  }

  const api = {
    myRaces:     ()                          => proxyCall('/my-races'),
    accessList:  (slug)                      => proxyCall('/access?slug=' + encodeURIComponent(slug)),
    accessAdd:   (slug, email, role)         => proxyCall('/access/add',    { method: 'POST', body: { slug, email, role } }),
    accessAddByUsername: (slug, username, role) => proxyCall('/access/add', { method: 'POST', body: { slug, username, role } }),
    accessRemove:(slug, email)               => proxyCall('/access/remove', { method: 'POST', body: { slug, email } }),
    teamInvite:  (slug, allowed)             => proxyCall('/access/team-invite', { method: 'POST', body: { slug, allowed } }),
    // No arguments reads your own; an email plus a race you both work reads theirs.
    profile:     (email, slug)               => proxyCall('/profile' + (email
                                                  ? `?email=${encodeURIComponent(email)}&slug=${encodeURIComponent(slug || '')}`
                                                  : ''), { method: 'GET' }),
    saveProfile: (profile)                   => proxyCall('/profile', { method: 'POST', body: profile }),
    // The profile page: races this account ran, and what it wrote about them.
    myResults:   ()                          => proxyCall('/my-results'),
    saveResult:  (body)                      => proxyCall('/my-results/save',   { method: 'POST', body }),
    deleteResult:(body)                      => proxyCall('/my-results/delete', { method: 'POST', body }),
    notMine:     (slug, undo)                => proxyCall('/my-results/not-mine', { method: 'POST', body: { slug, undo: !!undo } }),
    entitlements: ()                         => proxyCall('/entitlements'),
    mediaDelete: (id)                        => proxyCall('/media/delete', { method: 'POST', body: { id } }),
    // The send-off nudge: the worker's key, and this phone on or off for a racer.
    pushKey:     ()                          => publicCall('/push/key', { method: 'GET' }),
    pushSubscribe:(body)                     => proxyCall('/push/subscribe', { method: 'POST', body }),
    // With a race and racer, only that one; without, everything for the phone.
    pushUnsubscribe:(endpoint, slug, runnerId) => publicCall('/push/unsubscribe', { method: 'POST',
      body: slug && runnerId ? { endpoint, slug, runnerId } : { endpoint } }),
    aclStatus:   ()                          => proxyCall('/acl-status'),
    sendFeedback:(payload)                   => publicCall('/feedback', { method: 'POST', body: payload }),
    // Reporting a race or a photo (2026-12-06): anybody who can see it.
    report:      (payload)                   => publicCall('/report', { method: 'POST', body: payload }),
    reports:     ()                          => proxyCall('/reports'),
    resolveReport:(key, action)              => proxyCall('/reports/resolve', { method: 'POST', body: { key, action } }),
    feedbackList:()                          => proxyCall('/feedback-list'),
    feedbackCount:(since)                    => proxyCall('/feedback-count' +
                                                  (since ? '?since=' + encodeURIComponent(since) : '')),
    feedbackDelete:(key)                     => proxyCall('/feedback/delete', { method: 'POST', body: { key } }),
    mailStatus:  ()                          => proxyCall('/mail-status'),
    d1Status:    ()                          => proxyCall('/d1-status'),
    d1Backfill:  ()                          => proxyCall('/d1-backfill', { method: 'POST' }),
    setPlan:     (email, plan, opts)         => proxyCall('/account/plan', { method: 'POST', body: { email, plan, ...(opts || {}) } }),
    // An admin's own name for an account, for the accounts list. Not their profile.
    setAccountName: (email, name)            => proxyCall('/account/name', { method: 'POST', body: { email, name } }),
    invite:      (slug, email, role)         => proxyCall('/invite',        { method: 'POST', body: { slug, email, role } }),
    shareLink:   (slug, role, opts)          => proxyCall('/share-link',    { method: 'POST', body: { slug, role, ...(opts || {}) } }),
    shareRevoke: (token)                     => proxyCall('/share/revoke',  { method: 'POST', body: { token } }),
    // An AI as crew: its connection links for a race, making one for a racer,
    // and taking one away.
    // Paying for Pro through Stripe; switched off on the worker until set up.
    billing:        ()          => proxyCall('/billing'),
    billingCheckout:(interval)  => proxyCall('/billing/checkout', { method: 'POST', body: { interval } }),
    billingPortal:  ()          => proxyCall('/billing/portal', { method: 'POST', body: {} }),
    aiCrewList:  (slug)                      => proxyCall('/ai-crew?slug=' + encodeURIComponent(slug)),
    aiCrewCreate:(slug, runnerId, label)     => proxyCall('/ai-crew', { method: 'POST', body: { slug, runnerId, label } }),
    aiCrewRevoke:(token)                     => proxyCall('/ai-crew/revoke', { method: 'POST', body: { token } }),
    deleteRace:  (slug, reason)              => proxyCall('/race/delete',  { method: 'POST', body: reason ? { slug, reason } : { slug } }),
    setVisibility:(slug, visibility)         => proxyCall('/race/visibility', { method: 'POST', body: { slug, visibility } }),
    changePassword: (currentPassword, newPassword) => proxyCall('/change-password', { method: 'POST', body: { currentPassword, newPassword } }),
    // Sign-in methods, for the Account box: what is connected, connect one,
    // take one off. Always the signed-in account's own.
    authLinks:      ()            => proxyCall('/auth-links'),
    // Usernames: your own, checking one, choosing or changing it, whether you
    // can be found by it, and finding somebody by theirs.
    username:        ()         => proxyCall('/username'),
    usernameCheck:   (name)     => proxyCall('/username/check?name=' + encodeURIComponent(name)),
    setUsername:     (username) => proxyCall('/username', { method: 'POST', body: { username } }),
    setFindable:     (findable) => proxyCall('/username/findable', { method: 'POST', body: { findable } }),
    searchUsers:     (q)        => proxyCall('/users/search?q=' + encodeURIComponent(q)),
    // A public profile's settings: on or off, search engines, and per race
    // whether it is hidden and whether its report and fuel are shown.
    publicSettings:  ()         => proxyCall('/public-profile-settings'),
    savePublicSettings: (body)  => proxyCall('/public-profile-settings', { method: 'POST', body }),
    connectGoogle:  (credential)  => proxyCall('/auth-links/google',   { method: 'POST', body: { credential } }),
    connectFacebook:(accessToken) => proxyCall('/auth-links/facebook', { method: 'POST', body: { accessToken } }),
    removeAuthLink: (provider)    => proxyCall('/auth-links/remove',   { method: 'POST', body: { provider } }),
    // opts.send asks the worker to mail the link to them as well as return it.
    resetLink: (email, opts) => proxyCall('/reset-link', { method: 'POST', body: { email, send: !!(opts && opts.send) } }),
    resetInfo: async (token) => {
      const proxyUrl = hub.proxyUrl();
      if (!proxyUrl) throw new Error('Proxy not configured in hub.json');
      const res = await fetch(proxyUrl.replace(/\/+$/, '') + '/reset-info?token=' + encodeURIComponent(token));
      const payload = await res.json().catch(() => null);
      if (!res.ok) throw new Error((payload && payload.error) || `reset-info ${res.status}`);
      return payload;
    },
    resetPassword: async (token, newPassword) => {
      const proxyUrl = hub.proxyUrl();
      if (!proxyUrl) throw new Error('Proxy not configured in hub.json');
      const res = await fetch(proxyUrl.replace(/\/+$/, '') + '/reset-password', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ token, newPassword })
      });
      const payload = await res.json().catch(() => null);
      if (!res.ok) throw new Error((payload && payload.error) || `reset-password ${res.status}`);
      auth.saveSession({
        proxyUrl: proxyUrl.replace(/\/+$/, ''),
        session: payload.token, email: payload.email, role: payload.role, expiresAt: payload.expiresAt
      });
      return payload;
    },
    acceptInvite: async (token, password) => {
      const proxyUrl = hub.proxyUrl();
      if (!proxyUrl) throw new Error('Proxy not configured in hub.json');
      const res = await fetch(proxyUrl.replace(/\/+$/, '') + '/accept-invite', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ token, password })
      });
      let payload = null;
      try { payload = await res.json(); } catch (e) {}
      if (!res.ok) throw new Error((payload && payload.error) || `accept-invite ${res.status}`);
      auth.saveSession({
        proxyUrl: proxyUrl.replace(/\/+$/, ''),
        session: payload.token,
        email: payload.email,
        role: payload.role,
        expiresAt: payload.expiresAt
      });
      return payload;
    },

    // Hub-level account invites (not tied to a race).
    accountInvite: (email, opts) => proxyCall('/account-invite', { method: 'POST',
                                     body: { email, name: (opts && opts.name) || '', send: !!(opts && opts.send) } }),
    accounts:      ()        => proxyCall('/accounts'),
    // Race names held for review: the list, and letting one through.
    heldRaces:     ()        => proxyCall('/held'),
    approveHeld:   (slug)    => proxyCall('/held/approve', { method: 'POST', body: { slug } }),
    accountRaces:  (email)   => proxyCall('/account-races?email=' + encodeURIComponent(email)),
    // Deleting your own account (2026-12-04): what goes, then the deletion.
    deleteMePreview: ()                => proxyCall('/account/delete-me'),
    deleteMe:        (password, races) => proxyCall('/account/delete-me', { method: 'POST', body: { password, races } }),
    deleteAccount: (email)   => proxyCall('/account/delete', { method: 'POST', body: { email } }),
    accessRequests: ()       => proxyCall('/access-requests'),
    deleteAccessRequest: (key) => proxyCall('/access-request/delete', { method: 'POST', body: { key } }),
    accountInviteInfo: async (token) => {
      const proxyUrl = hub.proxyUrl();
      if (!proxyUrl) throw new Error('Proxy not configured in hub.json');
      const res = await fetch(proxyUrl.replace(/\/+$/, '') + '/account-invite-info?token=' + encodeURIComponent(token));
      const payload = await res.json().catch(() => null);
      if (!res.ok) throw new Error((payload && payload.error) || `account-invite-info ${res.status}`);
      return payload;
    },
    acceptAccountInvite: async (token, password) => {
      const proxyUrl = hub.proxyUrl();
      if (!proxyUrl) throw new Error('Proxy not configured in hub.json');
      const res = await fetch(proxyUrl.replace(/\/+$/, '') + '/accept-account-invite', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ token, password })
      });
      const payload = await res.json().catch(() => null);
      if (!res.ok) throw new Error((payload && payload.error) || `accept-account-invite ${res.status}`);
      auth.saveSession({
        proxyUrl: proxyUrl.replace(/\/+$/, ''),
        session: payload.token, email: payload.email, role: payload.role, expiresAt: payload.expiresAt
      });
      return payload;
    }
  };

  // ---------- GitHub Contents API ----------
  function utf8ToBase64(s) { return btoa(unescape(encodeURIComponent(s))); }
  function base64ToUtf8(b) { return decodeURIComponent(escape(atob(b.replace(/\s/g, '')))); }

  // fetch rejects with a bare TypeError whether the phone has no signal or the
  // code handed it something invalid, and by the time the queue sees the error
  // those look identical. Tagging it here is the only place the difference is
  // still knowable, and the queue depends on it: a press must wait out a ridge,
  // and must not wait out a bug.
  async function netFetch(url, init) {
    try {
      return await fetch(url, init);
    } catch (cause) {
      const err = new Error(cause && cause.message ? cause.message : 'Network request failed');
      err.offline = true;
      err.cause = cause;
      throw err;
    }
  }

  // A race whose published copy the worker will not serve, remembered so that
  // an unlisted race does not pay for the question on every single poll. Per
  // page load, because a race going public mid-session is a reload away and
  // getting it wrong for one visit costs nothing but the old latency.
  const publicMiss = new Set();

  // Race files the worker has refused this session, by path. Read by
  // readRaceJson, which would otherwise report a race somebody may not see as
  // a race that does not exist.
  const refusals = new Map();

  const gh = {
    utf8ToBase64, base64ToUtf8,

    // The published copy: a public race read from the worker with no session
    // at all. Null means "the worker will not serve this one", which is the
    // signal to fall back to the file the site publishes.
    //
    // Deliberately not 'no-store' and with no cache-buster on the end. Both
    // defeat the ETag, and the ETag is the entire economy of this: a poll that
    // finds nothing new costs a 304 with no body. 'no-cache' still asks every
    // time, it just asks conditionally, and the browser adds If-None-Match
    // itself, which is why that does not become a preflighted request.
    async readPublic(path) {
      const base = hub.proxyUrl();
      // Not the same as "this race is not public": it means we could not ask,
      // because hub.json has not landed yet. Throwing rather than returning
      // null is what keeps it out of publicMiss, which is only ever for a
      // settled 404. Returning null here memoised "not public" for the rest of
      // the visit on any page that reads before Race.hub.load() resolves.
      if (!base) throw new Error('hub.json has not been loaded yet');
      const url = `${base.replace(/\/+$/, '')}/public?path=${encodeURIComponent(path)}`;
      const res = await netFetch(url, { cache: 'no-cache' });
      // 404 is the settled answer: this race is not one the worker will serve,
      // and asking again on the next poll would only cost another 404. Any
      // other failure is the worker having a bad moment, which must not get
      // remembered as "not public" for the rest of the visit, so it throws and
      // this poll alone falls back.
      if (res.status === 404) return null;
      if (!res.ok) throw new Error(`GET public ${path} ${res.status}`);
      const j = await res.json();
      // A 200 with nothing in it is a broken answer, not a refusal, so it does
      // not get remembered as one either.
      if (!j || j.content == null) throw new Error(`GET public ${path}: no content`);
      return base64ToUtf8(j.content);
    },

    async getFile(cfg, path) {
      if (cfg.mode === 'proxy') {
        // A share token, if this visit arrived on one. The worker checks it
        // against KV and treats it as another way to be allowed, so sending it
        // alongside a session is additive rather than a second opinion: the
        // role in the answer still comes from the session. Sending it is what
        // lets somebody with no account read an unlisted race at all.
        const t = share.get();
        const url = `${cfg.proxyUrl}/get?path=${encodeURIComponent(path)}` +
                    (t ? `&t=${encodeURIComponent(t)}` : '');
        const headers = cfg.session ? { Authorization: `Bearer ${cfg.session}` } : {};
        const res = await netFetch(url, { headers, cache: 'no-store' });
        if (res.status === 404) return { sha: null, content: null, missing: true };
        if (res.status === 401) {
          auth.clearSession();
          const err = new Error('Session expired: please log in again.');
          err.status = 401; throw err;
        }
        if (!res.ok) {
          const text = await res.text();
          // A refusal is a sentence the worker already wrote for a person:
          // "not invited to this race". Wrapping it in the method, the path
          // and a slice of JSON turns an answer into a stack trace, and this
          // one reaches the screen: it is what a page shows when it cannot
          // read a race at all.
          let said = null;
          if (res.status === 403) { try { said = JSON.parse(text).error; } catch (e) {} }
          const err = new Error(said || `GET ${path} ${res.status}: ${text.slice(0, 200)}`);
          err.status = res.status; throw err;
        }
        const j = await res.json();
        // The worker proxies GitHub's response, which includes content (base64) and sha.
        // For files that don't exist, the worker returns the upstream 404.
        return { sha: j.sha, content: base64ToUtf8(j.content), missing: false };
      }
      const url = `https://api.github.com/repos/${cfg.owner}/${cfg.repo}/contents/${encodeURI(path)}?ref=${encodeURIComponent(cfg.branch)}`;
      const res = await netFetch(url, {
        headers: { Authorization: `token ${cfg.token}`, Accept: 'application/vnd.github.v3+json' },
        cache: 'no-store'
      });
      if (res.status === 404) return { sha: null, content: null, missing: true };
      if (!res.ok) {
        const text = await res.text();
        const err = new Error(`GET ${path} ${res.status}: ${text.slice(0, 200)}`);
        err.status = res.status; throw err;
      }
      const j = await res.json();
      return { sha: j.sha, content: base64ToUtf8(j.content), missing: false };
    },

    // Allocates the numeric prefix for a new race slug (000042-forest-fifty).
    // Private races never appear in races/index.json, so the count comes from
    // the repo tree: the worker does the scan in proxy mode, and in token mode
    // we ask GitHub directly with the user's own token.
    async nextRaceId(cfg) {
      const digits = 6;
      if (cfg.mode === 'proxy') {
        const res = await netFetch(`${cfg.proxyUrl}/next-race-id`, {
          headers: { Authorization: `Bearer ${cfg.session}` },
          cache: 'no-store'
        });
        if (res.status === 401) {
          auth.clearSession();
          const err = new Error('Session expired: please log in again.');
          err.status = 401; throw err;
        }
        if (res.status === 404) {
          // The site is newer than the worker. Failing here is deliberate:
          // falling back to a bare name-only slug is how two races end up in
          // the same folder, which is the thing the ID exists to prevent.
          const err = new Error('The race proxy is out of date (no /next-race-id). Deploy the worker, then try again.');
          err.status = 404; throw err;
        }
        if (!res.ok) {
          const text = await res.text();
          const err = new Error(`GET /next-race-id ${res.status}: ${text.slice(0, 200)}`);
          err.status = res.status; throw err;
        }
        const j = await res.json();
        return j.id;
      }
      const url = `https://api.github.com/repos/${cfg.owner}/${cfg.repo}/git/trees/${encodeURIComponent(cfg.branch)}?recursive=1`;
      const res = await netFetch(url, {
        headers: { Authorization: `token ${cfg.token}`, Accept: 'application/vnd.github.v3+json' },
        cache: 'no-store'
      });
      if (!res.ok) {
        const text = await res.text();
        const err = new Error(`GET tree ${res.status}: ${text.slice(0, 200)}`);
        err.status = res.status; throw err;
      }
      const tree = await res.json();
      let max = 0;
      for (const t of (tree.tree || [])) {
        if (t.type !== 'blob' || !/^races\/[^/]+\/config\.json$/.test(t.path)) continue;
        const m = /^(\d+)-/.exec(t.path.split('/')[1]);
        if (!m) continue;
        const n = parseInt(m[1], 10);
        if (n > max) max = n;
      }
      return String(max + 1).padStart(digits, '0');
    },

    async getJson(cfg, path) {
      const r = await gh.getFile(cfg, path);
      if (r.missing) return { sha: null, data: null, missing: true };
      return { sha: r.sha, data: JSON.parse(r.content), missing: false };
    },

    async putFile(cfg, path, body, sha, message) {
      if (cfg.mode === 'proxy') {
        // The worker accepts a UTF-8 string content; for binary (already-base64) bodies
        // we decode back to UTF-8 isn't safe, so the wizard's GPX upload stays direct.
        // Here we accept strings; a future worker rev can accept base64 directly.
        if (typeof body !== 'string') {
          throw new Error('Proxy mode currently supports text content only.');
        }
        const res = await netFetch(`${cfg.proxyUrl}/commit`, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${cfg.session}`,
            'Content-Type': 'application/json'
          },
          body: JSON.stringify({ path, content: body, sha: sha || null, message })
        });
        if (res.status === 401) {
          auth.clearSession();
          const err = new Error('Session expired: please log in again.');
          err.status = 401; throw err;
        }
        if (!res.ok) {
          const text = await res.text();
          // Same reasoning as the read above: a refusal and a plan limit are
          // both sentences the worker wrote for a person, and both end up in a
          // toast beside a Save button. "PUT races/x/config.json 403: {...}"
          // tells somebody nothing they can act on.
          let said = null;
          if (res.status === 403 || res.status === 402) {
            try { said = JSON.parse(text).error; } catch (e) {}
          }
          const err = new Error(said || `PUT ${path} ${res.status}: ${text.slice(0, 200)}`);
          err.status = res.status; throw err;
        }
        return res.json();
      }
      const url = `https://api.github.com/repos/${cfg.owner}/${cfg.repo}/contents/${encodeURI(path)}`;
      const payload = {
        message, branch: cfg.branch,
        content: typeof body === 'string'
          ? utf8ToBase64(body)
          : body  // already base64-encoded (used for binary like GPX)
      };
      if (sha) payload.sha = sha;
      const res = await netFetch(url, {
        method: 'PUT',
        headers: {
          Authorization: `token ${cfg.token}`,
          Accept: 'application/vnd.github.v3+json',
          'Content-Type': 'application/json'
        },
        body: JSON.stringify(payload)
      });
      if (!res.ok) {
        const text = await res.text();
        const err = new Error(`PUT ${path} ${res.status}: ${text.slice(0, 200)}`);
        err.status = res.status; throw err;
      }
      return res.json();
    },

    async putJson(cfg, path, data, sha, message) {
      return gh.putFile(cfg, path, JSON.stringify(data, null, 2) + '\n', sha, message);
    },

    // Mutate JSON at `path` with optimistic concurrency: GET → mutate(data) → PUT,
    // retrying up to `tries` times on 409.
    //
    // Returns the document as written. Callers want that rather than the API's
    // reply, because reading a file back straight after writing it is the one
    // thing that does not work: GitHub's contents API is not read-after-write
    // consistent, so the read that follows a save can hand back the version
    // from before it. A page that re-reads to refresh itself shows the edit
    // being undone. The writer already knows what it wrote.
    async mutateJson(cfg, path, mutate, message, tries) {
      tries = tries || 4;
      let lastErr = null;
      for (let i = 0; i < tries; i++) {
        const r = await gh.getJson(cfg, path);
        const data = r.data || {};
        const next = mutate(data) || data;
        try {
          await gh.putJson(cfg, path, next, r.sha, message);
          return next;
        } catch (err) {
          lastErr = err;
          if (err.status !== 409) throw err;
        }
      }
      throw lastErr || new Error('Too many sha conflicts');
    },

    // Read a race file (races/<slug>/<file>), whatever it takes.
    //
    // In order: the worker, then the published copy on Pages, then the worker
    // again, then whatever this device saw last. Returns null if none of them
    // has it, because a race without a GPX is normal and the caller decides
    // whether a missing file is a problem.
    //
    // The last step is the one that matters out on a course. The service
    // worker caches the Pages URLs, but a signed-in reader goes through the
    // proxy and never fetches those URLs, so nothing ever lands in that cache
    // to fall back on; and the proxy's own answers are per-session and are
    // deliberately never cached. Between the two, a phone that had a race open
    // all morning had nothing to show the moment the signal went. So every
    // read that succeeds is written down here, and a read that cannot reach
    // anything reads it back.
    async readRaceFile(slug, file, preferWorker) {
      const cfg = auth.cfg();
      const path = `races/${slug}/${file}`;
      const keep = (text, opts) => {
        if (text != null) { refusals.delete(path); lastSeen.save(slug, file, text, opts); }
        return text;
      };

      // Set when the worker answered "you may not read this" rather than
      // "there is no such file". The difference matters once every fallback
      // below has also come up empty, which for a private race is what
      // happens: there is no published copy to find, so the caller was told
      // the race did not exist. It does. It is not theirs.
      let refused = null;
      if (preferWorker && cfg) {
        try {
          const r = await gh.getFile(cfg, path);
          if (!r.missing) { offline.note(path, false); return keep(r.content, { source: 'proxy' }); }
        } catch (e) { if (e && e.status === 403) refused = e; /* fall through to Pages */ }
      }
      // Signed out. Two ways the worker will still answer, tried in the order
      // that covers the most races.
      if (preferWorker && !cfg) {
        // A share link. Works for an unlisted race as well as a public one,
        // which is the whole point: an unlisted race has no published copy it
        // is allowed to have, so before this its only fresh reader was
        // somebody with an account.
        const tok = share.get();
        if (tok) {
          try {
            const r = await gh.getFile({ mode: 'proxy', proxyUrl: hub.proxyUrl(), session: null }, path);
            if (!r.missing) { offline.note(path, false); return keep(r.content, { source: 'proxy' }); }
          } catch (e) { /* an expired or revoked token: carry on below */ }
        }
        // The published copy. Public races only; anything else answers 404,
        // which is remembered so the next poll does not ask again.
        // Per file, except for the race's own two. A race with no course
        // file is an ordinary race: its missing GPX used to be written down
        // as "this race is not public", after which nobody signed out was
        // given its splits through the worker again for the whole visit and
        // the page stopped following the race. Only a missing config or data
        // file says anything about the race itself.
        if (!publicMiss.has(slug) && !publicMiss.has(path)) {
          try {
            const text = await gh.readPublic(path);
            if (text != null) { offline.note(path, false); return keep(text, { source: 'proxy' }); }
            publicMiss.add(file === 'config.json' || file === 'data.json' ? slug : path);
          } catch (e) { /* fall through to the published file */ }
        }
      }
      try {
        // Absolute. This used to be relative, which was right for every page
        // that lives at the site root and wrong the moment race.html is served
        // at /races/<slug>/, where it resolved to /races/<slug>/races/<slug>/…
        // and quietly found nothing. That only happens with no signal, when
        // the service worker answers the share address with the app shell,
        // which is exactly when there is nothing else to fall back to.
        // No cache-buster, and 'no-cache' rather than 'no-store'. The buster
        // made every poll a URL nothing had ever seen, which defeated ETag
        // revalidation completely; it was load-bearing only while GitHub Pages
        // served these with max-age=600 and no way to say otherwise. Cloudflare
        // Pages honours the no-cache in _headers, so the browser now asks
        // conditionally and an unchanged file comes back as a 304 with no body.
        const res = await netFetch(`/races/${encodeURIComponent(slug)}/${file}`, { cache: 'no-cache' });
        // A host that answers a missing file with 200 and a page of markup,
        // which Cloudflare Pages does unless there is a 404.html, would
        // otherwise have that markup written down below as this race's data.
        // A poisoned copy in storage outlives the mistake: it is what gets
        // handed back with no signal, when there is nothing to correct it.
        const ct = (res.headers.get('content-type') || '').toLowerCase();
        if (res.ok && ct.includes('html')) throw new Error('not the file asked for');
        if (res.ok) {
          const text = await res.text();
          // Offline, this "success" is often the service worker handing back
          // its own copy of the published file, which can be far older than
          // what this device last saw through the proxy. Taking it as truth
          // showed a crew member an empty leg list; writing it down as well
          // replaced their splits with it. So a copy that came out of storage
          // has to say when it was made and win on that, not on arriving last.
          if (res.headers.get('X-SendOff-Cache') !== 'hit') {
            offline.noteResponse(res, path);
            return keep(text, { source: 'published' });
          }
          // Which copy answers is the same question as which copy to keep, so
          // it is asked the same way. Recency alone got this wrong: visiting
          // the hub makes the service worker cache the published config, which
          // is then newer than the proxy copy saved when the race page was
          // last opened, and a newer file that names nobody still cannot say
          // who you are.
          const at = Date.parse(res.headers.get('date') || '') || 0;
          const stamp = at ? new Date(at).toISOString() : new Date(0).toISOString();
          const saved = lastSeen.load(slug, file);
          if (saved && lastSeen.better(saved, { source: 'published', at: stamp })) {
            offline.noteSaved(saved.at, path);
            return saved.text;
          }
          offline.noteResponse(res, path);
          return keep(text, { source: 'published', at: stamp });
        }
      } catch (e) { /* fall through */ }
      if (cfg) {
        try {
          const r = await gh.getFile(cfg, path);
          if (!r.missing) { offline.note(path, false); return keep(r.content, { source: 'proxy' }); }
        } catch (e) { /* nothing left on the network */ }
      }
      const saved = lastSeen.load(slug, file);
      if (saved) { offline.noteSaved(saved.at, path); return saved.text; }
      if (refused) refusals.set(path, refused); else refusals.delete(path);
      return null;
    },

    async readRaceJson(slug, file, preferWorker) {
      const text = await gh.readRaceFile(slug, file, preferWorker);
      if (text == null) {
        // Nothing anywhere, and the worker said why. Its reason is the true
        // one and the only one a person can act on.
        const why = refusals.get(`races/${slug}/${file}`);
        if (why) throw why;
        throw new Error(`${file} not found for race "${slug}"`);
      }
      const doc = JSON.parse(text);
      return file === 'config.json' ? safeConfig(doc) : file === 'data.json' ? safeRunners(doc) : doc;
    },

    // The same, for a file that is not JSON. course.gpx used to be fetched
    // from Pages alone, which made it the one part of a race that had to wait
    // for the site to rebuild: the page came up off the worker read and then
    // sat there with no map and no elevation until Pages caught up.
    readRaceText(slug, file, preferWorker) {
      return gh.readRaceFile(slug, file, preferWorker);
    }
  };

  // ---------- what a race file may put on a page ----------
  // A racer's colour goes into style attributes and SVG fills on every page
  // that draws them, and it comes out of a file anybody on the race can
  // write. A colour picker only ever produces #rrggbb, so anything else is
  // not a colour somebody chose: it is dropped here, once, where every page
  // reads the config, and the page falls back to the accent. Found in review,
  // 2026-11-12: a colour of `red;" onmouseover="...` was written straight into
  // the markup.
  const HEX_COLOR = /^#(?:[0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/i;
  function safeColor(c, fallback) {
    return (typeof c === 'string' && HEX_COLOR.test(c)) ? c : (fallback === undefined ? null : fallback);
  }
  // A racer's id is written into data attributes and selectors on every
  // page. SendOff makes one out of the name's letters and digits; one that
  // carries a quote or an angle bracket was not made here, and the racer it
  // names is left off the page rather than trusted in an attribute.
  const BAD_ID = /[<>"'&`]/;
  const safeId = (id) => (typeof id === 'string' || typeof id === 'number') && String(id) !== '' && !BAD_ID.test(String(id));
  function safeRunners(doc) {
    if (doc && Array.isArray(doc.runners)) doc.runners = doc.runners.filter(r => r && safeId(r.id));
    return doc;
  }
  // Cutoffs already saved to a hundredth of an hour are put back on their
  // minute as the config is read, so every page, chart and pace figure works
  // from the time the race published (tz.minuteHours).
  const CUTOFF_KEYS = new Set(['arriveCutoffHours', 'totalHours', 'lastLegStartHours']);
  function snapCutoffs(node, depth) {
    if (!node || typeof node !== 'object' || depth > 8) return;
    for (const k of Object.keys(node)) {
      const v = node[k];
      if (CUTOFF_KEYS.has(k) && typeof v === 'number') node[k] = tz.minuteHours(v);
      else if (v && typeof v === 'object') snapCutoffs(v, depth + 1);
    }
  }
  function safeConfig(cfg) {
    safeRunners(cfg);
    if (cfg) { snapCutoffs(cfg.cutoffs, 0); snapCutoffs(cfg.course, 0); }
    if (cfg && Array.isArray(cfg.runners)) {
      for (const r of cfg.runners) {
        if (r.color != null && !safeColor(r.color)) delete r.color;
      }
    }
    return cfg;
  }

  // ---------- what this device saw last ----------
  // A per-device copy of the last version of each race file this browser
  // successfully read, so a phone that loses signal shows the race it was
  // already showing rather than an empty page.
  //
  // Deliberately stores the answer the app actually used, which for a signed
  // in reader is the proxy's copy of the config, with myRole on it. That is
  // what lets the offline page still know you are crew and still offer you the
  // pit and racer pages. The published copy names nobody, by design, so
  // falling back to it would leave a crew member a stranger to their own race.
  //
  // It holds a roster and runner-to-account links for someone who already had
  // them on screen, in their own browser, and it is cleared on sign out.
  // The proxy knows who is asking; the published file does not. That is the
  // whole difference, and it is why a published copy must never replace a
  // proxy one.
  const SOURCE_RANK = { published: 1, proxy: 2 };

  const lastSeen = {
    KEY: 'so:seen:',
    RACES_KEY: 'so:races',
    key(slug, file) { return `${lastSeen.KEY}${slug}:${file}`; },

    // What was last written, in memory. The race page re-reads data.json every
    // ten seconds and almost always gets the same bytes back; localStorage
    // writes are synchronous and go to disk, so writing an unchanged file over
    // and over is jank on a phone in a vest pocket for no benefit at all.
    _written: new Map(),

    // Two copies of a race file are not equivalent, so the newer one does not
    // automatically win.
    //
    // The proxy's config carries myRole, and for crew it carries the runner to
    // account links as well. The published file carries neither: it names
    // nobody, deliberately. The hub reads every race's config straight from
    // Pages to draw its cards, so a visit to the hub was quietly replacing
    // every saved config with the version that cannot say who you are. Offline
    // after that, a crew member had no role, and so no pit board and no racer
    // page. Which page you happened to open last decided whether you could
    // work the race.
    //
    // So a copy is replaced only by one at least as informative: the proxy
    // outranks the published file, and within a rank the newer one wins.
    // `at` is for a copy that did not come off the network just now.
    // Is `a` the better copy? Rank first, then age. Rank first because the two
    // sources do not carry the same thing: the proxy's config says who you are
    // and, for crew, which account each runner belongs to, and the published
    // file carries neither. For data.json both sources say the same thing, so
    // rank only decides there in the case where the published copy is the one
    // this device happens to have cached, and then it is stale by definition.
    better(a, b) {
      const ra = SOURCE_RANK[a.source] || SOURCE_RANK.published;
      const rb = SOURCE_RANK[b.source] || SOURCE_RANK.published;
      if (ra !== rb) return ra > rb;
      return Date.parse(a.at) > Date.parse(b.at);
    },

    save(slug, file, text, opts) {
      if (typeof localStorage === 'undefined' || !slug || text == null) return;
      const source = (opts && opts.source) || 'published';
      const stamp = (opts && opts.at) || new Date().toISOString();
      const k = lastSeen.key(slug, file);
      if (lastSeen._written.get(k) === text) return;
      const have = lastSeen.load(slug, file);
      if (have && lastSeen.better(have, { source, at: stamp })) return;
      const row = JSON.stringify({ at: stamp, text, source });
      try {
        localStorage.setItem(k, row);
        lastSeen._written.set(k, text);
      } catch (e) {
        // Out of room. A course GPX runs to half a megabyte, so a few races
        // fill the quota on their own. The race being looked at now is the one
        // worth keeping; the rest are re-read the next time they are opened.
        try {
          lastSeen.evictExcept(slug);
          localStorage.setItem(k, row);
          lastSeen._written.set(k, text);
        } catch (e2) { /* a nicety, never a blocker */ }
      }
    },

    load(slug, file) {
      if (typeof localStorage === 'undefined') return null;
      try {
        const raw = localStorage.getItem(lastSeen.key(slug, file));
        if (!raw) return null;
        const row = JSON.parse(raw);
        return (row && typeof row.text === 'string') ? row : null;
      } catch (e) { return null; }
    },

    evictExcept(slug) {
      const prefix = slug ? `${lastSeen.KEY}${slug}:` : null;
      for (const k of Object.keys(localStorage)) {
        if (k.startsWith(lastSeen.KEY) && (!prefix || !k.startsWith(prefix))) {
          localStorage.removeItem(k);
          lastSeen._written.delete(k);
        }
      }
    },

    // The hub's list of races. Private races are not in the published
    // manifest at all, by design, so with no signal the only place they exist
    // is here: without this the hub showed a crew member the public races and
    // silently dropped the one they were actually working.
    //
    // Tied to the account that fetched it, because it names races somebody
    // else on this phone has no business seeing.
    saveRaces(email, races) {
      if (typeof localStorage === 'undefined' || !email || !Array.isArray(races)) return;
      try {
        localStorage.setItem(lastSeen.RACES_KEY,
          JSON.stringify({ email: String(email).toLowerCase(), at: new Date().toISOString(), races }));
      } catch (e) { /* a nicety, never a blocker */ }
    },

    loadRaces(email) {
      if (typeof localStorage === 'undefined' || !email) return null;
      try {
        const row = JSON.parse(localStorage.getItem(lastSeen.RACES_KEY) || 'null');
        if (!row || row.email !== String(email).toLowerCase()) return null;
        return Array.isArray(row.races) ? row : null;
      } catch (e) { return null; }
    },

    // Signing out takes the race data with it. The next person to use this
    // phone is not necessarily the one who was crewing on it.
    clear() {
      if (typeof localStorage === 'undefined') return;
      try {
        lastSeen.evictExcept(null);
        localStorage.removeItem(lastSeen.RACES_KEY);
      } catch (e) {}
    }
  };

  // ---------- what kind of race this is ----------
  // One list, because these become stored values and a picker that drifts from
  // the reader is how a race ends up filed under a discipline that no longer
  // exists.
  //
  // Two fields carry weight beyond the label:
  //
  //   speed   whether people think in distance per hour rather than time per
  //           distance. A cyclist reads 18 mph; a runner reads 8:30 a mile.
  //           units.paceLabel() still says "min / mi" for everything, which is
  //           wrong for four of these, and this is the flag that fixes it.
  //   family  what a result is comparable to. The archive's buckets are 50K,
  //           50 mile, 100K and 100 mile, which are running distances: a
  //           hundred mile bike race held against a hundred mile run would be
  //           a meaningless personal best. Nothing reads this yet; it is here
  //           so the archive has it when it needs it.
  //
  // Absent means unset rather than "trail run". Races created before this
  // existed are not retro-labelled with a guess, however good the guess.
  const ACTIVITIES = [
    { key: 'trail-run',   label: 'Trail run',        family: 'foot',   speed: false },
    { key: 'road-run',    label: 'Road run',         family: 'foot',   speed: false },
    { key: 'hike',        label: 'Hike',             family: 'foot',   speed: false },
    // On foot and timed like a run, but a family of its own: the obstacles are
    // most of the time, so ten miles of it compared with a ten-mile trail run
    // would be a personal best measured against the wrong thing.
    { key: 'ocr',         label: 'Obstacle course',  family: 'obstacle', speed: false },
    { key: 'swim',        label: 'Swim',             family: 'swim',   speed: false },
    { key: 'mtb',         label: 'Mountain bike',    family: 'bike',   speed: true  },
    { key: 'gravel-bike', label: 'Gravel bike',      family: 'bike',   speed: true  },
    { key: 'road-bike',   label: 'Road bike',        family: 'bike',   speed: true  },
    { key: 'paddle',      label: 'Paddle',           family: 'paddle', speed: true  },
    // The long name is right in a picker and too long for a card chip.
    { key: 'mixed',       label: 'Mixed discipline', short: 'Mixed',   family: 'mixed', speed: false },
    { key: 'other',       label: 'Other',            family: 'other',  speed: false }
  ];

  const activities = {
    all: ACTIVITIES,
    // What a new race starts on. Only a default for the picker; it is never
    // written onto a race that did not choose it.
    DEFAULT: 'trail-run',

    find(key) { return ACTIVITIES.find(a => a.key === key) || null; },
    of(cfg) { return activities.find(cfg && cfg.activity); },
    // The label, or null when a race predates the field or names something
    // this list has since dropped. Callers draw nothing rather than "Other":
    // a race with no answer is not the same as a race whose answer is other.
    label(cfg) { const a = activities.of(cfg); return a ? a.label : null; },
    short(cfg) { const a = activities.of(cfg); return a ? (a.short || a.label) : null; },
    family(cfg) { const a = activities.of(cfg); return a ? a.family : null; },
    isSpeed(cfg) { const a = activities.of(cfg); return !!(a && a.speed); }
  };

  // ---------- archive ----------
  // A runner's history across races, and the records that fall out of it.
  //
  // Who you were in a race is decided by the email on the runner record, which
  // is the link the settings page already writes. A race you crewed is not
  // your race, and does not appear.
  //
  // Records are kept per discipline family (see ACTIVITIES above): a hundred
  // mile paddle held against a hundred mile run is not a personal best of
  // anything. The distance buckets are running distances and apply to the foot
  // family only. A race from before the activity field has no family on file;
  // it is counted with foot, because every race on the site before the field
  // existed was run, and a race page still draws no label for it.
  const archive = {
    // Ultra distances are never exact, so a race is filed under the nearest
    // standard rather than having to be it. A 103 mile course is a hundred.
    // Anything outside these ranges still counts toward the overall bests; it
    // just has nothing to be compared against.
    BUCKETS: [
      { key: '50k',   label: '50K',      min: 28, max: 36 },
      { key: '50mi',  label: '50 mile',  min: 45, max: 57 },
      { key: '100k',  label: '100K',     min: 60, max: 70 },
      { key: '100mi', label: '100 mile', min: 95, max: 112 }
    ],
    FAMILIES: {
      foot: 'On foot', obstacle: 'Obstacle course', bike: 'Bike', paddle: 'Paddle',
      swim: 'Swim', mixed: 'Mixed discipline', other: 'Other'
    },

    bucketFor(mi) {
      if (!(mi > 0)) return null;
      return archive.BUCKETS.find(b => mi >= b.min && mi <= b.max) || null;
    },

    familyOf(activityKey) {
      const a = activities.find(activityKey);
      return a ? a.family : 'foot';
    },

    // One race from one runner's point of view, or null if they were not in it.
    // `finished` is every leg logged; anything short of that is a day that
    // happened and is worth keeping, but is not a result.
    resultFor(cfg, data, email) {
      const want = String(email || '').trim().toLowerCase();
      if (!want) return null;
      const runnerDef = (cfg.runners || []).find(
        r => String(r.email || '').trim().toLowerCase() === want);
      if (!runnerDef) return null;
      const legsFor = ((data && data.runners) || []).find(r => r.id === runnerDef.id);
      const merged = Object.assign({}, runnerDef, legsFor || { legs: [] });
      const c = compute.runner(merged, cfg);
      const finished = c.totalLegs > 0 && c.legsDone === c.totalLegs;
      // A timed race's distance is what they ran.
      const mi = c.timed ? c.milesDone : (c.courseDist || 0);
      const family = archive.familyOf(cfg.activity);
      // Per hour, honestly: when the log stopped before the race did, the
      // rate is over the legs that were logged, and the card says so.
      const logged = compute.loggedIntake(merged, cfg);
      const perHour = {};
      for (const m of fuel.metrics(cfg)) {
        const v = logged.throughLeg != null ? (logged.perHour || {})[m.key] : (c.intake[m.key] || {}).perHour;
        if (v > 0) perHour[m.key] = v;
      }
      return {
        slug: cfg.slug || null,
        name: cfg.name || '',
        location: cfg.location || '',
        startTime: cfg.startTime || null,
        activity: cfg.activity || null,
        family,
        distanceMi: mi,
        elevGainFt: c.elevGainFt,
        finished,
        finishSec: finished ? c.raceSec : null,
        raceSec: c.raceSec,
        aidSec: c.totalPitSec,
        legsDone: c.legsDone,
        totalLegs: c.totalLegs,
        milesDone: c.milesDone,
        perHour,
        loggedThroughLeg: logged.throughLeg,
        bucket: family === 'foot' ? archive.bucketFor(mi) : null
      };
    },

    // What the racer wrote down afterwards, applied to a SendOff result. An
    // official time wins over the logged one wherever the two disagree: the
    // logged time is the crew's clock, the official one is the race's. A DNF
    // entered by hand is a DNF whatever the legs say.
    withEntered(result, entered) {
      if (!result || !entered) return result;
      const out = Object.assign({}, result, { entered });
      if (entered.dnf) {
        out.finished = false; out.finishSec = null; out.dnf = true;
      } else if (entered.officialSec > 0) {
        out.finished = true; out.finishSec = entered.officialSec; out.official = true;
      }
      return out;
    },

    // A race run before SendOff, entered by hand, in the same shape.
    fromManual(m) {
      const family = archive.familyOf(m.activity);
      const finished = !m.dnf && m.officialSec > 0;
      return {
        manual: true, id: m.id, slug: null,
        name: m.name || '', location: m.location || '',
        startTime: m.date ? m.date + 'T12:00:00Z' : null,
        activity: m.activity || null, family,
        distanceMi: m.distanceMi || 0,
        elevGainFt: m.climbFt != null ? m.climbFt : null,
        finished, finishSec: finished ? m.officialSec : null,
        raceSec: finished ? m.officialSec : null,
        milesDone: finished ? (m.distanceMi || 0) : null,
        dnf: !!m.dnf, official: finished, entered: m,
        bucket: family === 'foot' ? archive.bucketFor(m.distanceMi) : null
      };
    },

    // Bests over finished races only. A DNF is not a personal record, and
    // pretending otherwise would make the number meaningless.
    records(results) {
      const done = (results || []).filter(r => r && r.finished && r.finishSec > 0);
      const best = (list, better) => list.reduce(
        (a, b) => (a == null || better(b, a) ? b : a), null);
      const byBucket = {};
      for (const b of archive.BUCKETS) {
        const inBucket = done.filter(r => r.bucket && r.bucket.key === b.key);
        if (inBucket.length) {
          byBucket[b.key] = { bucket: b, race: best(inBucket, (x, y) => x.finishSec < y.finishSec),
                              count: inBucket.length };
        }
      }
      return {
        byBucket,
        furthest:   best(done, (x, y) => x.distanceMi > y.distanceMi),
        mostClimb:  best(done.filter(r => r.elevGainFt != null),
                         (x, y) => x.elevGainFt > y.elevGainFt),
        longestDay: best(done, (x, y) => x.finishSec > y.finishSec),
        finishedCount: done.length
      };
    },

    // records() once per family that has a race in it, in the order of
    // FAMILIES, so foot comes first for nearly everybody.
    recordsByFamily(results) {
      const out = [];
      for (const fam of Object.keys(archive.FAMILIES)) {
        const inFam = (results || []).filter(r => r && (r.family || 'foot') === fam);
        if (inFam.length) out.push({ family: fam, label: archive.FAMILIES[fam], ...archive.records(inFam) });
      }
      return out;
    },

    // The season in a line. Miles and climb count what was actually covered,
    // a DNF included, because the miles were run; time is time on course
    // including aid, finished or not.
    totals(results) {
      const list = results || [];
      let miles = 0, climbFt = 0, sec = 0;
      for (const r of list) {
        miles += r.milesDone != null ? r.milesDone : (r.finished ? r.distanceMi || 0 : 0);
        if (r.elevGainFt != null && (r.finished || !r.manual)) climbFt += r.elevGainFt;
        sec += r.finished ? r.finishSec || 0 : (r.raceSec || 0);
      }
      return { started: list.length, finished: list.filter(r => r.finished).length,
               miles, climbFt, sec };
    },

    // Newest first, which is the order anyone reads a history in.
    sort(results) {
      return (results || []).slice().sort((a, b) =>
        new Date(b.startTime || 0) - new Date(a.startTime || 0));
    }
  };

  // ---------- plans ----------
  // A mirror of the table in the worker, for drawing the UI. The worker is the
  // gate: it looks the plan up again on every write, so this copy being wrong,
  // stale, or edited in a console grants nothing. Getting it wrong only shows
  // somebody a control that will come back 402.
  //
  // Nothing is charged for yet. Accounts are created on pro on purpose, so the
  // machinery is exercised long before there is a checkout.
  // offlineLogging is true on both on purpose. The pricing plan puts it in Pro
  // and it is not gated yet, so today every account has it and the crew screens
  // say so plainly. It is named here anyway so the copy follows the
  // entitlement rather than somebody's memory: the day it is gated, free flips
  // to false and the two screens start telling the truth on their own.
  //
  // Gating it is not a one-line change. See GRANDFATHERED in the worker: it has
  // to go into that list in the same commit, or every account that signed up
  // while it was free quietly loses something it was promised.
  const PLANS = {
    free: { label: 'Free', maxRunnersPerRace: 1, maxCrewPerRace: 2, privateRaces: false, shareLinks: false, aiCrew: false, offlineLogging: true },
    pro:  { label: 'Pro',  maxRunnersPerRace: null, maxCrewPerRace: null, privateRaces: true, shareLinks: true, aiCrew: true, offlineLogging: true }
  };

  const plans = {
    all: PLANS,
    label(plan) { return (PLANS[plan] || PLANS.pro).label; },

    // Cached for the page's life. A plan does not change while somebody is
    // looking at a race, and an extra round trip per render would.
    _ent: null,
    async entitlements() {
      if (plans._ent) return plans._ent;
      const cfg = auth.cfg();
      if (!cfg || cfg.mode !== 'proxy') {
        // Direct mode is a developer with a token, not a customer.
        plans._ent = Object.assign({ plan: 'pro' }, PLANS.pro);
        return plans._ent;
      }
      try {
        plans._ent = await api.entitlements();
      } catch (e) {
        // Assume the generous answer when it cannot be asked. The worker still
        // refuses anything that is not allowed, so the cost of being wrong here
        // is a message, not a hole.
        plans._ent = Object.assign({ plan: 'pro', unknown: true }, PLANS.pro);
      }
      return plans._ent;
    },
    forget() { plans._ent = null; },

    // The one sentence the pit board and the racer page each say about logging
    // with no signal. Here rather than written into both, because it is a
    // statement about a plan: the day offline logging is gated it has to change
    // in one place, and a page that forgot would be promising something the
    // account does not have at an aid station with no bars.
    //
    // The generous answer when the entitlement is unknown, which matches
    // entitlements() above: the cost of being wrong this way is a sentence,
    // and the cost of being wrong the other way is a crew member who does not
    // trust the thing that is about to save their race.
    offlineNote(ent) {
      return (ent && ent.offlineLogging === false)
        ? 'With no signal a press cannot be held: it needs a connection to ' +
          'land. Holding them on the phone until you have bars is a <b>Pro</b> ' +
          'feature.'
        : 'No signal is fine: presses are held on this phone until you have bars.';
    },

    // Whether one more of something fits, given how many there already are.
    // Mirrors the worker: an existing overage is kept, never grown.
    fits(ent, key, wanted, existing) {
      const cap = ent && ent[key];
      if (cap == null) return true;
      if (wanted <= cap) return true;
      return wanted <= Math.max(cap, existing || 0);
    }
  };

  // ---------- photos ----------
  // Attached to a leg of the course, taken by the crew, shown on the race page.
  //
  // Three things here that are not obvious from the outside:
  //
  // 1. Every photo is re-encoded through a canvas before it leaves the phone.
  //    That is the resize, and the resize is also the whole of the EXIF
  //    stripping: a canvas knows nothing about the metadata of the image drawn
  //    onto it, so the GPS fix, the timestamp and the camera model do not
  //    survive it. A photo of a runner at an aid station carries that person's
  //    exact coordinates until something takes them off, and this is that
  //    something. It is a side effect of an optimisation, which is a fragile
  //    place for a privacy property to live, so there is a test on it.
  //
  // 2. The queue is IndexedDB, not the localStorage one everything else uses.
  //    That queue holds strings in about five megabytes; a phone photo is
  //    three to five on its own, base64 adds a third, and queue.save swallows
  //    a quota error, so a photo pushed through it would fail silently and a
  //    crew member would believe it was saved. IndexedDB stores the blob
  //    itself and has room.
  //
  // 3. The person taking the photo is standing at an aid station with no
  //    signal, which makes the offline path the normal path rather than the
  //    edge case. Nothing here assumes a connection at any point.
  const MEDIA_DB = 'sendoff-media-v1';
  const MEDIA_STORE = 'queue';
  // The long edge. Big enough to look like a photograph on a laptop, small
  // enough that a spectator on a trailhead LTE bar is not paying for the
  // original: this is the difference between 400KB and 4MB, per photo, per
  // person watching.
  const MEDIA_LONG_EDGE = 1600;
  const MEDIA_QUALITY = 0.82;

  let mediaDbPromise = null;
  function mediaDb() {
    if (mediaDbPromise) return mediaDbPromise;
    mediaDbPromise = new Promise((resolve, reject) => {
      let req;
      try { req = indexedDB.open(MEDIA_DB, 1); }
      catch (e) { return reject(e); }
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(MEDIA_STORE)) {
          db.createObjectStore(MEDIA_STORE, { keyPath: 'id' });
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error || new Error('IndexedDB unavailable'));
    });
    return mediaDbPromise;
  }

  function mediaTx(mode, fn) {
    return mediaDb().then(db => new Promise((resolve, reject) => {
      const tx = db.transaction(MEDIA_STORE, mode);
      const store = tx.objectStore(MEDIA_STORE);
      let out;
      try { out = fn(store); } catch (e) { return reject(e); }
      tx.oncomplete = () => resolve(out && out.result !== undefined ? out.result : out);
      tx.onerror = () => reject(tx.error || new Error('Queue write failed'));
    }));
  }

  const mediaListeners = [];
  function mediaChanged() { for (const fn of mediaListeners) { try { fn(); } catch (e) {} } }

  const media = {
    // How often a page asks for the photo list with nothing having told it to.
    // With a live connection the worker says when a photo arrives, so this is
    // only for a socket that has quietly died: every ten minutes. Without one,
    // which is every private race since the push is public races only, it is
    // what there is: once a minute, as it always was.
    //
    // Chained timeouts rather than one interval, so the choice is made again
    // each time and a connection that comes or goes changes the pace.
    keepFresh(refresh, isLive) {
      const next = () => setTimeout(() => {
        try { refresh(); } catch (e) { /* the next one tries again */ }
        next();
      }, isLive() ? 600000 : 60000);
      next();
    },

    // Resize and re-encode. Returns { blob, width, height }, always JPEG:
    // every phone camera produces something a canvas can read, and one output
    // type means one thing for the worker to accept.
    //
    // Rejects rather than guesses when the file will not decode, because the
    // alternative is queueing something that can never be sent.
    async prepare(file) {
      const url = URL.createObjectURL(file);
      try {
        const img = await new Promise((resolve, reject) => {
          const i = new Image();
          i.onload = () => resolve(i);
          i.onerror = () => reject(new Error('That file is not an image this browser can read.'));
          i.src = url;
        });
        const long = Math.max(img.naturalWidth, img.naturalHeight) || 1;
        const scale = Math.min(1, MEDIA_LONG_EDGE / long);
        const w = Math.max(1, Math.round(img.naturalWidth * scale));
        const h = Math.max(1, Math.round(img.naturalHeight * scale));
        const canvas = document.createElement('canvas');
        canvas.width = w; canvas.height = h;
        canvas.getContext('2d').drawImage(img, 0, 0, w, h);
        const blob = await new Promise((resolve, reject) => {
          canvas.toBlob(b => b ? resolve(b) : reject(new Error('Could not encode that photo.')),
            'image/jpeg', MEDIA_QUALITY);
        });
        return { blob, width: w, height: h };
      } finally {
        URL.revokeObjectURL(url);
      }
    },

    // Put one in the queue. Returns the entry. Sending is a separate step, so
    // a crew member who takes four photos in a row is not waiting on the first.
    async enqueue(slug, entry) {
      const prepared = await media.prepare(entry.file);
      const row = {
        id: (crypto.randomUUID ? crypto.randomUUID() : String(Date.now()) + Math.random()),
        slug,
        legIndex: entry.legIndex,
        runnerId: entry.runnerId || null,
        caption: (entry.caption || '').slice(0, 280),
        width: prepared.width,
        height: prepared.height,
        blob: prepared.blob,
        at: Date.now(),
        tries: 0
      };
      await mediaTx('readwrite', store => store.put(row));
      mediaChanged();
      media.flush().catch(() => {});
      return row;
    },

    async pending(slug) {
      let all = [];
      try { all = await mediaTx('readonly', store => store.getAll()); } catch (e) { return []; }
      const rows = Array.isArray(all) ? all : [];
      return slug ? rows.filter(r => r.slug === slug) : rows;
    },

    async drop(id) {
      await mediaTx('readwrite', store => store.delete(id));
      mediaChanged();
    },

    onChange(fn) { mediaListeners.push(fn); },

    _flushing: false,
    // Send what is waiting. One at a time and oldest first, because the
    // connection that just came back is one bar at a trailhead and four
    // parallel uploads on it is four failures.
    async flush() {
      if (media._flushing) return;
      const cfg = auth.cfg();
      if (!cfg || cfg.mode !== 'proxy') return;
      media._flushing = true;
      try {
        // Not the ones already refused: they stay, marked, for a person to
        // look at, and are not sent again on every pass.
        const rows = (await media.pending()).filter(r => !r.failed).sort((a, b) => a.at - b.at);
        for (const row of rows) {
          try {
            await media.send(row);
            await media.drop(row.id);
          } catch (err) {
            // 4xx other than 408/429 means this will never succeed: a photo
            // for a race that is gone, or from an account that lost access.
            // It is marked and the ones behind it carry on. That used to stop
            // the pass, and since the refused photo was also the oldest, it
            // was tried first on every later pass too: one bad photograph
            // held back every one taken after it for the rest of the race.
            const status = err && err.status;
            if (status && status >= 400 && status < 500 && status !== 401 && status !== 408 && status !== 429) {
              row.failed = err.message || 'Rejected';
              await mediaTx('readwrite', store => store.put(row));
              mediaChanged();
              continue;
            }
            // Anything else is the signal, and the signal comes back.
            break;
          }
        }
      } finally {
        media._flushing = false;
      }
    },

    // The upload itself. Raw bytes with the details in the query string: the
    // client has already made exactly one part, and a multipart body would be
    // machinery in the way of somebody with one bar.
    async send(row) {
      const cfg = auth.cfg();
      if (!cfg || cfg.mode !== 'proxy') throw new Error('Sign in required');
      const q = new URLSearchParams({
        id: row.slug,
        leg: String(row.legIndex),
        w: String(row.width || ''),
        h: String(row.height || '')
      });
      if (row.runnerId) q.set('runner', row.runnerId);
      if (row.caption) q.set('caption', row.caption);
      // This photo's own id. An upload whose answer is lost on the way back
      // is sent again, and without a name for it the server could only take
      // the second copy as a second photograph.
      if (/^[0-9a-f-]{36}$/i.test(String(row.id))) q.set('cid', row.id);
      const res = await fetch(cfg.proxyUrl + '/media?' + q.toString(), {
        method: 'POST',
        headers: { Authorization: 'Bearer ' + cfg.session, 'Content-Type': 'image/jpeg' },
        body: row.blob
      });
      let payload = null;
      try { payload = await res.json(); } catch (e) {}
      if (!res.ok) {
        const err = new Error((payload && payload.error) || `Upload failed (${res.status})`);
        err.status = res.status;
        throw err;
      }
      return payload && payload.media;
    },

    // Reactions on a photo. The six the worker takes, with a name each for
    // a screen reader, and one of them on or off for the signed-in viewer.
    // Answers with the photo's counts and the viewer's own as they now stand.
    REACTIONS: [['❤️', 'heart'], ['🔥', 'fire'], ['👏', 'applause'], ['💪', 'strong'], ['😂', 'laughing'], ['😮', 'wow']],
    async react(slug, id, emoji, on) {
      const cfg = auth.cfg();
      if (!cfg || cfg.mode !== 'proxy' || !cfg.session) {
        const err = new Error('Sign in to react to a photo.'); err.status = 401; throw err;
      }
      const t = share.get(slug);
      const res = await fetch(String(cfg.proxyUrl).replace(/\/+$/, '') + '/media/react', {
        method: 'POST',
        headers: { Authorization: 'Bearer ' + cfg.session, 'Content-Type': 'application/json' },
        body: JSON.stringify({ id, emoji, on: on !== false, ...(t ? { t } : {}) })
      });
      let payload = null;
      try { payload = await res.json(); } catch (e) {}
      if (!res.ok) {
        const err = new Error((payload && payload.error) || `Could not react (${res.status})`);
        err.status = res.status; throw err;
      }
      return payload;
    },

    // What a race has. Readable by anyone who can read the race, which for a
    // public one is everybody and for an unlisted one is whoever holds a link.
    // Also answers whether this deployment can take a photo at all. A worker
    // with no bucket bound, and an older worker that has never heard of
    // /media, both have to be told apart from a race nobody has photographed
    // yet: the first two mean do not offer the camera, and an empty array on
    // its own cannot say which.
    //
    // Not academic. The client shipped ahead of the worker once already, and
    // the pit board offered an upload that could only ever fail.
    _configured: null,
    // Remembered per device, because the answer is about the deployment and
    // not about the moment. A crew member who opens the board in a canyon has
    // asked before, from somewhere with signal, and hiding the camera because
    // this particular load could not reach the worker would take it away at
    // exactly the aid station it exists for. Only a yes is remembered: a no
    // costs one successful request to overturn.
    _CONF_KEY: 'sendoff-media-ok-v1',
    _seedConfigured() {
      if (media._configured !== null) return;
      try { if (localStorage.getItem(media._CONF_KEY) === '1') media._configured = true; } catch (e) {}
    },
    async list(slug) {
      const sess = auth.cfg();
      const base = (sess && sess.mode === 'proxy' && sess.proxyUrl) || hub.proxyUrl();
      if (!base) { media._configured = false; return []; }
      const q = new URLSearchParams({ id: slug });
      const t = share.get(slug);
      if (t) q.set('t', t);
      const headers = {};
      if (sess && sess.mode === 'proxy' && sess.session) headers.Authorization = 'Bearer ' + sess.session;
      let res;
      try {
        res = await fetch(String(base).replace(/\/+$/, '') + '/media?' + q.toString(), { headers });
      } catch (e) {
        // No signal. Says nothing either way about the deployment, so the last
        // answer stands rather than turning the camera off in a canyon.
        return [];
      }
      if (res.status === 404 || res.status === 501) {
        media._configured = false;
        try { localStorage.removeItem(media._CONF_KEY); } catch (e) {}
        return [];
      }
      if (!res.ok) return [];
      const payload = await res.json().catch(() => null);
      if (payload && payload.configured === false) { media._configured = false; return []; }
      media._configured = true;
      try { localStorage.setItem(media._CONF_KEY, '1'); } catch (e) {}
      return (payload && payload.media) || [];
    },

    // Null until the first list() comes back. The pit board waits for a real
    // answer rather than assuming either way.
    configured() { media._seedConfigured(); return media._configured; },

    remove(id) { return api.mediaDelete(id); },

    // The whole add-a-photo panel, for any page that wants one.
    //
    // It lived in pit.html until the racer page wanted the same thing, and two
    // copies of a panel is how two screens start disagreeing about what a
    // button does. What stays with the page is the one thing the two know
    // differently: where the race is, which decides the leg it opens on.
    //
    // ctx: { slug, cfg(), defaultLeg(), canAdd() }
    //
    // Everything is looked up inside the host rather than by document id, so
    // two of these on one page would not fight over the same select.
    mountPanel(host, ctx) {
      if (!host || !ctx || !ctx.slug) return null;

      let rows = [], queued = [], open = false, built = false;
      let legSig = '', runnerSig = '', thumbUrls = [], sayTimer = null;
      // The leg follows the race: on every redraw it moves to where the race
      // is now, unless somebody picked one by hand, and then only until the
      // race moves on from where it was when they picked. It used to be set
      // once, at load, so a crew page left open all day offered the leg the
      // race had been on that morning. Reported at Rio del Lago, 2026-11-07.
      let legPickedAt = null;
      const q = (sel) => host.querySelector(sel);

      // Built once and updated in place, never rebuilt. Tapping Add photo
      // opens the operating system's picker, the picker stays up for longer
      // than a poll, and a poll that replaced the file input would hand the
      // photograph back to an element no longer in the document: the change
      // event fires on a detached node, reaches nobody, and the whole thing is
      // silent. That shipped once. Nothing in the body is replaced.
      function build() {
        host.innerHTML =
          '<button type="button" class="photo-head" data-ph-toggle aria-expanded="false">' +
            '<span>Photos</span>' +
            '<span class="photo-head-right"><span data-ph-summary></span>' +
            '<span class="photo-head-caret"></span></span>' +
          '</button>' +
          '<div class="photo-body" data-ph-body hidden>' +
            '<div class="photo-row">' +
              '<select data-ph-leg aria-label="Which leg"></select>' +
              '<select data-ph-runner aria-label="Who is in it"></select>' +
            '</div>' +
            '<div class="photo-row">' +
              '<input type="text" data-ph-caption maxlength="280" placeholder="A line about it (optional)">' +
              // The camera first, and solid rather than dashed, because it is
              // the one that works where this gets used. An aid station with no
              // signal is exactly where the gallery picker cannot show anything:
              // most of a phone's library is in the cloud, and the picker
              // answers "Can't load some Photos" and hands nothing back.
              // capture goes to the camera app, which never needed a network.
              // No `multiple` on it, because capture takes one at a time.
              '<label class="photo-pick primary">Take photo' +
                '<input type="file" data-ph-camera accept="image/*" capture="environment"></label>' +
              '<label class="photo-pick">Choose' +
                '<input type="file" data-ph-file accept="image/*" multiple></label>' +
            '</div>' +
            '<div class="photo-state" data-ph-state></div>' +
            '<div class="photo-thumbs" data-ph-thumbs></div>' +
          '</div>';
        wire();
      }

      // Says something, and stops the poll writing over it for a moment.
      function say(text, cls) {
        const el = q('[data-ph-state]');
        if (!el) return;
        el.className = 'photo-state' + (cls ? ' ' + cls : '');
        el.textContent = text;
        el.dataset.sticky = '1';
        clearTimeout(sayTimer);
        sayTimer = setTimeout(() => { delete el.dataset.sticky; render(); }, 4000);
      }

      function wire() {
        host.addEventListener('click', (e) => {
          if (!e.target.closest('[data-ph-toggle]')) return;
          open = !open;
          render();
          // Straight into the leg picker: three controls, and the first is the
          // one that gets changed.
          if (open) { const l = q('[data-ph-leg]'); if (l) l.focus(); }
        });

        host.addEventListener('change', async (e) => {
          if (e.target.matches('[data-ph-leg]')) {
            const now = String(ctx.defaultLeg());
            legPickedAt = e.target.value === now ? null : now;
            return;
          }
          const input = e.target.closest('[data-ph-file], [data-ph-camera]');
          if (!input) return;
          const files = [...(input.files || [])];
          input.value = '';
          if (!files.length) return;
          const legIndex = parseInt(q('[data-ph-leg]').value, 10);
          const runnerId = q('[data-ph-runner]').value || null;
          const caption = q('[data-ph-caption]').value || '';
          say(files.length > 1 ? `Preparing ${files.length} photos…` : 'Preparing…');
          let added = 0;
          for (const file of files) {
            try {
              await media.enqueue(ctx.slug, { legIndex, runnerId, caption, file });
              added++;
            } catch (err) {
              say(err.message || 'Could not add that photo.', 'err');
              break;
            }
          }
          const cap = q('[data-ph-caption]');
          if (cap) cap.value = '';
          await refresh();
          // After the refresh, so it is the last word rather than the first. A
          // photo that queued with no signal used to look exactly like one that
          // had never been taken.
          if (added) {
            const waiting = queued.filter(x => !x.failed).length;
            say(waiting
              ? `Added. ${waiting} waiting for signal, and they go out on their own.`
              : 'Added.', waiting ? 'warn' : '');
          }
        });

        host.addEventListener('click', async (e) => {
          const drop = e.target.closest('[data-ph-drop]');
          if (drop) { await media.drop(drop.dataset.phDrop); return refresh(); }
          const kill = e.target.closest('[data-ph-remove]');
          if (!kill) return;
          if (!confirm('Delete this photo? It comes off the race page for everybody.')) return;
          try { await media.remove(kill.dataset.phRemove); } catch (err) {}
          refresh();
        });

        // A photo that went out while the page was open should stop looking
        // like one that is waiting and start looking like one that landed.
        media.onChange(() => { refresh(); });
      }

      function drawThumbs() {
        const box = q('[data-ph-thumbs]');
        if (!box) return;
        // One object URL per queued photo per render, never released, on a page
        // that renders every few seconds for as long as a hundred miler.
        for (const u of thumbUrls) { try { URL.revokeObjectURL(u); } catch (e) {} }
        thumbUrls = [];
        const waitingHtml = queued.map(x => {
          const u = URL.createObjectURL(x.blob);
          thumbUrls.push(u);
          return `<figure class="queued"><img alt="Waiting to send" src="${u}">` +
            `<button class="kill" type="button" data-ph-drop="${esc(x.id)}" aria-label="Discard">×</button>` +
            `</figure>`;
        }).join('');
        const sentHtml = rows.slice().reverse().slice(0, 12).map(m =>
          `<figure><img alt="${esc(m.caption || 'Race photo')}" src="${esc(m.url)}">` +
          `<button class="kill" type="button" data-ph-remove="${esc(m.id)}" aria-label="Delete">×</button>` +
          `</figure>`).join('');
        box.innerHTML = waitingHtml + sentHtml;
        box.hidden = !(waitingHtml || sentHtml);
      }

      function render() {
        const cfg = ctx.cfg && ctx.cfg();
        if (!cfg) return;
        // Whoever can write the race can add to it. Everything the roadmap says
        // about moderation starts the moment somebody else can.
        if (!ctx.canAdd()) { host.style.display = 'none'; return; }
        // And only where a photo can actually land: this shipped ahead of the
        // worker that takes them once, and offered a camera whose every upload
        // could only fail.
        if (media.configured() !== true) { host.style.display = 'none'; return; }
        host.style.display = '';
        if (!built) { built = true; build(); }

        host.className = 'photo-bar' + (open ? '' : ' collapsed');
        q('[data-ph-body]').hidden = !open;
        q('[data-ph-toggle]').setAttribute('aria-expanded', String(open));

        // The selects, only when what goes in them changed: rebuilding on the
        // poll would reset a choice somebody had just made.
        // A timed race lists no legs ahead of time: up to the one under way.
        const legs = course.isTimed(cfg)
          ? Array.from({ length: Math.max(1, +ctx.defaultLeg() || 1) }, (_, i) => course.legAt(cfg, i + 1)).filter(Boolean)
          : (course.legs(cfg) || []);
        const sig = legs.map(l => l.index + ':' + (l.toAid || '')).join('|');
        const legSel = q('[data-ph-leg]');
        if (sig !== legSig) {
          legSig = sig;
          const keep = legSel.value || String(ctx.defaultLeg());
          legSel.innerHTML = legs.map(l =>
            `<option value="${l.index}">Leg ${l.index}${l.toAid ? ' · ' + esc(l.toAid) : ''}</option>`).join('');
          legSel.value = keep;
          if (!legSel.value) legSel.value = String(ctx.defaultLeg());
        }
        const here = String(ctx.defaultLeg());
        if (legPickedAt !== null && legPickedAt !== here) legPickedAt = null;
        if (legPickedAt === null && legSel.value !== here && [...legSel.options].some(o => o.value === here)) {
          legSel.value = here;
        }
        const runners = cfg.runners || [];
        const rsig = runners.map(r => r.id + ':' + (r.name || '')).join('|');
        const runnerSel = q('[data-ph-runner]');
        if (rsig !== runnerSig) {
          runnerSig = rsig;
          const keep = runnerSel.value;
          runnerSel.innerHTML = '<option value="">Nobody in particular</option>' +
            runners.map(r => `<option value="${esc(r.id)}">${esc(r.name || r.id)}</option>`).join('');
          runnerSel.value = keep;
        }

        const waiting = queued.filter(x => !x.failed).length;
        const stuck = queued.filter(x => x.failed);

        // What the head says while the body is shut. The count waiting for
        // signal has to be one of them: somebody with three unsent pictures
        // should not have to open anything to find that out.
        const summary = q('[data-ph-summary]');
        summary.textContent = stuck.length ? `${stuck.length} stuck`
          : waiting ? `${waiting} waiting for signal`
          : `${rows.length} on this race`;
        summary.className = stuck.length ? 'photo-head-err' : waiting ? 'photo-head-warn' : '';

        const state = q('[data-ph-state]');
        if (!state.dataset.sticky) {
          state.className = 'photo-state' + (stuck.length ? ' err' : waiting ? ' warn' : '');
          state.textContent = stuck.length
            ? `${stuck.length} could not be sent: ${stuck[0].failed || ''}`
            : waiting ? `${waiting} waiting for signal. They go out on their own.`
            : 'Resized on this phone before sending, which takes the location off them too.';
        }

        drawThumbs();
      }

      async function refresh() {
        try { rows = await media.list(ctx.slug); } catch (e) { rows = []; }
        try { queued = await media.pending(ctx.slug); } catch (e) { queued = []; }
        render();
      }

      return { render, refresh, host };
    },

    // Grouped the way both views want it: the leg's dropdown asks for one, the
    // gallery walks them in order.
    byLeg(rows) {
      const out = new Map();
      for (const r of rows || []) {
        if (!out.has(r.legIndex)) out.set(r.legIndex, []);
        out.get(r.legIndex).push(r);
      }
      return out;
    }
  };

  // Anything taken with no signal goes out when there is some, and the moments
  // worth trying are the ones the split queue already settled on: the page
  // opens, the phone comes back to the foreground out of a vest pocket, and a
  // slow tick for when the browser fires neither.
  //
  // The `online` event on its own was not enough, which is what "it took a
  // couple of refreshes" turned out to mean. Coming off airplane mode does not
  // reliably fire it on a phone, and when it does fire it can arrive before the
  // radio is actually carrying anything, so the one retry it triggers fails and
  // nothing tries again. The photograph then sits in the queue until somebody
  // reloads the page, which is not a thing to ask of a crew member at an aid
  // station.
  //
  // flush() is a no-op with nothing waiting, so none of this costs anything on
  // a race where the signal held.
  if (typeof window !== 'undefined' && typeof document !== 'undefined') {
    window.addEventListener('online', () => { media.flush().catch(() => {}); });
    document.addEventListener('visibilitychange', () => {
      if (!document.hidden) media.flush().catch(() => {});
    });
    setInterval(() => { media.flush().catch(() => {}); }, 30000);
  }

  // ---------- roles ----------
  // Crew, Racer and Pacer all work the board during a race, so all three can
  // write; Viewer is the read-only seat. The split is not about permission,
  // it is about who a person is, which is what makes a roster readable and
  // what per-person defaults will hang off later.
  //
  // This mirrors the worker, which is the actual gate. Getting it wrong here
  // shows someone the wrong buttons; getting it wrong there would be a hole.
  const ROLES = [
    { key: 'crew',   label: 'Crew',   blurb: 'Works the aid station and logs the race' },
    { key: 'racer',  label: 'Racer',  blurb: 'Running it, and can log their own splits' },
    { key: 'pacer',  label: 'Pacer',  blurb: 'Runs with them for a stretch and can log' },
    { key: 'viewer', label: 'Viewer', blurb: 'Follows along, changes nothing' }
  ];
  const ROLE_LABEL = Object.fromEntries(ROLES.map(r => [r.key, r.label]));
  // 'admin' is not a role on a race and can never be granted as one: the worker
  // puts it on the config it hands back when a site admin is working a race
  // they are not on, so that a page knows it may save rather than drawing a
  // form every press of which will be refused. It is a writing role and it is
  // deliberately not 'owner': deleting a race, and handing out access to it,
  // stay with the person whose race it is.
  const WRITING_ROLES = new Set(['owner', 'crew', 'racer', 'pacer', 'admin']);

  const roles = {
    all: ROLES,
    label(key) {
      if (key === 'owner') return 'Creator';
      if (key === 'admin') return 'Site admin';
      return ROLE_LABEL[key] || 'Viewer';
    },
    canWrite(role) { return WRITING_ROLES.has(role); },

    // Races written before roles existed carry editors[] and viewers[], and are
    // read as the roles they always meant: an editor was crew.
    people(cfg) {
      if (!cfg) return [];
      const norm = e => String(e || '').trim().toLowerCase();
      if (Array.isArray(cfg.people)) {
        return cfg.people.filter(p => p && p.email).map(p => ({
          email: norm(p.email),
          role: ROLE_LABEL[p.role] ? p.role : 'viewer'
        }));
      }
      return [
        ...(cfg.editors || []).map(e => ({ email: norm(e), role: 'crew' })),
        ...(cfg.viewers || []).map(v => ({ email: norm(v), role: 'viewer' }))
      ].filter(p => p.email);
    },

    of(cfg, email) {
      const me = String(email || '').trim().toLowerCase();
      if (!cfg || !me) return null;
      // The worker answers this for the caller and puts it on the config it
      // hands back, so a page can know its own role without the file listing
      // everybody's address. Read straight from Pages, or from a race written
      // before that existed, myRole is absent and the roster below still
      // answers it.
      if (cfg.myRole !== undefined) return cfg.myRole;
      if (String(cfg.createdBy || '').trim().toLowerCase() === me) return 'owner';
      const p = roles.people(cfg).find(x => x.email === me);
      return p ? p.role : null;
    },

    canEdit(cfg, email) { return roles.canWrite(roles.of(cfg, email)); },

    // Handing out access is narrower than logging a split. The creator always
    // can; the rest of the team only when the creator has said so, which is off
    // until they do. The worker enforces this, the same way; here it decides
    // which controls are worth showing.
    canInvite(cfg, email) {
      if (roles.of(cfg, email) === 'owner') return true;
      return !!(cfg && cfg.teamCanInvite) && roles.canEdit(cfg, email);
    }
  };

  // ---------- offline write queue ----------
  //
  // A crew member presses "Check In" on a ridge with one bar and the write
  // fails. Before this, that press was simply lost and the only record of it
  // was whatever they remembered to type in later, from memory, hours after
  // the fact. Six-0 was logged that way and it shows.
  //
  // The trick that makes queueing safe here is that the writes are already
  // intent-shaped. Every one of them is "runner R reached leg N at time T",
  // never "here is the new data.json". So an entry stores the intent, not the
  // document: a closure cannot be put in localStorage, and replaying a whole
  // document an hour later would stomp everything anyone else logged in the
  // meantime, while "set leg 4's endTime to 2:14:07 PM" replays correctly
  // against whatever the file has become.
  //
  // The time in the entry is the time of the press, not the time of the sync.
  // That is the entire point: check a runner in at 2:14 with no signal, ride
  // back into coverage at 4:30, and the log still reads 2:14.

  const QUEUE_KEY = 'sendoff-queue-v1';
  const QUEUE_MAX_TRIES = 5;

  function findRunner(doc, runnerId, create) {
    doc.runners = doc.runners || [];
    let r = doc.runners.find(x => x.id === runnerId);
    if (!r && create) { r = { id: runnerId, legs: [] }; doc.runners.push(r); }
    return r || null;
  }

  // Whether a field still holds what an undo meant to take back.
  function stillWas(value, was) {
    if (was == null) return true;
    return (Array.isArray(was) ? was : [was]).includes(value);
  }

  function findLeg(runner, index, create) {
    runner.legs = runner.legs || [];
    let l = runner.legs.find(x => x.index === index);
    if (!l && create) {
      l = { index };
      runner.legs.push(l);
      runner.legs.sort((a, b) => a.index - b.index);
    }
    return l || null;
  }

  // Every queueable change, as a pure function of (document, arguments). These
  // run twice for a given entry in the normal case: once against the copy the
  // page is showing, once against the file at sync time. They must therefore
  // be idempotent and must not throw on a document that has moved on, which is
  // why a missing runner or leg is a no-op rather than an error.
  const queueOps = {
    // One press. A checkpoint closes one leg and opens the next in the same
    // instant, so both land in a single entry and can never be split. A null
    // clears a field, which is how a skipped station moves the feeling asked
    // on arrival from the station it named to the one the racer is really at.
    setLegTimes(doc, a) {
      const r = findRunner(doc, a.runnerId, true);
      for (const key of Object.keys(a.legs || {})) {
        const leg = findLeg(r, +key, true);
        const fields = a.legs[key] || {};
        for (const k of Object.keys(fields)) {
          if (fields[k] === null) delete leg[k]; else leg[k] = fields[k];
        }
      }
    },

    // Intake and notes. A null value clears the field, which is how an emptied
    // box is told apart from one that was left alone.
    setLegFields(doc, a) {
      const r = findRunner(doc, a.runnerId, false);
      const leg = r && findLeg(r, a.legIndex, false);
      if (!leg) return;
      for (const key of Object.keys(a.fields || {})) {
        if (a.fields[key] === null) delete leg[key];
        else leg[key] = a.fields[key];
      }
    },

    // What a racer took, as a change rather than a total. The phone's copy
    // of a leg is as old as its last refresh, or as old as the last time it
    // had signal, and a tap used to send the whole new total worked out from
    // that copy: an hour's taps coming off a phone that had been out of
    // signal wiped whatever the crew and the AI crew had logged meanwhile.
    //
    // Each field carries what the phone saw and what it made it. Where the
    // file still holds what the phone saw, it becomes the new value. Where
    // somebody else has changed it, the difference is added to theirs. Where
    // it already holds the new value, nothing happens, which is what lets
    // this run twice the way every op here must. Never below zero.
    bumpLegFields(doc, a) {
      const r = findRunner(doc, a.runnerId, false);
      const leg = r && findLeg(r, a.legIndex, false);
      if (!leg) return;
      for (const key of Object.keys(a.changes || {})) {
        const [from, to] = (a.changes[key] || []).map(v => +v || 0);
        const cur = +leg[key] || 0;
        if (cur === to) continue;
        const next = Math.max(0, Math.round((cur === from ? to : cur + (to - from)) * 100) / 100);
        leg[key] = next;
      }
    },

    // A line added to a leg's notes, rather than the notes replaced by this
    // phone's idea of them. Already there, on a line of its own, and it is
    // not added again.
    addLegNote(doc, a) {
      const r = findRunner(doc, a.runnerId, false);
      const leg = r && findLeg(r, a.legIndex, false);
      const line = String(a.line || '').trim();
      if (!leg || !line) return;
      const have = String(leg.notes || '').split('\n').map(x => x.trim());
      if (have.includes(line)) return;
      leg.notes = [String(leg.notes || '').trim(), line].filter(Boolean).join('\n');
    },

    // Undo of a single event. An arrival undone takes its skipped station
    // with it: the leg is open again, so nothing is estimated at its end.
    //
    // `was`, here and on the two below, is what this device believed it was
    // taking back: the time or times it wrote. An undo made with no signal is
    // sent whenever the phone next has some, and by then the crew may have
    // checked the racer in for real. If the file no longer holds what was
    // being undone, the undo has nothing of its own left to take back and
    // leaves the file alone. With no `was` it clears regardless, as it
    // always did.
    clearLegField(doc, a) {
      const r = findRunner(doc, a.runnerId, false);
      const leg = r && findLeg(r, a.legIndex, false);
      if (!leg) return;
      if (!stillWas(leg[a.field], a.was)) return;
      delete leg[a.field];
      if (a.field === 'endTime') { delete leg.skipped; delete leg.noTime; }
    },

    // The order the one-tap items are shown in, set from the racer page by a
    // runner with no crew and nobody to go into settings for them. On the race
    // config rather than data.json, and only ever presetOrder: the list itself
    // is never touched, because a leg counts an item under its position. The
    // plain order is stored as no order at all, the way the settings page does.
    setPresetOrder(doc, a) {
      const order = (Array.isArray(a.order) ? a.order : []).map(Number)
        .filter(n => Number.isInteger(n) && n >= 0);
      if (order.every((n, k) => n === k)) delete doc.presetOrder;
      else doc.presetOrder = order;
    },

    // A timed race: the crew saying this runner is done, or taking it back.
    // The time is when they said so.
    // In a backyard, `won` says the stop was the last one standing finishing
    // their lap alone rather than going out.
    setRunnerStopped(doc, a) {
      const r = findRunner(doc, a.runnerId, !!a.stoppedAt);
      if (!r) return;
      if (a.stoppedAt) {
        r.stoppedAt = a.stoppedAt;
        if (a.won) r.won = true; else delete r.won;
      } else { delete r.stoppedAt; delete r.won; }
    },

    // Undo of an arrival, from the racer's Undo bar: the leg is open again,
    // and whatever the press opened past it goes with it, which is the leg
    // after a checkpoint and the legs a skipped station joined it to. Up to
    // upTo and no further, so a leg somebody else has started since is kept.
    reopenLeg(doc, a) {
      const r = findRunner(doc, a.runnerId, false);
      const leg = r && findLeg(r, a.legIndex, false);
      if (!leg) return;
      if (!stillWas(leg.endTime, a.was)) return;
      delete leg.endTime; delete leg.skipped; delete leg.feelIn; delete leg.noTime;
      const upTo = Math.max(a.legIndex, +a.upTo || 0);
      r.legs = r.legs.filter(l => !(l.index > a.legIndex && l.index <= upTo));
    },

    // Undo of a send-off, which leaves a leg with nothing in it.
    removeLeg(doc, a) {
      const r = findRunner(doc, a.runnerId, false);
      if (!r || !r.legs) return;
      const i = r.legs.findIndex(l => l.index === a.legIndex);
      // Not a leg that has since been finished, and not one somebody else
      // started at a different time.
      if (i >= 0 && a.was != null && (r.legs[i].endTime || !stillWas(r.legs[i].startTime, a.was))) return;
      if (i >= 0) r.legs.splice(i, 1);
    }
  };

  // What a failed send means for a press that is already saved on the phone.
  //
  //   'wait'    worth waiting out: no signal, a server having a bad minute, a
  //             write that lost a race with somebody else's four times over.
  //             The press stays queued for as long as it takes.
  //   'signin'  the sign-in ran out. Nothing is wrong with the press; it goes
  //             the moment somebody signs in again.
  //   'refused' the server understood and said no: not on this race any more,
  //             no such race. Retrying on a timer will not change that, so it
  //             is shown as not saved, straight away, and kept so that it can
  //             be sent again by hand once whatever was wrong is put right.
  //   'unknown' anything else, which is counted and given up on after a few
  //             goes so that it cannot hold every later press behind it.
  //
  // This used to be two answers, and "not no-signal" meant the press was
  // thrown away with a three second toast: a 500, a reply cut off half way,
  // or a sign-in that expired at hour 20 each lost a check-in. Found in
  // review, 2026-11-12. Nothing that reaches here is thrown away now.
  function sendFailure(err) {
    if (!err) return 'unknown';
    if (err.offline) return 'wait';                     // fetch could not reach the network
    if (err.status == null && typeof navigator !== 'undefined' && navigator.onLine === false) return 'wait';
    const st = err.status;
    if (st === 401) return 'signin';
    if (st === 0 || st === 408 || st === 409 || st === 425 || st === 429 || (st >= 500 && st <= 599)) return 'wait';
    if (st >= 400 && st <= 499) return 'refused';
    return 'unknown';
  }
  function isTransient(err) { return sendFailure(err) === 'wait'; }

  const queueListeners = [];

  const queue = {
    all() {
      try {
        const raw = JSON.parse(localStorage.getItem(QUEUE_KEY) || '[]');
        return Array.isArray(raw) ? raw : [];
      } catch (e) { return []; }
    },

    save(list) {
      try { localStorage.setItem(QUEUE_KEY, JSON.stringify(list)); } catch (e) {}
      for (const fn of queueListeners) { try { fn(); } catch (e) {} }
    },

    onChange(fn) { queueListeners.push(fn); },

    // Entries still trying. Ones that gave up are counted separately, so a
    // single rejected write cannot make the banner claim the whole race is
    // unsynced.
    pending(path) {
      return queue.all().filter(e => !e.failed && (!path || e.path === path));
    },
    failed() { return queue.all().filter(e => e.failed); },

    // Entries that are waiting on something, as opposed to ones that are
    // simply on their way. Every press is stored before it is sent now, so
    // for the length of an ordinary round trip there is always one pending;
    // saying "Syncing 1 update" for that would flash a bar across the bottom
    // of the screen, and move the button, on every press of a normal day.
    // Held means a send has failed, or it was written with no signal or no
    // sign-in, or it has been sitting for longer than a round trip takes.
    held() {
      const now = Date.now();
      return queue.pending().filter(e => e.held || (e.tries || 0) > 0 || now - Date.parse(e.at) > 5000);
    },

    // Replay what has not landed yet on top of a freshly-read document, so a
    // page shows the queued check-in as done. Survives a reload, which matters:
    // a phone with no signal is a phone whose browser may drop the tab.
    newId() { return `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`; },

    // The entries of a batch that should actually be applied. A press that
    // was never sent, followed in the same batch by its own undo, is not
    // sent at all: sending it first and clearing it after would overwrite,
    // and then erase, a check-in the crew made for real in the meantime.
    // The undo still goes, and takes back only what this device wrote.
    live(batch) {
      const undone = new Set(batch.flatMap(e => e.undoes || []));
      return undone.size ? batch.filter(e => !undone.has(e.id)) : batch;
    },

    applyTo(path, doc) {
      for (const e of queue.live(queue.pending(path))) {
        try { queueOps[e.op] && queueOps[e.op](doc, e.args); } catch (err) {}
      }
      return doc;
    },

    discardFailed() {
      queue.save(queue.all().filter(e => !e.failed));
    },

    // Put the ones that gave up back in line, behind nothing: they are the
    // oldest presses there are. For when whatever refused them is fixed.
    retryFailed() {
      queue.save(queue.all().map(e => {
        if (!e.failed) return e;
        const { failed, error, ...rest } = e;
        return { ...rest, tries: 0, held: true };
      }));
      return queue.flush();
    },

    // Waiting on a person rather than on a signal: there is something to
    // send and nobody signed in to send it as.
    needsSignIn() { return queue.pending().length > 0 && !auth.cfg(); },

    // The one way race data gets written.
    //
    // The press goes into this phone's storage first, before anything is
    // asked of the network, and only comes out when the server has it. It
    // used to be sent first and stored only if the failure looked like no
    // signal, which left every other kind of failure, and a tab closed while
    // a send was in the air, with nothing to recover from.
    //
    // Resolves { queued: false } when it has landed, and { queued: true,
    // label } when it is on the phone and still to go, where label says why
    // in two or three words. Throws only when the server refused it, and
    // then the press is kept among the ones that could not be saved, where
    // it can be sent again or discarded.
    //
    // opts.id names the entry, so a later undo can point at it; opts.undoes
    // lists the entries this one takes back.
    async write(path, op, args, message, opts) {
      if (!queueOps[op]) throw new Error(`Unknown queue op "${op}"`);
      const o = opts || {};

      const entry = {
        id: o.id || queue.newId(),
        at: new Date().toISOString(),
        path, op, args, message, tries: 0
      };
      if (Array.isArray(o.undoes) && o.undoes.length) {
        entry.undoes = o.undoes.slice();
        // A press the server refused, now undone, is finished with: left
        // among the ones that could not be saved, "send again" would land a
        // check-in its racer took back.
        const gone = new Set(entry.undoes);
        const kept = queue.all().filter(e => !(e.failed && gone.has(e.id)));
        if (kept.length !== queue.all().length) queue.save(kept);
      }
      const offlineNow = typeof navigator !== 'undefined' && navigator.onLine === false;
      if (offlineNow || !auth.cfg()) entry.held = true;
      queue.save(queue.all().concat([entry]));

      if (!auth.cfg()) return { queued: true, label: 'Sign in again' };
      if (offlineNow) { queue.flush(); return { queued: true, label: 'No signal' }; }

      await queue.flush();
      const now = queue.all().find(e => e.id === entry.id);
      if (!now) return { queued: false };
      if (now.failed) {
        const err = new Error(now.error || 'The server refused it');
        err.kept = true;
        throw err;
      }
      return { queued: true, label: !auth.cfg() ? 'Sign in again'
        : (typeof navigator !== 'undefined' && navigator.onLine === false) ? 'No signal' : 'Not sent yet' };
    },

    // Send everything waiting, oldest first, one PUT per file. Safe to call
    // whenever: with nothing to do or no session it returns at once, and a
    // call that arrives while one is running joins it and is answered when a
    // further pass has taken whatever was added in the meantime, so a press
    // made during a send is never left for the half-minute timer.
    flush() {
      if (queue._flushing) { queue._again = true; return queue._flushing; }
      queue._flushing = (async () => {
        try {
          do {
            queue._again = false;
            await queue._pass();
          } while (queue._again);
        } finally {
          queue._flushing = null;
        }
      })();
      return queue._flushing;
    },

    async _pass() {
      const cfg = auth.cfg();
      if (!cfg) return;
      const list = queue.pending();
      if (!list.length) return;

      for (const path of [...new Set(list.map(e => e.path))]) {
        const batch = list.filter(e => e.path === path);
        const send = queue.live(batch);
        try {
          const done = new Set(batch.map(e => e.id));
          if (send.length) {
            const written = await gh.mutateJson(cfg, path, (doc) => {
              for (const e of send) queueOps[e.op](doc, e.args);
              doc.lastUpdated = new Date().toISOString();
              return doc;
            }, send.length === 1
                 ? send[0].message
                 : `${send[0].message} (+${send.length - 1} more queued)`);
            // What this device last saw of the file is now what it just
            // wrote. Without this the saved copy stayed as it was before the
            // press, the queue was empty because the press had landed, and a
            // phone that then lost signal showed the button as if it had
            // never been pressed.
            const m = /^races\/([^/]+)\/data\.json$/.exec(path);
            if (m && written) { try { lastSeen.save(m[1], 'data.json', JSON.stringify(written), { source: 'proxy' }); } catch (e) {} }
          }
          queue.save(queue.all().filter(e => !done.has(e.id)));
        } catch (err) {
          const why = sendFailure(err);
          // No signal, a server error, or the sign-in ran out: the batch is
          // left exactly as it is and goes on a later pass.
          if (why === 'wait' || why === 'signin') {
            const waiting = new Set(batch.map(e => e.id));
            queue.save(queue.all().map(e => waiting.has(e.id) ? { ...e, held: true } : e));
            return;
          }
          // Refused, which no timer will fix: shown as not saved now. Or
          // something unrecognised: counted, and given up on after a few
          // goes rather than blocking every later press behind it. Either
          // way the entry is kept, and can be sent again from the bar.
          const counted = new Set(batch.map(e => e.id));
          queue.save(queue.all().map(e => {
            if (!counted.has(e.id)) return e;
            const tries = (e.tries || 0) + 1;
            return { ...e, tries, held: true, failed: why === 'refused' || tries >= QUEUE_MAX_TRIES, error: err.message };
          }));
          return;
        }
      }
    }
  };

  // ---------- course helpers (loops vs. segments) ----------
  // Both course types expose a uniform per-leg accessor so render code
  // doesn't have to branch.
  //
  // A loop course may carry course.loopSegments, the aid-to-aid segments
  // of ONE lap. When present, the loop is modelled as that segment pattern
  // repeated loopCount times: total legs = loopCount × loopSegments.length.
  // When absent (or empty), each lap is a single leg, exactly as before.
  // Laps a timed race can hold, at most. Only a ceiling for the code that
  // needs a number; how many there are for a runner is legCountFor, which is
  // what they have run plus the one in front of them.
  const TIMED_MAX_LAPS = 999;

  const course = {
    type(cfg) { return cfg && cfg.courseType; },

    // Scored by time: as many laps as fit before the race ends, which is the
    // final cutoff. Loop courses only, since a timed race is laps. A backyard
    // is one of these too (see backyard below): no lap count, and a result
    // that is the laps run, with a bell in place of the horn.
    isTimed(cfg) { return !!(cfg && cfg.courseType === 'loops' && (cfg.format === 'timed' || cfg.format === 'backyard')); },
    isBackyard(cfg) { return !!(cfg && cfg.courseType === 'loops' && cfg.format === 'backyard'); },
    // When a timed race ends, in ms, or null. A backyard has no end on the
    // clock: it goes on until one runner is left.
    endsAt(cfg) {
      if (course.isBackyard(cfg)) return null;
      const start = cfg && cfg.startTime ? Date.parse(cfg.startTime) : NaN;
      const h = +(cfg && cfg.cutoffs && cfg.cutoffs.totalHours);
      return isFinite(start) && h > 0 ? tz.cutoffMs(start, h) : null;
    },

    // The loops of a loop course, each run `times` laps in a row before the
    // next, the whole pattern repeating: Loop A x6 then Loop B x1 is a 15-mile
    // out-and-back six times and a 10-mile one once, 100 miles a round. Each
    // loop can have its own aid stations and checkpoints (`segments`, aid to
    // aid within one lap), so laps of different loops can have different
    // numbers of legs. A course with one loop, or one described by
    // loopSegments, is a pattern of one, so every lap is the same lap, as it
    // always was.
    loopPattern(cfg) {
      const c = (cfg && cfg.course) || {};
      const segsOf = (l) => Array.isArray(l && l.segments) ? l.segments.filter(Boolean) : [];
      const listed = Array.isArray(c.loops)
        ? c.loops.filter(l => l && (+l.distanceMi > 0 || segsOf(l).length)) : [];
      if (listed.length) {
        return listed.map((l, i) => {
          const segments = segsOf(l);
          const id = /^[a-z0-9]{1,8}$/.test(String(l.id || '')) ? String(l.id) : null;
          const segMi = segments.reduce((a, s) => a + (s.distanceMi || 0), 0);
          const segGain = segments.some(s => s.elevationGainFt != null)
            ? segments.reduce((a, s) => a + (s.elevationGainFt || 0), 0) : null;
          return {
            name: String(l.name || '').trim() || 'Loop ' + String.fromCharCode(65 + i),
            distanceMi: segments.length ? +segMi.toFixed(3) : +l.distanceMi,
            elevationGainFt: segments.length ? segGain
              : (l.elevationGainFt != null && l.elevationGainFt !== '' ? +l.elevationGainFt : null),
            times: Math.max(1, Math.floor(+l.times || 1)),
            segments, id, index: i,
            // Its course file. The first loop's is the race's own course.gpx
            // unless it names another, which is every race from before loops
            // had files of their own.
            gpx: course.isCourseFile(l.gpx) ? l.gpx : (i === 0 ? 'course.gpx' : null)
          };
        });
      }
      return [{ name: null, distanceMi: course.loopDistance(cfg),
        elevationGainFt: c.loopElevationGainFt != null ? c.loopElevationGainFt : null, times: 1,
        segments: course.loopSegments(cfg), id: null, index: 0, gpx: 'course.gpx' }];
    },
    // The names a course file can have: the race's course.gpx, and one per
    // loop, course-<id>.gpx. The worker accepts these and nothing else.
    isCourseFile(name) { return /^course(-[a-z0-9]{1,8})?\.gpx$/.test(String(name || '')); },
    courseFileFor(id) { return id ? `course-${id}.gpx` : 'course.gpx'; },
    // Which loop a leg's lap is, as its place in the pattern (0 for Loop A).
    loopIndexOfLeg(cfg, index1) {
      const at = course.lapOfLeg(cfg, index1);
      return at ? at.loop.index : 0;
    },
    // One round of the pattern, a loop per lap.
    lapCycle(cfg) {
      const out = [];
      for (const l of course.loopPattern(cfg)) for (let k = 0; k < l.times; k++) out.push(l);
      return out;
    },
    // Which loop lap n (1-based) is.
    lapLoop(cfg, lap) {
      const cyc = course.lapCycle(cfg);
      return cyc.length ? cyc[(Math.max(1, lap) - 1) % cyc.length] : null;
    },
    // Miles at the end of lap n.
    lapsDistance(cfg, n) {
      const cyc = course.lapCycle(cfg);
      if (!cyc.length || !(n > 0)) return 0;
      const round = cyc.reduce((a, l) => a + l.distanceMi, 0);
      const whole = Math.floor(n / cyc.length);
      let mi = whole * round;
      for (let k = 0; k < n % cyc.length; k++) mi += cyc[k].distanceMi;
      return +mi.toFixed(3);
    },
    // Legs in the first n laps.
    legsThroughLap(cfg, n) {
      const cyc = course.lapCycle(cfg);
      if (!cyc.length || !(n > 0)) return 0;
      const per = (l) => l.segments.length || 1;
      const round = cyc.reduce((a, l) => a + per(l), 0);
      let legs = Math.floor(n / cyc.length) * round;
      for (let k = 0; k < n % cyc.length; k++) legs += per(cyc[k]);
      return legs;
    },
    // Which lap a leg is on, which loop that lap is, and where in it.
    lapOfLeg(cfg, index1) {
      const cyc = course.lapCycle(cfg);
      if (!cyc.length || !(index1 > 0)) return null;
      const per = (l) => l.segments.length || 1;
      const round = cyc.reduce((a, l) => a + per(l), 0);
      const r = Math.floor((index1 - 1) / round);
      let rem = (index1 - 1) % round, k = 0;
      while (rem >= per(cyc[k])) { rem -= per(cyc[k]); k++; }
      return { lap: r * cyc.length + k + 1, loop: cyc[k], segInLap: rem };
    },
    // More than one loop in the pattern.
    hasLoopPattern(cfg) { return course.loopPattern(cfg).length > 1 || course.loopPattern(cfg)[0].times > 1; },
    // Any loop with aid stations or checkpoints on it, which is what decides
    // whether a page draws laps as a grid or as rows of legs.
    hasLoopAid(cfg) {
      return !!(cfg && cfg.courseType === 'loops' && course.loopPattern(cfg).some(l => l.segments.length));
    },

    // A runner in a timed race is done when the crew says so (stoppedAt), or
    // when the race has ended and they are not out on a lap. A lap under way at
    // the horn is finished and counts; so is one stopped partway at an aid
    // station on the loop, which they go on from to finish the lap.
    runnerDone(cfg, runner, now) {
      if (!course.isTimed(cfg) || !runner) return false;
      if (runner.stoppedAt) return true;
      const end = course.endsAt(cfg);
      if (end == null || (now != null ? now : Date.now()) < end) return false;
      const legs = runner.legs || [];
      if (legs.some(l => l && l.startTime && !l.endTime)) return false;
      const last = legs.filter(l => l && l.endTime).reduce((m, l) => Math.max(m, l.index || 0), 0);
      // Never started is not finished: nothing ran, so there is no result.
      if (!last) return false;
      const def = course.legAt(cfg, last);
      return !def || def.lapEnd !== false;
    },
    // A racer who is out of a race to a finish: stopped by hand, with course
    // still ahead of them. The same record a timed race uses for "done for
    // the race" (stoppedAt), read the other way: there, stopping is the end of
    // a result; here it is a race not finished. Before this a racer who
    // dropped had no end at all: their clocks ran for days, the badge said
    // On Pace, and the send-off reminder went on asking after them.
    dropped(cfg, runner) {
      // In a backyard everybody but the winner ends this way, and it is
      // called Out on the pages: missed the bell, did not start, or stopped.
      if (course.isBackyard(cfg)) return !!(runner && runner.stoppedAt && !runner.won);
      if (!cfg || !runner || !runner.stoppedAt || course.isTimed(cfg)) return false;
      const total = course.legCount(cfg);
      return !(total > 0 && (runner.legs || []).filter(l => l && l.endTime).length >= total);
    },
    // Whether arriving at the end of leg i starts leg i + 1 in the same
    // instant: a checkpoint, with more course after it. Not at the end of a
    // lap once a timed race is over: the lap just finished counts, and going
    // straight through the pit used to open another that nobody was running,
    // which left the racer "on course" for good.
    passesThrough(cfg, i, nowMs) {
      const st = stationAt(cfg, i);
      if (!st || !st.checkpoint || !(i < course.legCount(cfg))) return false;
      if (course.isTimed(cfg)) {
        const end = course.endsAt(cfg), d = course.legAt(cfg, i);
        if (end != null && (nowMs != null ? nowMs : Date.now()) >= end && (!d || d.lapEnd !== false)) return false;
      }
      return true;
    },
    // How many legs this runner's race has. The course's own count, except in
    // a timed race: everything they have run, and the next one unless they
    // are done.
    legCountFor(cfg, runner, now) {
      if (!course.isTimed(cfg)) return course.legCount(cfg);
      const legs = ((runner && runner.legs) || []).filter(l => l && (l.startTime || l.endTime));
      const ran = legs.reduce((m, l) => Math.max(m, l.index || 0), 0);
      const open = legs.some(l => l.startTime && !l.endTime);
      if (course.runnerDone(cfg, runner, now)) return ran;
      return Math.min(course.legCount(cfg), open ? ran : ran + 1);
    },

    // Per-lap segment list for a loop course with one loop described by its
    // aid stations ([] otherwise). A pattern keeps each loop's on the loop.
    loopSegments(cfg) {
      return (cfg && cfg.course && cfg.course.loopSegments) || [];
    },
    // Legs per lap of the first loop: its segments, or 1 for a plain lap.
    legsPerLoop(cfg) {
      const first = course.loopPattern(cfg)[0];
      return (first && first.segments.length) || 1;
    },
    // Distance of one lap: sum of loop segments if present, else loopDistanceMi.
    loopDistance(cfg) {
      const segs = course.loopSegments(cfg);
      if (segs.length) return segs.reduce((a, s) => a + (s.distanceMi || 0), 0);
      const c = (cfg && cfg.course) || {};
      if (c.loopDistanceMi) return c.loopDistanceMi;
      const first = Array.isArray(c.loops) && c.loops.find(l => l && +l.distanceMi > 0);
      return first ? +first.distanceMi : 0;
    },

    legCount(cfg) {
      if (!cfg) return 0;
      if (cfg.courseType === 'loops') {
        const laps = course.isTimed(cfg) ? TIMED_MAX_LAPS : (cfg.course?.loopCount || 0);
        return course.legsThroughLap(cfg, laps);
      }
      if (cfg.courseType === 'segments') return (cfg.course?.segments || []).length;
      return 0;
    },

    // Returns the leg definition for a 1-based index, normalized:
    // { index, name, fromAid?, toAid?, distanceMi, elevationGainFt?,
    //   elevationLossFt?, arriveCutoffHours?, cumulativeMi, lap?, segInLap?,
    //   loopName?, lapEnd? }
    legAt(cfg, index1) {
      const i = index1 - 1;
      if (!cfg || i < 0) return null;
      if (cfg.courseType === 'loops') {
        const total = course.legCount(cfg);
        if (index1 > total) return null;
        const at = course.lapOfLeg(cfg, index1);
        if (!at) return null;
        const { lap, loop, segInLap } = at;
        const isLastOfRace = index1 === total;
        const named = course.hasLoopPattern(cfg) && loop.name;
        const cutoff = isLastOfRace && !course.isTimed(cfg) ? (cfg.cutoffs?.totalHours || null) : null;
        const segs = loop.segments;
        if (segs.length) {
          const s = segs[segInLap];
          let cumInLap = 0;
          for (let k = 0; k <= segInLap; k++) cumInLap += (segs[k]?.distanceMi || 0);
          return {
            index: index1,
            name: `Lap ${lap}${named ? ' · ' + loop.name : ''} · ${s.name || `${s.fromAid || '?'} → ${s.toAid || '?'}`}`,
            loopName: named ? loop.name : null,
            fromAid: s.fromAid,
            toAid: s.toAid,
            distanceMi: s.distanceMi || 0,
            elevationGainFt: s.elevationGainFt ?? null,
            elevationLossFt: s.elevationLossFt ?? null,
            arriveCutoffHours: cutoff,
            crewAccess: s.crewAccess !== false,
            crewNote: s.crewNote || null,
            pacerEligible: !!s.pacerEligible,
            dropBag: !!s.dropBag,
            checkpoint: !!s.checkpoint,
            cumulativeMi: +(course.lapsDistance(cfg, lap - 1) + cumInLap).toFixed(2),
            lap, segInLap, lapEnd: segInLap === segs.length - 1
          };
        }
        return {
          index: index1,
          name: named ? `Lap ${lap} · ${loop.name}` : `Lap ${lap}`,
          loopName: named ? loop.name : null,
          distanceMi: loop.distanceMi || 0,
          elevationGainFt: loop.elevationGainFt || null,
          elevationLossFt: loop.elevationGainFt || null, // loop ends where it starts
          arriveCutoffHours: cutoff,
          cumulativeMi: course.lapsDistance(cfg, lap),
          lap, segInLap: 0, lapEnd: true
        };
      }
      if (cfg.courseType === 'segments') {
        const segs = cfg.course?.segments || [];
        const s = segs[i];
        if (!s) return null;
        let cum = 0;
        for (let k = 0; k <= i; k++) cum += (segs[k]?.distanceMi || 0);
        return {
          index: index1,
          name: s.name || `${s.fromAid || '?'} → ${s.toAid || '?'}`,
          fromAid: s.fromAid,
          toAid: s.toAid,
          distanceMi: s.distanceMi || 0,
          elevationGainFt: s.elevationGainFt ?? null,
          elevationLossFt: s.elevationLossFt ?? null,
          arriveCutoffHours: s.arriveCutoffHours ?? null,
          // What the destination station offers. legAt rebuilds a leg from an
          // explicit field list rather than spreading the segment, so anything
          // added to a segment has to be named here or it never reaches a page.
          crewAccess: s.crewAccess !== false,
          crewNote: s.crewNote || null,
          pacerEligible: !!s.pacerEligible,
          dropBag: !!s.dropBag,
          checkpoint: !!s.checkpoint,
          cumulativeMi: cum
        };
      }
      return null;
    },

    // The legs a page lists for one runner: the course's, or in a timed race
    // the ones they have run and the next.
    legsFor(cfg, runner) {
      const n = course.legCountFor(cfg, runner);
      const out = [];
      for (let i = 1; i <= n; i++) out.push(course.legAt(cfg, i));
      return out;
    },

    legs(cfg) {
      // A timed race has no list of legs ahead of time; its pages list the
      // runner's own, through legCountFor.
      const n = course.isTimed(cfg) ? 0 : course.legCount(cfg);
      const out = [];
      for (let i = 1; i <= n; i++) out.push(course.legAt(cfg, i));
      return out;
    },

    totalDistanceMi(cfg) {
      if (!cfg) return 0;
      if (cfg.courseType === 'loops') {
        // A timed race has no distance until it is run: the distance is the result.
        if (course.isTimed(cfg)) return 0;
        if (course.loopSegments(cfg).length) return (cfg.course?.loopCount || 0) * course.loopDistance(cfg);
        return course.lapsDistance(cfg, cfg.course?.loopCount || 0);
      }
      if (cfg.courseType === 'segments') {
        return (cfg.course?.segments || []).reduce((a, s) => a + (s.distanceMi || 0), 0);
      }
      return 0;
    },

    // Derive [{name, mileage}] aid stations from consecutive fromAid/toAid
    // pairs. For segments this is the whole course; for loops it's one lap.
    aidStations(cfg) {
      if (!cfg) return [];
      let segs = [];
      if (cfg.courseType === 'segments') segs = cfg.course?.segments || [];
      else if (cfg.courseType === 'loops') segs = course.loopSegments(cfg);
      if (!segs.length) return [];
      // Each station carries what it offers, taken from the segment that
      // arrives at it, so this and segmentsFromAidStations are proper inverses.
      // An editor that reads one and writes the other used to lose every
      // setting on the way through.
      //
      // The start is the exception: nothing arrives at it, so it has no segment
      // to hang anything on and keeps its own. Without this you could tick a
      // drop bag at the start, watch it tick, and find it gone on the next
      // load, which is worse than not offering it.
      const out = [{ ...course.startAid(cfg), name: segs[0].fromAid || 'Start', mileage: 0 }];
      let cum = 0;
      for (const s of segs) {
        cum += (s.distanceMi || 0);
        out.push({
          name: s.toAid || `Aid ${out.length}`,
          mileage: +cum.toFixed(2),
          crewAccess: s.crewAccess !== false,
          crewNote: s.crewNote || null,
          pacerEligible: !!s.pacerEligible,
          dropBag: !!s.dropBag,
          checkpoint: !!s.checkpoint
        });
      }
      return out;
    },

    // What the start offers. A checkpoint is not among them: a checkpoint is a
    // place you are timed through, and nobody passes the start.
    startAid(cfg) {
      const a = (cfg && cfg.course && cfg.course.startAid) || {};
      return {
        crewAccess: a.crewAccess !== false,
        crewNote: a.crewNote || null,
        pacerEligible: !!a.pacerEligible,
        dropBag: !!a.dropBag,
        checkpoint: false
      };
    },

    // The inverse of startAid: an editor row in, the stored shape out.
    startAidFrom(row) {
      row = row || {};
      return {
        crewAccess: row.crewAccess !== false,
        crewNote: (row.crewNote || '').trim() || null,
        pacerEligible: !!row.pacerEligible,
        dropBag: !!row.dropBag
      };
    },

    // Anything about the start worth telling a crew, or nothing.
    startAidTags(cfg) {
      const a = course.startAid(cfg);
      return (!a.crewAccess || a.crewNote || a.pacerEligible || a.dropBag) ? a : null;
    },

    // Rebuild segments[] from an aid-station list [{name, mileage, arriveCutoffHours?}].
    // The start aid contributes only its name to seg[0].fromAid; downstream aids
    // become toAid for the segment and fromAid for the next.
    segmentsFromAidStations(aids, prevSegments) {
      const out = [];
      for (let i = 0; i < aids.length - 1; i++) {
        const from = aids[i], to = aids[i + 1];
        const dist = +(to.mileage - from.mileage).toFixed(2);
        // Elevation is a fact about a stretch of ground, so it survives anything
        // that leaves that stretch alone. Matching on the names meant renaming a
        // station threw away the climb on both sides of it; matching on the
        // distance keeps it through a rename and still drops it when a station
        // is inserted, moved, or remeasured, which is when it really is stale.
        const prev = (prevSegments && prevSegments[i]) || {};
        const matched = prev.distanceMi != null && Math.abs(prev.distanceMi - dist) < 0.005;
        out.push({
          name: `${from.name} → ${to.name}`,
          fromAid: from.name,
          toAid: to.name,
          distanceMi: dist,
          elevationGainFt: matched ? (prev.elevationGainFt ?? null) : null,
          elevationLossFt: matched ? (prev.elevationLossFt ?? null) : null,
          arriveCutoffHours: to.arriveCutoffHours ?? null,
          // What the aid station at the far end of this segment offers. These
          // describe the destination, not the running, which is why they ride
          // on the segment that arrives there rather than the one that leaves.
          crewAccess: to.crewAccess !== false,
          crewNote: to.crewNote || null,
          pacerEligible: !!to.pacerEligible,
          dropBag: !!to.dropBag,
          checkpoint: !!to.checkpoint
        });
      }
      return out;
    },

    // Fill each segment's climb from a course GPX.
    //
    // Two rules, in this order. A number already on the segment is never
    // touched: that is somebody typing the race's published climb, and a
    // published figure beats arithmetic over a trace every time. And where an
    // official total is given, the trace only decides which segments are the
    // steep ones while that total sets the scale, so the parts still sum to
    // the number on the race's own website.
    //
    // Without a GPX there is no shape to go on, so an official total is spread
    // by distance. That makes the total right and the split a guess, which is
    // the correct trade: the total is the number people quote.
    fillSegmentElevation(segments, gpxPts, officialGainFt) {
      const segs = segments || [];
      if (!segs.length) return segs;
      const havePts = !!(gpxPts && gpxPts.length > 8);
      const official = (officialGainFt != null && isFinite(officialGainFt) && officialGainFt > 0)
        ? officialGainFt : null;
      if (!havePts && official === null) return segs;

      // Derive a gain/loss for every segment that has not been given one.
      const derived = [];
      let cum = 0;
      for (const s of segs) {
        const from = cum;
        cum += (s.distanceMi || 0);
        if (s.elevationGainFt != null) { derived.push(null); continue; }
        derived.push(havePts
          ? gpx.elevationBetween(gpxPts, from, cum)
          : { gainFt: (s.distanceMi || 0), lossFt: (s.distanceMi || 0) });  // shapeless: weight by distance
      }

      let k = 1;
      if (official !== null) {
        const fixed = segs.reduce((n, s) => n + (s.elevationGainFt || 0), 0);
        const loose = derived.reduce((n, d) => n + (d ? d.gainFt : 0), 0);
        k = loose > 0 ? Math.max(0, official - fixed) / loose : 0;
      }

      segs.forEach((s, i) => {
        const d = derived[i];
        if (!d) return;
        s.elevationGainFt = Math.round(d.gainFt * k);
        s.elevationLossFt = Math.round(d.lossFt * k);
      });
      return segs;
    }
  };

  // What waits at the end of a leg. A checkpoint is a timing point with no aid:
  // it is reached, not worked, so it takes one press instead of in and out.
  function stationAt(cfg, legIndex) {
    const def = course.legAt(cfg, legIndex);
    if (!def) return null;
    return {
      name: def.toAid || null,
      checkpoint: !!def.checkpoint,
      crewAccess: def.crewAccess !== false,
      crewNote: def.crewNote || null,
      pacerEligible: !!def.pacerEligible,
      dropBag: !!def.dropBag
    };
  }

  // ---------- fuel metrics ----------
  // What a race tracks per leg. Calories, fluid and sodium are the default, but
  // they are only a default: a race can add carbs or drop one it never fills
  // in. Everything downstream, the pit inputs, the leg log columns, the charts
  // and the print report, reads this list rather than naming the three.
  //
  // Races written before this existed carry targets.caloriesPerHour and its
  // siblings and no fuelMetrics, so the default list is derived from those and
  // nothing has to be migrated.
  // A target is a positive number or it is not a target. Blank, zero, a string
  // that is not a number: all mean "no goal set", which reads differently from
  // a goal of zero and is the only sense any of the callers want.
  function num(v) {
    if (v == null || v === '') return null;
    const n = +v;
    return (Number.isFinite(n) && n > 0) ? n : null;
  }

  const DEFAULT_FUEL = [
    { key: 'calories', label: 'Calories', unit: 'cal', short: 'Cal',   decimals: 0, step: 10 },
    { key: 'fluidOz',  label: 'Fluid',    unit: 'oz',  short: 'Fluid', decimals: 1, step: 1 },
    { key: 'sodiumMg', label: 'Sodium',   unit: 'mg',  short: 'Na',    decimals: 0, step: 50 }
  ];

  // ---------- how the racer is feeling ----------
  // Asked on the racer screen in the seconds after a press, while the Undo is
  // still up: three faces, one tap. Kept on the leg, beside the times it
  // belongs to: feelOut for leaving the aid station that starts the leg,
  // feelIn for arriving at the one that ends it. Shown on the race page and
  // the pit board, small, next to those times.
  const feel = {
    KEYS: ['good', 'ok', 'rough'],
    LABEL: { good: 'Feeling good', ok: 'Getting by', rough: 'Rough' },
    COLOR: { good: '#5cbf3a', ok: '#f2c200', rough: '#e5322d' },
    valid(v) { return feel.KEYS.includes(v); },
    // A face, drawn rather than an emoji so it looks the same on every phone.
    svg(v, size) {
      if (!feel.valid(v)) return '';
      const mouth = { good: 'M7 13.5 Q12 18.5 17 13.5', ok: 'M7.5 15 L16.5 15', rough: 'M7 16.5 Q12 11.5 17 16.5' }[v];
      const px = size || 16;
      return `<svg class="feel-face feel-${v}" viewBox="0 0 24 24" width="${px}" height="${px}" role="img" aria-label="${feel.LABEL[v]}">` +
        `<title>${feel.LABEL[v]}</title><circle cx="12" cy="12" r="11" fill="${feel.COLOR[v]}"/>` +
        `<ellipse cx="8.5" cy="9" rx="1.4" ry="1.8" fill="#14181d"/><ellipse cx="15.5" cy="9" rx="1.4" ry="1.8" fill="#14181d"/>` +
        `<path d="${mouth}" fill="none" stroke="#14181d" stroke-width="1.8" stroke-linecap="round"/></svg>`;
    },
    // "out 🙂 in 😐" for a leg, or nothing when neither was answered.
    pair(leg) {
      if (!leg) return '';
      const bits = [];
      if (feel.valid(leg.feelOut)) bits.push(`<span class="feel-tag" title="Leaving: ${feel.LABEL[leg.feelOut]}">out ${feel.svg(leg.feelOut, 14)}</span>`);
      if (feel.valid(leg.feelIn)) bits.push(`<span class="feel-tag" title="Arriving: ${feel.LABEL[leg.feelIn]}">in ${feel.svg(leg.feelIn, 14)}</span>`);
      return bits.join(' ');
    }
  };

  // ---------- backyard ultras ----------
  // A lap every hour, on the hour (or whatever interval the race sets), until
  // one runner is left. Every lap starts on the bell, whatever the runner is
  // doing; a lap not finished by the next bell is out, and so is a runner who
  // does not leave on a bell. The result is laps completed, and the winner is
  // the last one standing, who has to finish a lap alone.
  //
  // Stored like any timed loop race (format 'backyard'), with cfg.backyard:
  //   intervalMin  minutes between bells, 60 unless said otherwise
  //   autoStart    false to have the crew send each lap off by hand; otherwise
  //                a runner back in time is sent off on the bell by itself
  // A runner who is out carries stoppedAt (the bell they missed, or when they
  // stopped); the winner carries stoppedAt and won.
  //
  // Lap n starts on bell n - 1 and is due back by bell n. Bell 0 is the start.
  const backyard = {
    intervalMs(cfg) {
      const m = +(cfg && cfg.backyard && cfg.backyard.intervalMin);
      return (m >= 1 && m <= 1440 ? Math.round(m) : 60) * 60000;
    },
    autoStart(cfg) { return !(cfg && cfg.backyard && cfg.backyard.autoStart === false); },
    startMs(cfg) { const s = cfg && cfg.startTime ? Date.parse(cfg.startTime) : NaN; return isFinite(s) ? s : null; },
    bell(cfg, k) {
      const s = backyard.startMs(cfg);
      return s == null ? null : s + Math.max(0, k) * backyard.intervalMs(cfg);
    },
    // The next bell after `now`: { k, at }. Before the start that is the start.
    next(cfg, now) {
      const s = backyard.startMs(cfg);
      if (s == null) return null;
      const t = now != null ? now : Date.now();
      const k = t < s ? 0 : Math.floor((t - s) / backyard.intervalMs(cfg)) + 1;
      return { k, at: backyard.bell(cfg, k) };
    },
    lapOf(cfg, i) { const d = course.legAt(cfg, i); return (d && d.lap) || i; },
    // The first leg of lap n, which is the one a bell sends off.
    firstLeg(cfg, lap) {
      let i = 1;
      while (i < 100000) { const d = course.legAt(cfg, i); if (!d || (d.lap || i) >= lap) break; i++; }
      return i;
    },
    isLapEnd(cfg, i) { const d = course.legAt(cfg, i); return !d || d.lapEnd !== false; },

    // Where a runner stands against the bells. lapsDone counts laps finished,
    // whenever they were finished; the pages decide what to offer from:
    //   onLap    the lap under way, if any
    //   overdue  on a lap whose bell has rung: back in time, or out?
    //   waiting  back from a lap, the bell has rung, and nobody sent them off
    //   due      the bell the next thing is measured against
    state(cfg, runner, now) {
      const t = now != null ? now : Date.now();
      const legs = ((runner && runner.legs) || []).filter(l => l && (l.startTime || l.endTime)).sort((a, b) => a.index - b.index);
      const out = !!(runner && runner.stoppedAt && !runner.won), won = !!(runner && runner.won);
      let lapsDone = 0, lastLapEnd = null;
      for (const l of legs) if (l.endTime && backyard.isLapEnd(cfg, l.index)) { lapsDone++; lastLapEnd = l; }
      const open = legs.find(l => l.startTime && !l.endTime) || null;
      const furthest = legs.length ? legs[legs.length - 1] : null;
      // On a lap: a leg open, or in an aid station inside the lap.
      const midLap = !open && furthest && furthest.endTime && !backyard.isLapEnd(cfg, furthest.index);
      const onLap = (open || midLap) ? backyard.lapOf(cfg, (open || furthest).index) : null;
      const st = { lapsDone, out, won, onLap, overdue: null, waiting: null, due: null,
        next: backyard.next(cfg, t) };
      if (out || won) return st;
      if (onLap) {
        const due = backyard.bell(cfg, onLap);
        st.due = due;
        if (due != null && t >= due) st.overdue = { lap: onLap, due };
        return st;
      }
      // Back from lap n (or not started, n = 0): the next lap goes on bell n.
      const bellAt = backyard.bell(cfg, lapsDone);
      st.due = bellAt;
      if (bellAt != null && t >= bellAt) st.waiting = { lap: lapsDone + 1, bell: bellAt, leg: backyard.firstLeg(cfg, lapsDone + 1) };
      return st;
    },

    // The runner as the bells have it: with auto send-off on, a runner who
    // was back by a bell left on it, written or not. The pages write the
    // send-off down as the bell rings and the worker does as a backstop
    // (backyard.dueStarts), but what everybody sees cannot wait for either:
    // this is applied wherever the race is worked out (compute).
    view(cfg, runner, now) {
      if (!course.isBackyard(cfg) || !runner || runner.stoppedAt || !backyard.autoStart(cfg)) return runner;
      const add = backyard.dueStarts(cfg, runner, now);
      if (!add) return runner;
      const legs = (runner.legs || []).map(l => ({ ...l }));
      const have = legs.find(l => l.index === add.leg);
      if (have) have.startTime = add.startTime;
      else { legs.push({ index: add.leg, startTime: add.startTime }); legs.sort((a, b) => a.index - b.index); }
      return { ...runner, legs };
    },
    // The send-off a bell owes this runner and nobody has written yet:
    // { leg, startTime } or null. Only one: if they were not back by the bell
    // after that, nothing more is assumed and the crew is asked.
    dueStarts(cfg, runner, now) {
      if (!course.isBackyard(cfg) || !runner || runner.stoppedAt || !backyard.autoStart(cfg)) return null;
      const st = backyard.state(cfg, runner, now);
      if (!st.waiting) return null;
      const lastLap = st.lapsDone;
      // Back in time: the lap before ended on or before the bell. Lap 0 is
      // the start, which everybody is at.
      if (lastLap > 0) {
        const legs = (runner.legs || []);
        const end = legs.filter(l => l && l.endTime && backyard.isLapEnd(cfg, l.index))
          .map(l => Date.parse(l.endTime)).sort((a, b) => b - a)[0];
        if (!(end <= st.waiting.bell)) return null;
      }
      return { leg: st.waiting.leg, startTime: new Date(st.waiting.bell).toISOString() };
    },

    // What "Back in time: send off" writes, for a runner whose lap bell has
    // rung with no check-in: the lap ended by the bell (when exactly, nobody
    // recorded, so it is marked noTime and shows as "by the bell"), any
    // station inside the lap gone by with no check-in, and the next lap off
    // on that bell. { legs } in the shape setLegTimes takes.
    backInTime(cfg, runner, now) {
      const st = backyard.state(cfg, runner, now);
      if (!st.overdue) return null;
      const bellIso = new Date(st.overdue.due).toISOString();
      const legs = ((runner && runner.legs) || []).filter(Boolean);
      const open = legs.find(l => l.startTime && !l.endTime);
      const from = open ? open.index : (legs.filter(l => l.endTime).reduce((m, l) => Math.max(m, l.index), 0) + 1);
      let to = from;
      while (!backyard.isLapEnd(cfg, to) && to < from + 1000) to++;
      const fromLeg = legs.find(l => l.index === from);
      const out = (to > from && fromLeg && fromLeg.startTime)
        ? skip.legs(cfg, from, to - from, fromLeg.startTime, bellIso)
        : { [from]: { endTime: bellIso } };
      out[to] = { ...(out[to] || {}), endTime: bellIso, noTime: true };
      out[to + 1] = { ...(out[to + 1] || {}), startTime: bellIso };
      return { legs: out };
    },

    // How long until a moment, as a person reads a countdown: 12:04, 1:02:30.
    countdown(ms) {
      const s = Math.max(0, Math.ceil(ms / 1000));
      const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), x = s % 60;
      return h ? `${h}:${String(m).padStart(2, '0')}:${String(x).padStart(2, '0')}` : `${m}:${String(x).padStart(2, '0')}`;
    }
  };

  // ---------- a racer's goal ----------
  // Each racer may have one, on their own entry in the roster, because two
  // people on the same course are rarely after the same thing. In a race to a
  // finish it is a time, kept as hours from the start the way the cutoffs
  // are ({ hours }); in a timed race it is how far, a distance in miles or a
  // number of laps ({ distanceMi } or { laps }). The race page holds the
  // projection against it the way it does against the cutoff: on pace, tight
  // inside the last 2.5%, off pace beyond.
  const goal = {
    // The goal that applies to this race, or null. One of the other kind, left
    // from before the race changed format, is kept but not used.
    of(cfg, runner) {
      const g = runner && runner.goal;
      if (!g || typeof g !== 'object') return null;
      if (course.isTimed(cfg)) {
        if (+g.laps > 0) return { laps: Math.round(+g.laps), mi: course.lapsDistance(cfg, Math.round(+g.laps)) };
        if (+g.distanceMi > 0) return { mi: +g.distanceMi };
        return null;
      }
      return +g.hours > 0 ? { hours: +g.hours } : null;
    },
    // What a person types in the box: "24:00", "23:30", "23h 30m" or "24" in a
    // race to a finish; "100", "100 mi", "160 km" or "7 laps" in a timed one,
    // a bare number in the race's own unit. { goal } (null for an empty box),
    // or { error } saying what was expected.
    parse(text, cfg) {
      const t = String(text == null ? '' : text).trim().toLowerCase();
      if (!t) return { goal: null };
      if (course.isTimed(cfg)) {
        const m = t.match(/^(\d+(?:\.\d+)?)\s*(mi|miles?|km|kms?|kilometers?|kilometres?|k|laps?|loops?)?$/);
        if (!m || !(+m[1] > 0)) return { error: 'a distance like 100 mi, or a number of laps like 7 laps' };
        const unit = m[2] || units.of(cfg).distance;
        if (/^(lap|loop)/.test(unit)) {
          const n = +m[1];
          if (n !== Math.round(n) || n > 999) return { error: 'a whole number of laps' };
          return { goal: { laps: n } };
        }
        const mi = /^k/.test(unit) ? +m[1] / KM_PER_MI : +m[1];
        return mi > 5000 ? { error: 'a distance under 5,000 mi' } : { goal: { distanceMi: Math.round(mi * 1000) / 1000 } };
      }
      const m = t.match(/^(\d{1,3})(?::(\d{2})|\s*h(?:ours?|rs?)?\s*(?:(\d{1,2})\s*m(?:in(?:utes?)?)?)?)?$/) ||
                t.match(/^(\d{1,3}\.\d+)$/);
      if (!m) return { error: 'a finish time like 24:00 or 23:30' };
      const mins = +(m[2] || m[3] || 0);
      if (mins > 59) return { error: 'a finish time like 24:00 or 23:30' };
      const hours = +m[1] + mins / 60;
      if (!(hours > 0) || hours > 1000) return { error: 'a finish time like 24:00 or 23:30' };
      return { goal: { hours: Math.round(hours * 10000) / 10000 } };
    },
    // How a goal reads, in the box and on the page: "24:00", "100 mi", "7 laps".
    text(g, cfg) {
      if (!g) return '';
      if (+g.laps > 0) return `${Math.round(+g.laps)} lap${Math.round(+g.laps) === 1 ? '' : 's'}`;
      if (+g.distanceMi > 0 || +g.mi > 0) {
        const v = units.distanceVal(+g.distanceMi || +g.mi, cfg);
        return `${Math.round(v * 10) / 10} ${units.of(cfg).distance}`;
      }
      if (+g.hours > 0) {
        const m = Math.round(+g.hours * 60);
        return `${Math.floor(m / 60)}:${String(m % 60).padStart(2, '0')}`;
      }
      return '';
    },
    // What the box is asking for, in this race.
    placeholder(cfg) { return course.isTimed(cfg) ? `100 ${units.of(cfg).distance} or 7 laps` : '24:00'; }
  };

  // ---------- a station gone by with no check-in ----------
  // The racer leaves the phone at the pit, runs out to the turnaround and back,
  // and picks it up again, where the next thing to press is the turnaround.
  // Pressed, that reads as a long leg out and a one-second leg back. Skipped,
  // from the Undo bar, it reads as what it was: one stretch of running from
  // the last check-in to this one, with the station in between missed.
  //
  // The time is still shared out across the legs, so every average, chart and
  // projection built on per-leg times keeps working, but by the course rather
  // than a clock: by distance, with each 1,000 ft of climb counted as another
  // mile, the way a trail runner plans. The leg that ends at the missed
  // station carries skipped: true, which says its end, and the next leg's
  // start, are that estimate. The pages show the stretch as one time.
  // ---------- one racer's laps onto another ----------
  // For somebody who ran the whole way beside a racer who was tracked, and was
  // not tracked themselves: a pacer, a friend, a second entrant whose crew did
  // not know it was a manual tracker until a lap in. The times and nothing
  // else. What was eaten and drunk, the notes and the gear belong to whoever
  // they were logged for, and stay there. Their own record is replaced, so
  // copying again later brings them up to date.
  const laps = {
    TIMING: ['index', 'startTime', 'endTime', 'skipped'],
    copy(from, to) {
      const legs = ((from && from.legs) || []).map(l =>
        Object.fromEntries(laps.TIMING.filter(k => l[k] !== undefined).map(k => [k, l[k]])));
      const out = { ...(to || {}), legs };
      if (from && from.stoppedAt) out.stoppedAt = from.stoppedAt; else delete out.stoppedAt;
      return out;
    }
  };

  // ---------- correcting legs from a file, after a race ----------
  // A racer's watch knows when they reached each aid station even where
  // nobody pressed anything: a check-in missed in the night, one pressed an
  // hour late. After the race the crew can put the real times in from a CSV
  // of just the legs that were wrong. Arrived is the end of that leg (the
  // check-in at its station); Left is the start of the next (the send-off).
  // The template is the racer's legs as logged, in the race's own clock, so
  // fixing it is editing the rows that are wrong and deleting the rest.
  const legFix = {
    _wall(ms, cfg) {
      const p = tz.parts(ms, cfg), z = (n) => String(n).padStart(2, '0');
      const plain = `${p.y}-${z(p.mo)}-${z(p.d)} ${z(p.h)}:${z(p.mi)}:${z(p.s)}`;
      // The hour that happens twice when the clocks go back. Written plainly,
      // 01:30 on that night reads back as whichever of the two the zone
      // gives first, and a leg run in the second one lost an hour. So a time
      // that does not survive the round trip carries its offset, which
      // time() reads as the instant it is.
      const back = tz.wallToMs(p.y, p.mo, p.d, p.h, p.mi, cfg) + (p.s || 0) * 1000;
      if (Math.abs(back - Math.floor(ms / 1000) * 1000) < 1000) return plain;
      const off = Math.round((Date.UTC(p.y, p.mo - 1, p.d, p.h, p.mi, p.s || 0) - Math.floor(ms / 1000) * 1000) / 60000);
      const sign = off < 0 ? '-' : '+', a = Math.abs(off);
      return `${p.y}-${z(p.mo)}-${z(p.d)}T${z(p.h)}:${z(p.mi)}:${z(p.s)}${sign}${z(Math.floor(a / 60))}:${z(a % 60)}`;
    },
    _cell(v) { const t = String(v == null ? '' : v); return /[",\n]/.test(t) ? '"' + t.replace(/"/g, '""') + '"' : t; },
    template(cfg, runner) {
      const legs = new Map(((runner && runner.legs) || []).filter(l => l).map(l => [l.index, l]));
      const n = course.isTimed(cfg) ? Math.max(0, ...legs.keys()) : course.legCount(cfg);
      const rows = [['Leg', 'Aid station', 'Mile', 'Arrived', 'Left']];
      let mi = 0;
      for (let i = 1; i <= n; i++) {
        const def = course.legAt(cfg, i) || {};
        mi += +def.distanceMi || 0;
        const st = stationAt(cfg, i);
        const end = legs.get(i) && legs.get(i).endTime, next = legs.get(i + 1) && legs.get(i + 1).startTime;
        rows.push([i, (st && st.name) || (i === n ? 'Finish' : `Leg ${i}`),
          Math.round(units.distanceVal(mi, cfg) * 10) / 10,
          end ? legFix._wall(Date.parse(end), cfg) : '', next ? legFix._wall(Date.parse(next), cfg) : '']);
      }
      return rows.map(r => r.map(legFix._cell).join(',')).join('\n') + '\n';
    },
    _rows(text) {
      const out = []; let row = [], cell = '', q = false;
      const t = String(text || '').replace(/^﻿/, '');
      for (let i = 0; i < t.length; i++) {
        const c = t[i];
        if (q) { if (c === '"') { if (t[i + 1] === '"') { cell += '"'; i++; } else q = false; } else cell += c; continue; }
        if (c === '"') q = true;
        else if (c === ',' || c === '\t') { row.push(cell); cell = ''; }
        else if (c === '\n' || c === '\r') { if (c === '\r' && t[i + 1] === '\n') i++; row.push(cell); out.push(row); row = []; cell = ''; }
        else cell += c;
      }
      if (cell || row.length) { row.push(cell); out.push(row); }
      return out.filter(r => r.some(x => String(x).trim()));
    },
    // A time as a spreadsheet or a person writes one, on the race's clock:
    // 2026-10-25 01:00:06, 2026-10-25T01:00:06-05:00, Sun 1:00:06 AM. A
    // weekday alone is the first such day from the start. Null for blank,
    // NaN for something that is not a time.
    time(v, cfg) {
      const s = String(v == null ? '' : v).trim();
      if (!s) return null;
      if (/[zZ]|[+-]\d\d:?\d\d$/.test(s) && /T|\d \d/.test(s)) { const ms = Date.parse(s.replace(' ', 'T')); return isNaN(ms) ? NaN : ms; }
      let m = /^(\d{4})-(\d{1,2})-(\d{1,2})[ T](\d{1,2}):(\d{2})(?::(\d{2}))?\s*([ap]\.?m\.?)?$/i.exec(s);
      let y, mo, d, h, mi, sec, ap;
      if (m) [, y, mo, d, h, mi, sec, ap] = m;
      else {
        m = /^(sun|mon|tue|wed|thu|fri|sat)[a-z]*\.?,?\s+(\d{1,2}):(\d{2})(?::(\d{2}))?\s*([ap]\.?m\.?)?$/i.exec(s);
        if (!m || !cfg || !cfg.startTime) return NaN;
        const want = m[1].slice(0, 3).toLowerCase();
        const start = Date.parse(cfg.startTime), p0 = tz.parts(start, cfg);
        let day = null;
        for (let k = 0; k < 14 && !day; k++) {
          const p = tz.parts(tz.wallToMs(p0.y, p0.mo, p0.d + k, 12, 0, cfg), cfg);
          if (p.wd.slice(0, 3).toLowerCase() === want) day = p;
        }
        [y, mo, d] = [day.y, day.mo, day.d]; [h, mi, sec, ap] = [m[2], m[3], m[4], m[5]];
      }
      h = +h; mi = +mi; sec = +(sec || 0);
      if (ap) { if (h < 1 || h > 12) return NaN; h = (h % 12) + (/^p/i.test(ap) ? 12 : 0); }
      if (h > 23 || mi > 59 || sec > 59) return NaN;
      // A month 13 or a 30th of February is a typo, not a date a little
      // further on: the zone arithmetic would otherwise roll it forward and
      // put a leg weeks away without a word.
      if (+mo < 1 || +mo > 12 || +d < 1 || +d > new Date(Date.UTC(+y, +mo, 0)).getUTCDate()) return NaN;
      return tz.wallToMs(+y, +mo, +d, h, mi, cfg) + sec * 1000;
    },
    // { fixes: [{ leg, arrived, left }], errors: [string] } from the file.
    parse(text, cfg) {
      const rows = legFix._rows(text);
      if (!rows.length) return { fixes: [], errors: ['The file is empty.'] };
      const head = rows[0].map(h => String(h).trim().toLowerCase());
      const col = (re, not) => head.findIndex(h => re.test(h) && !(not && not.test(h)));
      const iLeg = col(/^(leg|#|leg #|leg number)\b/);
      const iIn = col(/arriv|^in\b|check.?in|^end/, /crew logged/);
      const iOut = col(/^left|^out\b|depart|send.?off|^start/, /crew logged/);
      const iFix = col(/needs fixing|^fix/);
      const errors = [];
      if (iLeg < 0) errors.push('No Leg column. The first row should name the columns: Leg, Arrived, Left.');
      if (iIn < 0 && iOut < 0) errors.push('No Arrived or Left column.');
      if (errors.length) return { fixes: [], errors };
      const n = course.isTimed(cfg) ? Infinity : course.legCount(cfg);
      const fixes = [];
      rows.slice(1).forEach((r, k) => {
        const line = k + 2;
        if (iFix >= 0 && !/^(y|yes|x|true|1)$/i.test(String(r[iFix] || '').trim())) return;
        const leg = Math.round(+String(r[iLeg] || '').trim());
        if (!(leg >= 1) || leg > n) { errors.push(`Row ${line}: "${r[iLeg]}" is not a leg of this race.`); return; }
        const arrived = iIn >= 0 ? legFix.time(r[iIn], cfg) : null;
        const left = iOut >= 0 ? legFix.time(r[iOut], cfg) : null;
        if (Number.isNaN(arrived)) { errors.push(`Row ${line}: "${r[iIn]}" is not a time. Use 2026-10-25 01:00:06 or Sun 1:00 AM.`); return; }
        if (Number.isNaN(left)) { errors.push(`Row ${line}: "${r[iOut]}" is not a time. Use 2026-10-25 01:00:06 or Sun 1:00 AM.`); return; }
        if (arrived == null && left == null) return;
        if (left != null && leg >= n) { errors.push(`Row ${line}: leg ${leg} is the last, so there is nothing to leave for.`); return; }
        if (arrived != null && left != null && left < arrived) { errors.push(`Row ${line}: left before arriving.`); return; }
        fixes.push({ leg, arrived, left });
      });
      return { fixes, errors };
    },
    // The legs with the fixes in: each arrival ends its leg (and is no longer
    // a missed check-in's estimate), each departure starts the next. Then
    // every leg checked in order, so a file cannot leave a leg ending before
    // it began. { legs, changed, errors }
    apply(legs, fixes) {
      const by = new Map((legs || []).filter(l => l).map(l => [l.index, { ...l }]));
      const iso = (ms) => new Date(ms).toISOString();
      let changed = 0;
      const arrivedOn = new Set();
      // Departures first, so an arrival in the same file finds the start it
      // arrives from already in place.
      for (const f of fixes) {
        if (f.left == null) continue;
        const l = by.get(f.leg + 1) || { index: f.leg + 1 };
        if (l.startTime !== iso(f.left)) changed++;
        l.startTime = iso(f.left); by.set(f.leg + 1, l);
      }
      for (const f of fixes) {
        if (f.arrived == null) continue;
        const l = by.get(f.leg) || { index: f.leg };
        if (l.endTime !== iso(f.arrived) || l.skipped) changed++;
        // A missed check-in's estimate is also where the next leg was taken
        // to start. Correct the one and the other goes with it, unless the
        // file says when they left.
        const next = by.get(f.leg + 1);
        if (l.skipped && f.left == null && next && next.startTime === l.endTime) next.startTime = iso(f.arrived);
        l.endTime = iso(f.arrived); delete l.skipped; by.set(f.leg, l);
        arrivedOn.add(f.leg);
      }
      const out = [...by.values()].sort((a, b) => a.index - b.index);
      const errors = [];
      let prev = -Infinity, prevLeg = null;
      for (const l of out) {
        const s = l.startTime ? Date.parse(l.startTime) : null, e = l.endTime ? Date.parse(l.endTime) : null;
        // An arrival on a leg nobody was sent off on. A typo in the Leg
        // column did this, and on the last leg it marked the racer finished.
        if (e != null && s == null && arrivedOn.has(l.index)) {
          errors.push(`Leg ${l.index} has an arrival and no start. Give the time they left the station before it${l.index > 1 ? ` (the Left column on leg ${l.index - 1})` : ''}, or check the leg number.`);
        }
        if (s != null && s < prev) errors.push(`Leg ${l.index} would start before leg ${prevLeg} ended.`);
        if (s != null && e != null && e < s) errors.push(`Leg ${l.index} would end before it started.`);
        if (s == null && e != null && e < prev) errors.push(`Leg ${l.index} would end before leg ${prevLeg} did.`);
        if (s != null) { prev = s; prevLeg = l.index; }
        if (e != null) { prev = e; prevLeg = l.index; }
      }
      return { legs: out, changed, errors };
    }
  };
  const skip = {
    // Where the time from the start of leg `from` to the check-in at the end
    // of leg `to` falls: an ISO end time for each leg, the last one exact.
    split(cfg, from, to, startIso, endIso) {
      const s = Date.parse(startIso), e = Date.parse(endIso);
      const w = [];
      for (let i = from; i <= to; i++) {
        const d = course.legAt(cfg, i) || {};
        w.push(Math.max(0, +d.distanceMi || 0) + Math.max(0, +d.elevationGainFt || 0) / 1000);
      }
      const total = w.reduce((a, b) => a + b, 0);
      let acc = 0;
      const ends = w.map(x => {
        acc += total > 0 ? x : 1;
        return new Date(s + Math.round((e - s) * acc / (total > 0 ? total : w.length))).toISOString();
      });
      ends[ends.length - 1] = endIso;
      return ends;
    },
    // What one press writes when the check-ins at the end of `count` legs
    // from `from` were missed, and this one is at the end of the leg after
    // them: each missed one ends where the course puts it, the last ends at
    // the press, and a checkpoint there opens the next leg as it always does.
    legs(cfg, from, count, startIso, atIso) {
      const to = from + count;
      const ends = skip.split(cfg, from, to, startIso, atIso);
      const out = {};
      for (let i = from; i <= to; i++) {
        const leg = out[i] = out[i] || {};
        leg.endTime = ends[i - from];
        if (i < to) { leg.skipped = true; out[i + 1] = { startTime: ends[i - from] }; }
      }
      if (course.passesThrough(cfg, to, Date.parse(atIso))) out[to + 1] = { startTime: atIso };
      return out;
    },
    // The legs a missed check-in joins into one stretch, if leg `index` is one
    // of them: { first, last, sec }, from the start of the first to the
    // check-in that ended the last. Null for a leg checked in as usual, and
    // for a stretch not yet checked in at its end.
    span(legs, index) {
      const by = new Map((legs || []).filter(l => l).map(l => [l.index, l]));
      if (!by.has(index)) return null;
      let first = index;
      while (by.has(first - 1) && by.get(first - 1).skipped) first--;
      let last = first;
      while (by.get(last).skipped && by.has(last + 1)) last++;
      if (first === last || index > last) return null;
      const a = by.get(first), b = by.get(last);
      if (!a.startTime || !b.endTime) return null;
      return { first, last, sec: Math.max(0, (Date.parse(b.endTime) - Date.parse(a.startTime)) / 1000) };
    },
    // What the stop at the end of leg i is called: its aid station, or on a
    // lap with none, the end of that lap.
    stopName(cfg, i) {
      const d = course.legAt(cfg, i) || {};
      return d.toAid || (d.lap ? `the end of ${d.name}` : `leg ${i}`);
    },
    // The stations in a stretch that went by with no check-in, by name.
    missed(cfg, span) {
      const names = [];
      for (let i = span.first; i < span.last; i++) names.push(skip.stopName(cfg, i));
      return names;
    }
  };

  // Where a racer checks in. Some would rather not press anything out on the
  // course: on a loop course, a racer set to 'pit' checks in only at the end
  // of each lap, where their crew is, and the stations on the lap are filled
  // in by distance the way a missed check-in is (Race.skip), so splits,
  // averages and the map keep working. Asked for ahead of Dino Valley
  // (2026-10-28). Loop courses only for now; on any other course every
  // station is a check-in, whatever the setting says.
  const checkIns = {
    pitOnly(cfg, runner) {
      if (!cfg || cfg.courseType !== 'loops' || !runner) return false;
      const meta = (cfg.runners || []).find(r => r && r.id === runner.id);
      return ((meta && meta.checkIns) || runner.checkIns) === 'pit';
    },
    // The leg whose end is the next check-in, counting from leg i: i itself,
    // or for a racer who checks in at the pit, the last leg of that lap.
    stop(cfg, runner, i) {
      if (!i || !checkIns.pitOnly(cfg, runner)) return i;
      // The course's own count, not this racer's so far. In a timed race a
      // racer's count ends at the leg they are on, which stopped this at the
      // first station of the lap: the press at the pit was recorded as an
      // arrival there, and the laps and miles came out short.
      const n = course.legCount(cfg);
      let j = i;
      while (j < n && (course.legAt(cfg, j) || {}).lapEnd === false) j++;
      return j;
    },
    // What an arrival press on leg i writes: the leg it ends, the legs it
    // fills in on the way, and how many stations went by with no check-in.
    arrival(cfg, runner, i, startIso, atIso) {
      const to = checkIns.stop(cfg, runner, i);
      if (to === i || !startIso) return { legs: { [i]: { endTime: atIso } }, to: i, skips: 0 };
      return { legs: skip.legs(cfg, i, to - i, startIso, atIso), to, skips: to - i };
    }
  };

  // The course read by aid station rather than by leg (2026-11-09, after
  // Rio del Lago): a stop is one row with the time the racer came in and the
  // time they left, where a leg split each stop across two rows, "Cardiac 1
  // -> Overlook 1" holding the arrival and "Overlook 1 -> No Hands Bridge"
  // the send-off. Nothing stored changes: stop i is the end of leg i, its In
  // is that leg's endTime and its Out the next leg's startTime. Stop 0 is the
  // start, which has only an Out.
  const stations = {
    // What a stop is called on a row: the aid station, on a loop course with
    // its lap, and on a lap with no stations the lap itself.
    label(cfg, i) {
      if (i === 0) return stations.startName(cfg);
      const d = course.legAt(cfg, i) || {};
      if (d.toAid) return d.lap ? `Lap ${d.lap} · ${d.toAid}` : d.toAid;
      return d.name || `Leg ${i}`;
    },
    startName(cfg) {
      const d = course.legAt(cfg, 1) || {};
      const named = (course.aidStations(cfg)[0] || {}).name || d.fromAid;
      if (named) return named;
      // A course of several loops has no one list of stations to read the
      // start from, and it was called "Start" where the same place, a lap
      // later, was called by its name. A lap begins where it ends: the pit.
      if (cfg && cfg.courseType === 'loops') {
        const segs = (course.loopPattern(cfg)[0] || {}).segments || [];
        const pit = segs.length ? (segs[0].fromAid || segs[segs.length - 1].toAid) : null;
        if (pit) return pit;
      }
      return 'Start';
    },
    // The stop before stop i, by name: where the racer came from.
    fromLabel(cfg, i) { return stations.label(cfg, i - 1); },
    // One stop's times, from the stored legs: { in, out, stopSec, travelSec }.
    times(legs, i) {
      const by = new Map((legs || []).filter(l => l).map(l => [l.index, l]));
      const L = by.get(i), N = by.get(i + 1);
      const inT = L && L.endTime || null, outT = N && N.startTime || null;
      const ms = (a, b) => (a && b) ? Math.max(0, (Date.parse(b) - Date.parse(a)) / 1000) : null;
      return { in: inT, out: outT, stopSec: ms(inT, outT), travelSec: ms(L && L.startTime, inT),
        skipped: !!(L && L.skipped), leg: L || null, next: N || null };
    }
  };


  // ---------- a racer's splits ----------
  // The lap grid (a plain loop course) or the row per aid station (anything
  // else), as the race page has always drawn them, here so the crew page can
  // draw the same under each racer (2026-11-21: a crew looking at lap times
  // a lot had to keep switching to the race page). Styles in race-theme.css.
  // Running times are .live-timer spans (data-since, data-fmt="short"), which
  // each page ticks.
  const splits = (() => {
    const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, ch =>
      ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
    function loopCellClass(durationSec, status) {
      if (durationSec == null) return '';
      if (status === 'onpace' || status === 'finished') return 'done';
      // Without per-loop reference, fall back to runner overall status.
      if (status === 'tight') return 'slow';
      if (status === 'offpace') return 'danger';
      return 'done';
    }

    function loopLegCells(cfg, runner, c) {
      // A timed race: the laps run so far and the one under way or next.
      const totalLoops = c.timed ? c.totalLegs : (cfg.course?.loopCount || 0);
      return Array.from({ length: totalLoops }, (_, i) => {
        const idx1 = i + 1;
        const dur = c.legDurations[i];
        const isCurrent = idx1 === c.legsDone + 1 && c.status !== 'notstarted' && c.legsDone < totalLoops;
        let cls = '';
        if (dur != null) cls = loopCellClass(dur, c.status);
        if (isCurrent) cls = 'current';
        // A lap whose end went by with no tap is one time with the lap after it.
        const span = skip.span(runner.legs, idx1);
        const text = span
          ? (idx1 === span.first ? fmt.durationShort(span.sec) : `<span class="joined">with L${span.first}</span>`)
          : dur != null
          ? fmt.durationShort(dur)
          : (isCurrent ? '···' : '–');
        // How they felt finishing the lap, if they said.
        const lap = (runner.legs || []).find(l => l.index === idx1);
        const face = lap && feel.valid(lap.feelIn) ? feel.svg(lap.feelIn, 12) : '';
        // Which loop, when the course has more than one.
        const def = course.legAt(cfg, idx1);
        const which = span ? ` title="${esc(`No tap at ${skip.missed(cfg, span).join(', ')}: one time for laps ${span.first} to ${span.last}`)}"`
          : def && def.loopName ? ` title="${esc(def.loopName)}, ${esc(units.distance(def.distanceMi, cfg))}"` : '';
        const tag = def && def.loopName ? `<span class="lp">${esc(def.loopName.replace(/^loop\s+/i, ''))}</span>` : '';
        return `<div class="leg-cell ${cls}"${which}><span class="n">L${idx1}${tag}${face ? ' ' + face : ''}</span><span class="t">${text}</span></div>`;
      }).join('');
    }

    // What waits at the end of a leg: a timing point with no aid, a stop the crew
    // cannot drive to, a bag, a pacer. The crew's own notes (the lot, the walk-in,
    // a pin to drop) are not here: they are for the people driving to it, and
    // they live on the pit board, beside the racer the crew is meeting.
    function tags(st) {
      if (!st) return '';
      const tags = [];
      if (st.checkpoint) tags.push(['cp', 'Checkpoint']);
      else if (!st.crewAccess) tags.push(['nocrew', 'No crew']);
      if (st.dropBag) tags.push(['bag', 'Drop bag']);
      if (st.pacerEligible) tags.push(['pacer', 'Pacer']);
      return tags.length
        ? ' ' + tags.map(([c, t]) => `<span class="st-tag ${c}">${esc(t)}</span>`).join('')
        : '';
    }

    function segmentRows(cfg, runner, c) {
      const segs = course.legsFor(cfg, runner);
      // The start is not a leg, so it has no row of its own, but a bag left there
      // or a lot the crew parks in is worth saying before the race begins.
      const st = course.startAidTags(cfg);
      // A start with only a crew note has nothing left to say here.
      const startRow = !st || !tags(st) ? '' : `
          <div class="seg-row start">
            <span class="num">–</span>
            <span class="nm">
              ${esc(stations.startName(cfg))}${tags(st)}
              <div class="meta">Before the start</div>
            </span>
            <span class="col-dur"></span><span class="col-cut"></span><span class="col-pit"></span>
          </div>`;
      return startRow + segs.map((s, i) => {
        const entry = (runner.legs || []).find(l => l.index === s.index);
        const dur = entry && entry.startTime && entry.endTime
          ? (new Date(entry.endTime) - new Date(entry.startTime)) / 1000 : null;
        const isCurrent = entry && entry.startTime && !entry.endTime;
        const isDone = dur != null;
        // A station passed with no check-in: the time from the one before it
        // to the one after is a single stretch, shown on its first leg.
        const span = skip.span(runner.legs, s.index);
        let cls = '';
        if (isDone) cls = 'done';
        if (isCurrent) cls = 'current';
        const cutoffText = s.arriveCutoffHours != null
          ? fmt.hoursToHm(s.arriveCutoffHours) : '–';
        // Pit time after this segment: a finished gap, or the live pit if the
        // runner is in the pit after this leg right now.
        const nextEntry = (runner.legs || []).find(l => l.index === s.index + 1);
        const pitDone = entry && entry.endTime && nextEntry && nextEntry.startTime
          ? (new Date(nextEntry.startTime) - new Date(entry.endTime)) / 1000 : null;
        const pitLive = entry && entry.endTime && c.inPit && c.liveLegIndex === s.index;

        // Current-leg duration ticks every second via the .live-timer class.
        const durCell = isCurrent
          ? `<span class="col-dur live-timer" data-base="0" data-since="${entry.startTime}" data-fmt="short">${fmt.durationShort(c.currentLegSeconds)}</span>`
          : span
          ? `<span class="col-dur">${s.index === span.first ? fmt.durationShort(span.sec) : `<span class="joined">with ${span.first}</span>`}</span>`
          : `<span class="col-dur">${isDone ? fmt.durationShort(dur) : '–'}</span>`;

        let pitCell = '<span class="col-pit"></span>';
        if (entry && entry.skipped) {
          // Nobody stopped there that anybody saw.
        } else if (pitLive) {
          pitCell = `<span class="col-pit"><span class="live-timer" data-base="0" data-since="${entry.endTime}" data-fmt="short">${fmt.durationShort(c.currentPitSeconds)}</span> pit</span>`;
        } else if (pitDone != null) {
          pitCell = `<span class="col-pit">${fmt.durationShort(pitDone)} pit</span>`;
        }

        // A row is the aid station this leg ends at: in and out of it on the
        // race's clock, and the leg there as where it is from (stations).
        const inOut = entry && entry.endTime && !entry.skipped
          ? `In ${fmt.clockTime(entry.endTime, cfg)}${nextEntry && nextEntry.startTime ? ` · Out ${fmt.clockTime(nextEntry.startTime, cfg)}` : ''}`
          : '';
        return `
          <div class="seg-row ${cls}">
            <span class="num">${s.index}</span>
            <span class="nm">
              ${esc(stations.label(cfg, s.index))}${tags(stationAt(cfg, s.index))}${entry && entry.skipped ? ' <span class="st-tag skip">No check-in</span>' : ''}
              <div class="meta">${units.distance(s.cumulativeMi, cfg)} · ${units.distance(s.distanceMi, cfg)} from ${esc(stations.fromLabel(cfg, s.index))}${s.elevationGainFt != null ? ` · +${Math.round(units.elevationVal(s.elevationGainFt, cfg))}/-${Math.round(units.elevationVal(Math.abs(s.elevationLossFt || 0), cfg))} ${units.elevationLabel(cfg)}` : ''}</div>
              ${inOut ? `<div class="meta in-out">${inOut}</div>` : ''}
              ${span && s.index === span.first ? `<div class="meta skip-line">One time for legs ${span.first} to ${span.last}</div>` : ''}
              ${feel.pair(entry) ? `<div class="meta feel-line">${feel.pair(entry)}</div>` : ''}
            </span>
            ${durCell}
            <span class="col-cut">${cutoffText}</span>
            ${pitCell}
          </div>`;
      }).join('');
    }
    return {
      simpleLoop: (cfg) => !!cfg && cfg.courseType === 'loops' && !course.hasLoopAid(cfg),
      tags,
      // The block for one racer: c is compute.runner(runner, cfg).
      html(cfg, runner, c) {
        return cfg && cfg.courseType === 'loops' && !course.hasLoopAid(cfg)
          ? `<div class="legs-grid">${loopLegCells(cfg, runner, c)}</div>`
          : `<div class="seg-list">${segmentRows(cfg, runner, c)}</div>`;
      }
    };
  })();

  const fuel = {
    // The one list every fuel-shaped thing reads: the pit inputs, the leg log
    // columns, the per-hour bars, the charts and the printed report. Add Carbs
    // here and it appears in all of them.
    //
    // An absent cfg.fuelMetrics means "never configured", which is every race
    // written before this existed, so it gets the default three. An empty array
    // is a decision: the crew turned fuel tracking off, and that is honoured.
    //
    // Targets stay in cfg.targets under `<key>PerHour`, which is where the
    // original three already lived, so no race needs rewriting to keep its
    // goals.
    metrics(cfg, elapsedHours) {
      const listed = cfg && Array.isArray(cfg.fuelMetrics) ? cfg.fuelMetrics : DEFAULT_FUEL;
      const t = (cfg && cfg.targets) || {};
      const banded = elapsedHours != null && fuel.bands(cfg).length;
      // A key is an identifier: it names a field on every leg, an element id
      // and a selector, and SendOff only ever makes one out of letters and
      // digits. A unit is glued onto numbers that are written into markup all
      // over the app, so the handful of characters that mean something to
      // HTML are taken out of it here rather than at fifty call sites.
      return listed.filter(m => m && typeof m.key === 'string' && /^[A-Za-z0-9_-]{1,40}$/.test(m.key)).map(m => {
        const targetKey = m.key + 'PerHour';
        const flat = num(t[targetKey]);
        return {
          key: m.key,
          label: m.label || m.key,
          unit: String(m.unit || '').replace(/[<>&"'`]/g, ''),
          short: m.short || m.label || m.key,
          decimals: m.decimals != null ? +m.decimals : 0,
          step: m.step != null ? +m.step : 1,
          targetKey,
          // The flat goal, always: the editors edit this one.
          targetPerHour: flat,
          // What to hold a cumulative average against, once hours are known.
          expectedPerHour: banded ? fuel.expectedAverage(cfg, m.key, elapsedHours) : flat,
          // What they should be taking right now.
          targetNow: banded ? fuel.targetAt(cfg, m.key, elapsedHours) : flat
        };
      });
    },

    // Goals, hour bands and crew notes belong to a runner rather than to a
    // race: two people on the same course do not eat the same way, and what one
    // wants their crew to know is not what the other does. What stays on the
    // race is the list of metrics itself, because that is the shape of the
    // board, and the one-tap items, because a flask is a flask whoever drinks it.
    //
    // This hands back a cfg-shaped view with the runner's three swapped in, so
    // every reader below still takes one object and reads cfg.targets. A race
    // written before this carries one set at the top level and no runner
    // carries any, so each of them falls back to it and nothing is migrated.
    //
    // The fallback is by presence of the key, not by emptiness: a runner who
    // has deliberately cleared their bands has an empty array and keeps it,
    // rather than quietly inheriting the race's.
    forRunner(cfg, runner) {
      const r = runner || {};
      const view = Object.assign({}, cfg);
      if (r.targets !== undefined) view.targets = r.targets;
      if (r.phaseTargets !== undefined) view.phaseTargets = r.phaseTargets;
      if (r.crewNotes !== undefined) view.crewNotes = r.crewNotes;
      return view;
    },

    // What this runner wants their crew to know, or the race's note if they
    // have not said anything of their own.
    notesFor(cfg, runner) {
      return String(fuel.forRunner(cfg, runner).crewNotes || '').trim();
    },

    // Whether every runner on this race resolves to the same goals and the same
    // bands. A single line drawn across a chart of everyone's intake is honest
    // only when they agree; when they do not, there is no one goal to draw.
    plansAgree(cfg) {
      const rs = (cfg && cfg.runners) || [];
      if (rs.length < 2) return true;
      const sig = (r) => {
        const v = fuel.forRunner(cfg, r);
        return JSON.stringify([v.targets || {}, fuel.bands(v)]);
      };
      const first = sig(rs[0]);
      return rs.every(r => sig(r) === first);
    },

    // Hour-banded goals: 275 an hour for the first six, 180 after that. Sorted
    // and de-duplicated so every reader can take the last band whose start hour
    // has passed. A band that does not name a metric leaves that metric on the
    // race's flat goal, so adding a band for calories does not silently drop
    // the sodium target.
    bands(cfg) {
      const list = cfg && Array.isArray(cfg.phaseTargets) ? cfg.phaseTargets : [];
      return list
        .filter(b => b && Number.isFinite(+b.fromHour) && +b.fromHour >= 0)
        .map(b => ({
          fromHour: +b.fromHour,
          label: typeof b.label === 'string' ? b.label : '',
          targets: (b.targets && typeof b.targets === 'object') ? b.targets : {}
        }))
        .sort((a, b) => a.fromHour - b.fromHour);
    },

    bandAt(cfg, hours) {
      const bands = fuel.bands(cfg);
      let found = null;
      for (const b of bands) { if (b.fromHour <= hours) found = b; else break; }
      return found;
    },

    // The goal in force at a given hour, falling back through earlier bands and
    // then to the race's flat goal.
    targetAt(cfg, key, hours) {
      const bands = fuel.bands(cfg);
      const tk = key + 'PerHour';
      for (let i = bands.length - 1; i >= 0; i--) {
        if (bands[i].fromHour > hours) continue;
        const v = num(bands[i].targets[tk]);
        if (v != null) return v;
      }
      return num(((cfg && cfg.targets) || {})[tk]);
    },

    // What the average should be by now, which is the thing a cumulative
    // "per hour so far" number can honestly be held against. Six hours at 275
    // followed by two at 180 is not a 180 race and is not a 275 race; it is a
    // 251 race, and that is the line the bar should be measured against.
    expectedAverage(cfg, key, elapsedHours) {
      const h = +elapsedHours;
      if (!Number.isFinite(h) || h <= 0) return fuel.targetAt(cfg, key, 0);
      const edges = [0, ...fuel.bands(cfg).map(b => b.fromHour).filter(x => x > 0 && x < h), h];
      let weighted = 0, covered = 0, sawOne = false;
      for (let i = 0; i < edges.length - 1; i++) {
        const span = edges[i + 1] - edges[i];
        if (span <= 0) continue;
        const t = fuel.targetAt(cfg, key, edges[i]);
        if (t == null) continue;      // an uncovered stretch is not counted as zero
        sawOne = true;
        weighted += t * span;
        covered += span;
      }
      if (!sawOne || covered <= 0) return null;
      return weighted / covered;
    },

    // A metric's key is what every logged leg stores its number under, so it is
    // derived once, at save, and then never follows the label. Renaming
    // "Calories" to "Cals" relabels a column; it does not orphan a season of
    // logged data. Deriving it from the label means the built-in three keep the
    // keys they have always had: "Fluid oz" comes back out as fluidOz.
    keyFor(label, taken) {
      const base = (slug(label) || 'metric').replace(/-([a-z0-9])/g, (_, c) => c.toUpperCase());
      let cand = base, n = 2;
      while (taken && taken.has(cand)) cand = base + (n++);
      return cand;
    },

    // Editor rows in, config-shaped metrics out: blank rows dropped, missing
    // keys filled in, and the per-hour goals split off into a targets object
    // since that is where every reader looks for them.
    fromRows(rows) {
      const named = (rows || []).filter(r => r && (r.label || '').trim());
      const taken = new Set(named.map(r => r.key).filter(Boolean));
      const metrics = [], targets = {};
      for (const r of named) {
        const key = r.key || fuel.keyFor(r.label, taken);
        taken.add(key);
        metrics.push({
          key,
          label: (r.label || '').trim(),
          unit: (r.unit || '').trim(),
          short: (r.short || '').trim() || (r.label || '').trim(),
          decimals: r.decimals != null ? +r.decimals : 0,
          step: r.step != null ? +r.step : 1
        });
        targets[key + 'PerHour'] = parseFloat(r.target) || 0;
      }
      return { metrics, targets };
    },

    // The inverse: a config back into editable rows, goals included.
    toRows(cfg) {
      return fuel.metrics(cfg).map(m => ({
        key: m.key, label: m.label, unit: m.unit, short: m.short,
        decimals: m.decimals, step: m.step,
        target: m.targetPerHour ?? ''
      }));
    },

    // What a metric editor writes back: strip the derived fields so the config
    // keeps only what was authored.
    strip(list) {
      return (list || []).filter(m => m && m.key).map(m => ({
        key: m.key, label: m.label, unit: m.unit, short: m.short,
        decimals: m.decimals, step: m.step
      }));
    },

    // Band editor rows in, config-shaped bands out, filtered against the metrics
    // that survived the same save. A band that names no metric at all is not a
    // band, and a band carrying a number for a metric the race no longer tracks
    // would sit in the file forever without ever being read.
    bandsFromRows(rows, metrics) {
      const live = new Set((metrics || []).map(m => m.key + 'PerHour'));
      const seen = new Set();
      return (rows || [])
        .map(b => ({
          fromHour: Math.round((+b.fromHour || 0) * 4) / 4,   // quarter-hour resolution
          label: String(b.label || '').trim().slice(0, 60),
          targets: Object.fromEntries(Object.entries(b.targets || {})
            .filter(([k, v]) => live.has(k) && num(v) != null)
            .map(([k, v]) => [k, +v]))
        }))
        .filter(b => Number.isFinite(b.fromHour) && b.fromHour >= 0 && Object.keys(b.targets).length)
        .filter(b => !seen.has(b.fromHour) && seen.add(b.fromHour))
        .sort((a, b) => a.fromHour - b.fromHour);
    },

    // Bands are keyed by the hour they start, so two cannot start at the same
    // time and bandsFromRows keeps the first of any pair. That is the right
    // rule and a terrible surprise, so an editor can ask first: this names the
    // rows that would lose, and what they would take with them.
    bandCollisions(rows, metrics) {
      const kept = new Map();
      const lost = [];
      for (const b of (rows || [])) {
        const cleaned = fuel.bandsFromRows([b], metrics)[0];
        if (!cleaned) continue;                 // empty rows are dropped anyway
        if (kept.has(cleaned.fromHour)) lost.push({ band: cleaned, keeps: kept.get(cleaned.fromHour) });
        else kept.set(cleaned.fromHour, cleaned);
      }
      return lost;
    },

    // Item editor rows in, config-shaped items out, filtered against the
    // metrics that survived the same save. Removing Fluid should not leave
    // every item carrying an orphaned fluid number.
    //
    // An item with no numbers at all is kept, and that is the point of it. A
    // medicine is a thing you need to know was taken and when, and it has no
    // calories and no fluid: before this, the only way to record one was to
    // type it into the Meds box every time. Now it is a button, and what it
    // records is that it was taken.
    //
    // So the name is the whole of what is required. Numbers are what an item
    // adds, not what makes it one.
    presetsFromRows(rows, metrics) {
      const live = new Set((metrics || []).map(m => m.key));
      return (rows || [])
        .filter(p => p && (p.name || '').trim())
        .map(p => ({
          name: p.name.trim(),
          values: Object.fromEntries(Object.entries(p.values || {})
            .filter(([k, v]) => live.has(k) && +v)
            .map(([k, v]) => [k, +v])),
          ...(p.removed ? { removed: true } : {})
        }));
    },

    // What was tapped on a leg, as words: "Ibuprofen \u00d72 \u00b7 Gel".
    //
    // The counts are the only record an item with no numbers leaves, so
    // without this a medicine would be logged into a field nobody displays.
    // Shared between the race page and the printout rather than written twice,
    // because the printout is what somebody reads after a race trying to work
    // out when a pill was given.
    //
    // Keyed by position, which is how the counts are stored. Deleting an item
    // therefore renames history: counts under it become the next item's.
    // Reordering does not, because the order lives apart from the positions:
    // see presetsInOrder.
    itemsTaken(cfg, leg) {
      if (!leg) return [];
      return fuel.presetsInOrder(cfg).map(({ p, i }) => {
        const n = +leg['preset_' + i] || 0;
        return n > 0 ? (n > 1 ? `${p.name} \u00d7${n}` : p.name) : null;
      }).filter(Boolean);
    },

    // Quick-add buttons on the pit form: one tap adds a flask, two taps two.
    // A preset is { name, values: { <metricKey>: amount } }.
    presets(cfg) {
      const list = cfg && Array.isArray(cfg.fuelPresets) ? cfg.fuelPresets : [];
      return list.filter(p => p && p.name && p.values && typeof p.values === 'object');
    },

    // The items in the order they are shown, each with its stored position.
    //
    // The two are kept apart on purpose. A leg counts an item under its
    // position (preset_3), so moving an item in fuelPresets would move every
    // count logged against it onto whatever took its place, on every leg of
    // every race already run. The order somebody drags into lives in
    // presetOrder instead, a list of positions, and the positions never move.
    //
    // Forgiving about what it is handed: a position out of range or given twice
    // is dropped, and an item the order does not mention (one added before the
    // order was ever set, or since) goes at the end where it would have been.
    presetsInOrder(cfg) {
      const list = fuel.presets(cfg);
      const seen = new Set();
      const out = [];
      const order = cfg && Array.isArray(cfg.presetOrder) ? cfg.presetOrder : [];
      for (const raw of order) {
        const i = +raw;
        if (!Number.isInteger(i) || i < 0 || i >= list.length || seen.has(i)) continue;
        seen.add(i);
        if (!list[i].removed) out.push({ p: list[i], i });
      }
      // An item deleted after something was logged against it keeps its place
      // in the list (removed: true), so the positions after it, and every
      // count stored under them, stay where they are. It is offered nowhere,
      // and still names what was logged.
      list.forEach((p, i) => { if (!seen.has(i) && !p.removed) out.push({ p, i }); });
      return out;
    },

    // The items one racer sees, on their screen and their card on the crew
    // page. The list stays the race's, because a leg counts an item under its
    // position, but a runner record can name the positions that are theirs
    // (runner.presets): Ann's gels are not Bo's pills. A racer who names none
    // sees every item, which is every race written before this. Asked for
    // ahead of Dino Valley (2026-10-31).
    presetsFor(cfg, runner) {
      const all = fuel.presetsInOrder(cfg);
      const id = runner && runner.id;
      const meta = ((cfg && cfg.runners) || []).find(r => r && r.id === id) || runner || {};
      // One racer has every item. A list of their own is left over from when
      // there were two, and settings, which shows no picker for one racer,
      // gave no way to see it or widen it: items added since never reached
      // their screen.
      if (((cfg && cfg.runners) || []).length <= 1) return all;
      if (!Array.isArray(meta.presets)) return all;
      const keep = new Set(meta.presets.map(Number));
      return all.filter(x => keep.has(x.i));
    },
    // A new order for some of the items, put back into the race's order
    // without moving the others: the slots the shown ones held are refilled in
    // the new order. So a racer reordering their four leaves everyone else's
    // items where they were.
    mergeOrder(cfg, shownOrder) {
      const full = fuel.presetsInOrder(cfg).map(x => x.i);
      const shown = new Set(shownOrder);
      const next = shownOrder.slice();
      return full.map(i => (shown.has(i) ? next.shift() : i));
    },

    // "Fluid oz" and "Sodium mg" earn the unit; "Calories cal" does not, because
    // the label already opens with it. Used wherever a metric names a field.
    fieldLabel(m) {
      const u = (m.unit || '').trim();
      if (!u) return m.label;
      return m.label.toLowerCase().startsWith(u.toLowerCase()) ? m.label : m.label + ' ' + u;
    },

    // A column header for a grid you type numbers into. The short name alone
    // does not say whether Fluid wants ounces or millilitres, and someone
    // entering a flask needs to know that before they type.
    colHead(m, esc) {
      const e = esc || (v => String(v == null ? '' : v));
      return e(m.short) + (m.unit ? `<span class="th-unit">${e(m.unit)}</span>` : '');
    },

    round(m, v) {
      const n = +v;
      if (!isFinite(n)) return 0;
      return m.decimals ? +n.toFixed(m.decimals) : Math.round(n);
    },

    // A number for a person to read: "420cal", "18.5oz", "1,200mg".
    fmt(m, v) {
      if (v == null || v === '') return '\u2013';
      const n = +v;
      if (!isFinite(n)) return '\u2013';
      const body = m.decimals ? n.toFixed(m.decimals) : Math.round(n).toLocaleString();
      return body + (m.unit || '');
    },

    // Whether part of a leg's number is an AI crew's guess (leg.aiEst, written
    // by the worker's src/ai-crew.js). It reads "~280cal" until a person types
    // the real number, which takes the guess away.
    estimated(leg, key) {
      return !!(leg && leg.aiEst && +leg.aiEst[key] > 0);
    },
    // A leg's number for a table cell, with the ~ when it is a guess.
    cell(m, leg) {
      const v = leg && leg[m.key];
      if (v == null || v === '') return '\u2013';
      return (fuel.estimated(leg, m.key) ? '~' : '') + fuel.fmt(m, v);
    },

    total(legs, key) {
      return (legs || []).reduce((a, l) => a + (+l[key] || 0), 0);
    }
  };

  // ---------- compute (runner state, intake, projection) ----------
  const compute = {
    runner(runner, cfg) {
      runner = backyard.view(cfg, runner);
      const legs = (runner.legs || []).slice().sort((a, b) => a.index - b.index);
      const timed = course.isTimed(cfg);
      // Out of the race: every clock stops at the moment they stopped.
      const dropped = course.dropped(cfg, runner);
      const now = dropped ? new Date(runner.stoppedAt) : new Date();
      const totalLegs = course.legCountFor(cfg, runner, now.getTime());
      const courseDist = course.totalDistanceMi(cfg);

      const legDurations = [];          // seconds per completed leg, keyed by position in legs
      const legDistances = [];          // miles per completed leg, parallel to legDurations
      const pitDurations = [];          // seconds in aid/pit between consecutive legs
      // The same, at the places a runner actually stops. A checkpoint is a
      // timing point with no aid, gone straight through, so it is time between
      // legs (normally none) without being a stop: counting it made a
      // turnaround a 0-minute pit stop every lap and pulled the average down.
      const stopDurations = [];
      let elevGainFt = 0, elevLossFt = 0, hasElev = false;  // climbed over completed legs
      for (let i = 0; i < legs.length; i++) {
        const l = legs[i];
        if (l.startTime && l.endTime) {
          legDurations.push((new Date(l.endTime) - new Date(l.startTime)) / 1000);
          const def = course.legAt(cfg, l.index);
          legDistances.push(def?.distanceMi || 0);
          if (def && def.elevationGainFt != null) { elevGainFt += def.elevationGainFt; hasElev = true; }
          if (def && def.elevationLossFt != null) { elevLossFt += def.elevationLossFt; }
        }
        const next = legs[i + 1];
        if (l.endTime && next && next.startTime) {
          const gap = (new Date(next.startTime) - new Date(l.endTime)) / 1000;
          pitDurations.push(gap);
          if (!(course.legAt(cfg, l.index) || {}).checkpoint) stopDurations.push(gap);
        }
      }

      const inProgressLeg = legs.find(l => l.startTime && !l.endTime);
      const currentLegSeconds = inProgressLeg
        ? Math.max(0, (now - new Date(inProgressLeg.startTime)) / 1000)
        : 0;
      const lastCompleted = [...legs].reverse().find(l => l.startTime && l.endTime);
      // Out of the pit once a leg after the last one finished has started, by
      // its place in the race rather than its clock time. Leaving straight
      // from a turnaround starts the next leg at the very millisecond the last
      // one ended, and a check for a start strictly later never saw it: the
      // runner read as in the pit for the whole of the next leg, with the pit
      // clock and the course clock both running. Reported 2026-10-17.
      const nextStarted = lastCompleted
        ? legs.some(l => l.index > lastCompleted.index && l.startTime)
        : false;
      const legsDone = legDurations.length;
      const inPit = !!lastCompleted && !nextStarted && legsDone < totalLegs;
      const currentPitSeconds = inPit
        ? Math.max(0, (now - new Date(lastCompleted.endTime)) / 1000)
        : 0;

      const completedCourseSec = legDurations.reduce((a, b) => a + b, 0);
      const completedPitSec    = pitDurations.reduce((a, b) => a + b, 0);
      const completedRaceSec   = completedCourseSec + completedPitSec;
      const totalCourseSec     = completedCourseSec + currentLegSeconds;
      const totalPitSec        = completedPitSec + currentPitSeconds;
      const raceSec            = totalCourseSec + totalPitSec;

      const milesDone = legDistances.reduce((a, b) => a + b, 0);
      const legHours  = completedCourseSec / 3600;
      const avgLegSec = legDurations.length
        ? completedCourseSec / legDurations.length : null;
      const lastLegSec = legDurations.length
        ? legDurations[legDurations.length - 1] : null;
      const avgPitSec = stopDurations.length
        ? stopDurations.reduce((a, b) => a + b, 0) / stopDurations.length : null;
      const lastPitSec = stopDurations.length
        ? stopDurations[stopDurations.length - 1] : null;

      // Pace: total course seconds ÷ total miles done. Honest across uneven legs.
      const paceSecPerMile = milesDone > 0 ? completedCourseSec / milesDone : null;

      // Intake aggregates over completed legs only.
      const completedEntries = legs.filter(l => l.startTime && l.endTime);
      // Keyed by metric so a race that tracks Carbs gets the same treatment as
      // one that tracks Calories, with no name of any particular fuel in here.
      const intake = {};
      for (const m of fuel.metrics(cfg)) {
        const total = completedEntries.reduce((a, l) => a + (+l[m.key] || 0), 0);
        intake[m.key] = { total, perHour: legHours > 0 ? total / legHours : 0 };
      }

      // Projection: extrapolate avg leg+pit rate over remaining legs by mileage.
      // For loops this matches the old (avgLap + avgPit) × totalLoops formula;
      // for segments it correctly weights by leg length.
      let projectedFinishSec = null;
      if (timed) {
        // No finish to project: the clock is fixed. What is projected is how
        // far they get by the end, below.
      } else if (legsDone >= totalLegs && totalLegs > 0) {
        projectedFinishSec = completedRaceSec;
      } else if (legsDone > 0 && courseDist > 0) {
        const secPerMile = completedRaceSec / milesDone;
        projectedFinishSec = secPerMile * courseDist;
      }

      // A timed race: the time left, and where the pace so far (pit stops
      // included, since they spend the same clock) puts them at the end, in
      // miles and in whole laps. A lap under way at the horn is counted when
      // it is finished, so a lap is only projected if it ends by the horn.
      const endsAtMs = timed ? course.endsAt(cfg) : null;
      const stopped = timed && course.runnerDone(cfg, runner, now.getTime());
      // Never more than the race itself: before the start, a 30-hour race has
      // 30 hours left, not however long until it ends counted from now.
      const raceLenSec = (+(cfg.cutoffs && cfg.cutoffs.totalHours) || 0) * 3600;
      const timeLeftSec = endsAtMs != null ? Math.max(0, Math.min((endsAtMs - now) / 1000, raceLenSec || Infinity)) : null;
      let projectedMiles = null, projectedLaps = null;
      // Laps, which on a loop with aid stations on it are fewer than legs.
      const lapsDone = cfg.courseType === 'loops'
        ? legs.filter(l => l.endTime && (course.legAt(cfg, l.index) || {}).lapEnd).length : null;
      if (timed) {
        if (stopped) { projectedMiles = milesDone; projectedLaps = lapsDone; }
        else if (legsDone > 0 && milesDone > 0 && endsAtMs != null && lastCompleted) {
          const secPerMile = completedRaceSec / milesDone;
          const left = Math.max(0, (endsAtMs - new Date(lastCompleted.endTime)) / 1000);
          projectedMiles = milesDone + left / secPerMile;
          let n = lapsDone;
          while (n < 5000 && course.lapsDistance(cfg, n + 1) <= projectedMiles + 1e-9) n++;
          projectedLaps = n;
        }
      }

      const cutoffSec = (cfg.cutoffs?.totalHours || 0) * 3600;
      let status = 'notstarted';
      if (timed) status = stopped ? 'finished' : (legs.some(l => l.startTime) ? 'onpace' : 'notstarted');
      else if (legsDone >= totalLegs && totalLegs > 0) status = 'finished';
      else if (projectedFinishSec != null && cutoffSec > 0) {
        const tightThreshold = cutoffSec * (1 - 0.025);
        if (projectedFinishSec > cutoffSec) status = 'offpace';
        else if (projectedFinishSec > tightThreshold) status = 'tight';
        else status = 'onpace';
      // Anybody who has started, with no cutoff to be held against. In an aid
      // station there is no leg in progress, and a race with no finish cutoff
      // has no projection to compare, so a racer sitting at mile 30 of one
      // read "Not Started".
      } else if (inProgressLeg || inPit || legsDone > 0) status = 'onpace';

      // The racer's own goal, held to the same three words. In a race to a
      // finish the cutoff still counts: the badge says the worse of the two,
      // so being on pace for a goal never hides being off pace for the
      // cutoff. In a timed race there is nothing else to be on pace for.
      const g = goal.of(cfg, runner);
      let goalStatus = null, goalMarginSec = null, goalGapMi = null, goalMet = null;
      const rank = { onpace: 0, tight: 1, offpace: 2 };
      if (g && g.hours) {
        const gs = g.hours * 3600;
        if (status === 'finished') { goalMarginSec = gs - completedRaceSec; goalMet = completedRaceSec <= gs; }
        else if (projectedFinishSec != null) {
          goalMarginSec = gs - projectedFinishSec;
          goalStatus = projectedFinishSec > gs ? 'offpace' : projectedFinishSec > gs * (1 - 0.025) ? 'tight' : 'onpace';
          if (!(status in rank) || rank[goalStatus] > rank[status]) status = goalStatus;
        }
      } else if (g && timed) {
        if (stopped) {
          goalGapMi = milesDone - g.mi;
          goalMet = g.laps ? (lapsDone || 0) >= g.laps : milesDone >= g.mi - 1e-9;
        } else if (projectedMiles != null) {
          goalGapMi = projectedMiles - g.mi;
          goalStatus = projectedMiles < g.mi - 1e-9 ? 'offpace' : projectedMiles < g.mi * 1.025 ? 'tight' : 'onpace';
          status = goalStatus;
        }
      }

      if (dropped) { status = course.isBackyard(cfg) ? 'out' : 'dnf'; goalStatus = null; }
      if (course.isBackyard(cfg) && runner.won) status = 'winner';

      let liveSince = null, liveLegIndex = null;
      if (dropped) {
        // Nothing is live. Where they were is kept for the tile to say.
        liveLegIndex = inProgressLeg ? inProgressLeg.index : (lastCompleted ? lastCompleted.index : null);
      } else if (inProgressLeg) {
        liveSince = inProgressLeg.startTime;
        liveLegIndex = inProgressLeg.index;
      } else if (inPit && lastCompleted) {
        liveSince = lastCompleted.endTime;
        liveLegIndex = lastCompleted.index;
      }

      return {
        legs, legsDone, totalLegs, milesDone, courseDist,
        elevGainFt: hasElev ? elevGainFt : null,
        elevLossFt: hasElev ? elevLossFt : null,
        raceSec, totalCourseSec, totalPitSec,
        completedRaceSec, completedCourseSec, completedPitSec,
        currentLegSeconds, currentPitSeconds,
        avgLegSec, lastLegSec, avgPitSec, lastPitSec, paceSecPerMile,
        intake,
        legDurations, pitDurations, legDistances,
        status, projectedFinishSec,
        timed, endsAtMs, timeLeftSec, projectedMiles, projectedLaps, lapsDone,
        goal: g, goalStatus, goalMarginSec, goalGapMi, goalMet,
        stoppedAt: (timed || dropped) ? (runner.stoppedAt || null) : null,
        dropped, droppedOnCourse: dropped && !!inProgressLeg,
        backyard: course.isBackyard(cfg), won: course.isBackyard(cfg) && !!runner.won,
        inPit: inPit && !dropped, inProgressLeg: !!inProgressLeg && !dropped,
        liveSince, liveLegIndex
      };
    },

    // Derives "what should the runner press next" from their legs.
    // For both course types: the leg array's last entry tells us whether
    // they're on course or in aid.
    // What the per-hour figures can honestly claim, given what was logged.
    //
    // Intake is only ever what somebody entered, and a runner racing alone
    // stops entering it long before they stop eating: on the Sangre de Cristo
    // 100 the log ended after leg 11 with thirteen hours to go. Dividing a
    // fixed total by an ever longer clock then reads as falling further behind
    // on everything, which is the one thing the log cannot know. So once a
    // finished leg has nothing on it after the last one that did, the rate is
    // taken over the legs up to that one, and the caller says so.
    //
    // throughLeg is null while the log is current, and also when nothing has
    // been logged at all: zeros there are the prompt to start, not a gap.
    loggedIntake(runner, cfg) {
      const legs = ((runner && runner.legs) || [])
        .filter(l => l && l.startTime && l.endTime)
        .sort((a, b) => a.index - b.index);
      const metrics = fuel.metrics(cfg);
      const logged = l => metrics.some(m => +l[m.key] > 0) ||
        Object.keys(l).some(k => k.startsWith('preset_') && +l[k] > 0);
      let last = -1;
      legs.forEach((l, n) => { if (logged(l)) last = n; });
      if (last < 0 || last === legs.length - 1) return { throughLeg: null };
      const upTo = legs.slice(0, last + 1);
      const hours = upTo.reduce((a, l) =>
        a + Math.max(0, (new Date(l.endTime) - new Date(l.startTime)) / 1000), 0) / 3600;
      const perHour = {};
      for (const m of metrics) {
        const total = upTo.reduce((a, l) => a + (+l[m.key] || 0), 0);
        perHour[m.key] = hours > 0 ? total / hours : 0;
      }
      return { throughLeg: legs[last].index, perHour, hours };
    },

    // The per-hour gauges, for every page that draws them (asked for on
    // 2026-11-20). Normally the rate is over finished legs, because on a
    // crewed race the fuel goes in at the aid station, onto the leg just run:
    // counting the open leg's clock with nothing on it yet would sag the
    // gauge all leg and jump it at the next stop.
    //
    // A solo racer logs as they go, from their own screen, and needs to see
    // that land. So once the leg they are on has anything logged on it, it
    // counts live: its fuel and its time so far, beside the finished legs'.
    // That is the signal, rather than a setting, because it is exactly what
    // a solo racer does and what a crewed race does not, and a crewed racer
    // who taps a gel mid-leg sees it move too.
    //
    // In the first hour on course the rate is held against an hour rather
    // than the minutes so far, so a gel at minute three fills a bar towards
    // the first hour's goal instead of reading 2,000 an hour. Past the hour
    // it is the plain rate, and the two meet at exactly one hour.
    //
    // Returns { perHour, raceHours, live, firstHour, throughLeg }: raceHours
    // is the clock the goal (and its hour bands) is read at, throughLeg is
    // loggedIntake's "the log stopped here" and only ever set when not live.
    intakeRate(runner, cfg, now) {
      const c = compute.runner(runner, cfg);
      const metrics = fuel.metrics(cfg);
      const seen = backyard.view(cfg, runner);
      const legs = ((seen && seen.legs) || []).filter(l => l && l.startTime);
      const open = c.inProgressLeg ? legs.find(l => !l.endTime) : null;
      const hasFuel = l => metrics.some(m => +l[m.key] > 0) ||
        Object.keys(l).some(k => k.startsWith('preset_') && +l[k] > 0);
      if (open && hasFuel(open)) {
        const t = now != null ? +new Date(now) : Date.now();
        const openHours = Math.max(0, (t - new Date(open.startTime)) / 3600e3);
        const done = legs.filter(l => l.endTime);
        const hours = done.reduce((a, l) =>
          a + Math.max(0, (new Date(l.endTime) - new Date(l.startTime)) / 3600e3), 0) + openHours;
        const over = Math.max(hours, 1);
        const perHour = {};
        for (const m of metrics) {
          const total = done.concat([open]).reduce((a, l) => a + (+l[m.key] || 0), 0);
          perHour[m.key] = total / over;
        }
        // completedRaceSec already holds the stop before this leg.
        const raceHours = (c.completedRaceSec || 0) / 3600 + openHours;
        return { perHour, raceHours, live: true, firstHour: hours < 1, throughLeg: null };
      }
      const logged = compute.loggedIntake(runner, cfg);
      const perHour = {};
      for (const m of metrics) {
        perHour[m.key] = logged.throughLeg != null
          ? ((logged.perHour || {})[m.key] || 0)
          : ((c.intake[m.key] || {}).perHour || 0);
      }
      return { perHour, raceHours: (c.completedRaceSec || 0) / 3600, live: false, firstHour: false,
        throughLeg: logged.throughLeg };
    },

    nextActionFor(runner, cfg) {
      runner = backyard.view(cfg, runner);
      const legs = (runner.legs || []).slice().sort((a, b) => a.index - b.index);
      const totalLegs = course.legCountFor(cfg, runner);
      if (!legs.length) {
        return { state: 'idle', currentLegIndex: 0, nextAction: 'out', nextLegIndex: 1, lastTs: null };
      }
      // Out of the race: nothing left to press. Read as finished by every
      // page that asks only "is there a next action", with `dropped` for the
      // ones that say which.
      if (course.dropped(cfg, runner)) {
        const at = legs.reduce((m, l) => (l.startTime || l.endTime) ? Math.max(m, l.index || 0) : m, 0);
        const open = legs.some(l => l.index === at && l.startTime && !l.endTime);
        return { state: 'finished', dropped: true, droppedOnCourse: open, currentLegIndex: at,
          nextAction: null, nextLegIndex: null, lastTs: runner.stoppedAt };
      }
      const events = [];
      for (const l of legs) {
        if (l.startTime) events.push({ ts: new Date(l.startTime).getTime(), idx: l.index, action: 'out', seq: 0, raw: l.startTime });
        if (l.endTime)   events.push({ ts: new Date(l.endTime).getTime(),   idx: l.index, action: 'in',  seq: 1, raw: l.endTime });
      }
      // By place in the race, not by the clock. The last thing that happened
      // is the latest event on the furthest leg, whatever the times say, which
      // is how compute.runner has always read it. Sorted by time, a send-off
      // corrected to a minute before the arrival made the arrival the "last"
      // event again: the card flipped back to In Pit and the button offered a
      // send-off that had already been made.
      events.sort((a, b) => (a.idx - b.idx) || (a.seq - b.seq));
      const last = events[events.length - 1] || null;
      let bestTs = last ? last.raw : null;
      let bestAction = last ? last.action : null;
      let bestIdx = last ? last.idx : null;
      if (!bestTs) {
        return { state: 'idle', currentLegIndex: 0, nextAction: 'out', nextLegIndex: 1, lastTs: null };
      }
      if (bestAction === 'out') {
        return { state: 'on-course', currentLegIndex: bestIdx, nextAction: 'in', nextLegIndex: bestIdx, lastTs: bestTs };
      }
      // bestAction === 'in'
      if (bestIdx >= totalLegs) {
        return { state: 'finished', currentLegIndex: bestIdx, nextAction: null, nextLegIndex: null, lastTs: bestTs };
      }
      return { state: 'in-pit', currentLegIndex: bestIdx, nextAction: 'out', nextLegIndex: bestIdx + 1, lastTs: bestTs };
    },

    // Estimates a runner's current cumulative position along the course.
    // idle → 0; finished → full distance; in-pit / at an aid → exact aid
    // mileage; on-course → interpolated along the current leg from average
    // pace (a projection, flagged with est:true, not a GPS fix).
    // Returns { courseMi, state, est }.
    predictedMileage(runner, cfg) {
      runner = backyard.view(cfg, runner);
      const c = compute.runner(runner, cfg);
      const next = compute.nextActionFor(runner, cfg);
      const totalMi = course.totalDistanceMi(cfg);
      // On a loop course: the lap the position is on, and the lap they are
      // running or about to start, which in the pit between two laps is the
      // next one. The map draws the dot on the first and lights up the loop
      // of the second.
      const lapOf = (i) => { const d = i ? course.legAt(cfg, i) : null; return d && d.lap ? d.lap : null; };
      if (next.state === 'idle') return { courseMi: 0, state: 'idle', est: false, lap: lapOf(1), nextLap: lapOf(1) };
      // Dropped: where they got to, not the finish they did not reach. At a
      // station that is the station; out on a leg it is the start of it,
      // which is the last place anybody saw them.
      if (next.dropped) {
        const def = course.legAt(cfg, next.currentLegIndex);
        const mi = !def ? c.milesDone : next.droppedOnCourse ? def.cumulativeMi - (+def.distanceMi || 0) : def.cumulativeMi;
        return { courseMi: mi, state: 'finished', dropped: true, est: false, lap: lapOf(next.currentLegIndex), nextLap: null };
      }
      if (next.state === 'finished') {
        return { courseMi: course.isTimed(cfg) ? c.milesDone : totalMi, state: 'finished', est: false,
          lap: lapOf(next.currentLegIndex), nextLap: null };
      }
      if (next.state === 'in-pit') {
        const def = course.legAt(cfg, next.currentLegIndex);
        return {
          courseMi: def ? def.cumulativeMi : c.milesDone,
          state: 'in-pit', est: false,
          atAid: (def && def.toAid) || null,
          lap: lapOf(next.currentLegIndex), nextLap: lapOf(next.nextLegIndex) || lapOf(next.currentLegIndex)
        };
      }
      const lap = lapOf(next.currentLegIndex);
      const def = course.legAt(cfg, next.currentLegIndex);
      if (!def) return { courseMi: c.milesDone, state: 'on-course', est: true, lap, nextLap: lap };
      const legStartMi = def.cumulativeMi - def.distanceMi;
      const leg = (runner.legs || []).find(l =>
        l.index === next.currentLegIndex && l.startTime && !l.endTime);
      if (!leg) return { courseMi: legStartMi, state: 'on-course', est: true, lap, nextLap: lap };
      const elapsed = (Date.now() - new Date(leg.startTime).getTime()) / 1000;
      // To the next check-in, which for a racer who checks in only at the
      // pit is the end of the lap rather than the end of this leg.
      const stopDef = course.legAt(cfg, checkIns.stop(cfg, runner, next.currentLegIndex)) || def;
      const span = Math.max(0, stopDef.cumulativeMi - legStartMi) || def.distanceMi;
      let frac = 0;
      const pace = c.paceSecPerMile || compute.startingPace(runner, cfg);
      if (pace && span > 0) {
        frac = Math.max(0, Math.min(1, elapsed / (pace * span)));
      }
      return { courseMi: legStartMi + frac * span, state: 'on-course', est: true, lap, nextLap: lap };
    },

    // A pace to place a racer by before they have one of their own, which is
    // every racer on the first leg: their pace comes from finished legs, so
    // until the first check-in every dot on the map sat at the start (seen at
    // Dinosaur Valley 100K, 2026-11-21). Their goal if they set one; otherwise
    // three quarters of the cutoff, roughly where a finisher lands, which is
    // only ever an estimate and is replaced by their real pace at the first
    // aid station. Seconds per mile, or null when neither is known.
    startingPace(runner, cfg) {
      const totalMi = course.totalDistanceMi(cfg);
      const cut = num(cfg && cfg.cutoffs && cfg.cutoffs.totalHours);
      const g = goal.of(cfg, runner);
      if (course.isTimed(cfg)) {
        return g && g.mi > 0 && cut > 0 ? cut * 3600 / g.mi : null;
      }
      if (!(totalMi > 0)) return null;
      if (g && g.hours) return g.hours * 3600 / totalMi;
      return cut > 0 ? cut * 3600 * 0.75 / totalMi : null;
    }
  };

  // ---------- GPX ----------
  const gpx = {
    // A course that passes the same aid station four times puts four dots on
    // the map a few metres apart, which reads as four stations rather than as
    // one visited four times. This groups the ones that are plainly the same
    // place and hands back a single point for each.
    //
    // Single-link at a fixed radius: A joins a group if it is close to any
    // member, not only to the first one seen, so a chain of passes spread over
    // a couple of hundred metres still comes out as one station. The default
    // radius is generous next to GPS noise and the nearest-track-point lookup,
    // and tight next to any two aid stations a race would actually pitch
    // separately.
    //
    // The point is the median of the members rather than the mean, so one pass
    // whose nearest track point landed up the trail moves the dot by nothing.
    clusterStops(stops, meters) {
      const R = meters == null ? 250 : meters;
      const list = (stops || []).filter(s => s && isFinite(s.lat) && isFinite(s.lon));
      const groups = [];
      for (const s of list) {
        const hit = groups.find(g => g.members.some(m =>
          gpx.haversine(m.lat, m.lon, s.lat, s.lon) * 1609.34 <= R));
        if (hit) hit.members.push(s);
        else groups.push({ members: [s] });
      }
      const median = (nums) => {
        const a = nums.slice().sort((x, y) => x - y);
        const i = Math.floor(a.length / 2);
        return a.length % 2 ? a[i] : (a[i - 1] + a[i]) / 2;
      };
      for (const g of groups) {
        g.lat = median(g.members.map(m => m.lat));
        g.lon = median(g.members.map(m => m.lon));
      }
      return groups;
    },

    haversine(lat1, lon1, lat2, lon2) {
      const R = 3958.8; // miles
      const toRad = d => d * Math.PI / 180;
      const dLat = toRad(lat2 - lat1);
      const dLon = toRad(lon2 - lon1);
      const a = Math.sin(dLat/2)**2 +
        Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon/2)**2;
      return 2 * R * Math.asin(Math.sqrt(a));
    },

    // Parse GPX XML into [{lat, lon, ele (meters), dist (miles cum)}].
    parse(xmlText) {
      const xml = new DOMParser().parseFromString(xmlText, 'text/xml');
      if (xml.querySelector('parsererror')) throw new Error('Invalid GPX');
      const trkpts = Array.from(xml.querySelectorAll('trkpt'));
      if (!trkpts.length) throw new Error('GPX has no trkpt points');
      const pts = trkpts.map(p => {
        const eleEl = p.querySelector('ele');
        return {
          lat: parseFloat(p.getAttribute('lat')),
          lon: parseFloat(p.getAttribute('lon')),
          ele: eleEl ? parseFloat(eleEl.textContent) : 0
        };
      });
      pts[0].dist = 0;
      let cum = 0;
      for (let i = 1; i < pts.length; i++) {
        cum += gpx.haversine(pts[i-1].lat, pts[i-1].lon, pts[i].lat, pts[i].lon);
        pts[i].dist = cum;
      }
      return pts;
    },

    metersToFeet(m) { return m * 3.28084; },

    // A change is only banked once it clears this much from the last committed
    // elevation. Summing every raw delta measures the file, not the course: a
    // denser or noisier trace of the same route returns a bigger number with no
    // ceiling. Two GPX files of Sangre de Cristo, same summits to within 30 ft,
    // gave 15,465 and 26,685 ft that way; the denser one sampled every 39 ft
    // instead of 106 and wiggled four times as much over any 100 ft of trail,
    // and every wiggle was banked as climb.
    //
    // 15 ft is chosen to sit above that noise and below real terrain. It takes
    // about 20% off a noisy trace and about 4% off a clean one, which is the
    // right shape: it removes jitter, not hills. It does not make the two files
    // agree, and nothing would. Where a course has a published climb figure,
    // that number is better than any arithmetic over a GPX, so a value entered
    // by hand always wins over this one.
    ELEV_NOISE_FT: 15,

    // Gain and loss over the cumulative-mileage range [fromMi, toMi].
    elevationBetween(pts, fromMi, toMi) {
      const thresh = gpx.ELEV_NOISE_FT / 3.28084;   // to metres, as pts are
      let gainM = 0, lossM = 0;
      let ref = null;
      for (const p of pts) {
        if (p.dist < fromMi) continue;
        if (p.dist > toMi) break;
        if (ref === null) { ref = p.ele; continue; }
        const dz = p.ele - ref;
        if (dz > thresh) { gainM += dz; ref = p.ele; }
        else if (dz < -thresh) { lossM += -dz; ref = p.ele; }
      }
      return {
        gainFt: Math.round(gpx.metersToFeet(gainM)),
        lossFt: Math.round(gpx.metersToFeet(lossM))
      };
    },

    totalDistanceMi(pts) { return pts.length ? pts[pts.length - 1].dist : 0; },

    totalElevation(pts) {
      return gpx.elevationBetween(pts, 0, gpx.totalDistanceMi(pts) + 1);
    }
  };

  // ---------- account bar ----------
  // Puts the account menu in the top right of header.site, level with the
  // wordmark. It used to be its own strip above the header carrying the signed
  // in address, but the menu shows the address, so a whole row was being spent
  // on a repeat.
  // on every page. In direct/PAT mode (no proxy) it stays hidden, since there
  // are no accounts. Auto-mounts on DOM ready; also exposed for manual calls.

  // ---------- modals ----------
  // Builds a fresh modal overlay; returns refs. close() removes it from the DOM.
  function createModal(title, primaryLabel) {
    const overlay = document.createElement('div');
    overlay.className = 'modal-overlay';
    overlay.innerHTML =
      '<div class="modal-box" role="dialog" aria-modal="true">' +
        '<div class="modal-title"></div>' +
        '<div class="modal-body"></div>' +
        '<div class="modal-msg"></div>' +
        '<div class="modal-actions">' +
          '<button type="button" class="btn modal-cancel">Cancel</button>' +
          '<button type="button" class="btn primary modal-primary"></button>' +
        '</div>' +
      '</div>';
    overlay.querySelector('.modal-title').textContent = title;
    overlay.querySelector('.modal-primary').textContent = primaryLabel;
    document.body.appendChild(overlay);
    const close = () => overlay.remove();
    overlay.addEventListener('click', e => { if (e.target === overlay) close(); });
    overlay.querySelector('.modal-cancel').addEventListener('click', close);
    return {
      overlay,
      body: overlay.querySelector('.modal-body'),
      msg: overlay.querySelector('.modal-msg'),
      primary: overlay.querySelector('.modal-primary'),
      setMsg(text, cls) { overlay.querySelector('.modal-msg').textContent = text; overlay.querySelector('.modal-msg').className = 'modal-msg ' + (cls || ''); },
      close
    };
  }

  // Change-password modal: opened from the account bar.
  // ---------- feedback ----------
  // A form that works with no signal, because the person most worth hearing
  // from is often the one who has none. A report that cannot be sent is held
  // on the device and goes out when the signal does.
  const feedback = {
    KEY: 'so:feedback',

    // The number bumped on every change to race-core, read off the script tag
    // that loaded it. It is the one thing that says which build somebody was
    // actually running, which is the difference between a report you can act
    // on and one you cannot.
    version() {
      const el = document.querySelector('script[src*="race-core.js"]');
      const m = el && /[?&]v=([\w.-]+)/.exec(el.getAttribute('src') || '');
      return m ? 'v' + m[1] : 'unknown';
    },

    context() {
      let queued = 0;
      try { queued = queue.pending().length; } catch (e) {}
      return {
        page: String(location.pathname + location.search).slice(0, 300),
        race: (typeof qs === 'function' ? qs('id') : null) || '',
        version: feedback.version(),
        offline: (typeof navigator !== 'undefined' && navigator.onLine === false) || offline.stale,
        queued
      };
    },

    held() {
      if (typeof localStorage === 'undefined') return [];
      try { const a = JSON.parse(localStorage.getItem(feedback.KEY) || '[]'); return Array.isArray(a) ? a : []; }
      catch (e) { return []; }
    },
    hold(row) {
      if (typeof localStorage === 'undefined') return;
      // Ten is already more than anyone writes in one outage, and the cap
      // stops a broken send loop from filling a phone.
      try { localStorage.setItem(feedback.KEY, JSON.stringify([...feedback.held(), row].slice(-10))); }
      catch (e) {}
    },
    setHeld(rows) {
      if (typeof localStorage === 'undefined') return;
      try {
        if (rows.length) localStorage.setItem(feedback.KEY, JSON.stringify(rows));
        else localStorage.removeItem(feedback.KEY);
      } catch (e) {}
    },

    // Sends, or holds it for later and says which happened.
    async send(row) {
      try { await api.sendFeedback(row); return true; }
      catch (e) {
        // A rejection is the point of the queue; a refusal is not. A message
        // the server will never accept must not be retried forever.
        if (e && e.status && e.status !== 429) throw e;
        feedback.hold(row);
        return false;
      }
    },

    // Anything held, on the next load and whenever the signal returns.
    async flush() {
      const rows = feedback.held();
      if (!rows.length) return;
      const left = [];
      for (const row of rows) {
        try { await api.sendFeedback(row); }
        catch (e) { if (!e || !e.status || e.status === 429) left.push(row); }
      }
      feedback.setHeld(left);
    }
  };

  // The newest report this admin has looked at, per device. Deliberately not
  // stored on the account: it is a nudge, not a record, and two admins on two
  // phones each wanting their own unread mark is the behaviour you want.
  feedback.SEEN_KEY = 'so:fb-seen';
  feedback.seen = function () {
    if (typeof localStorage === 'undefined') return '';
    try { return localStorage.getItem(feedback.SEEN_KEY) || ''; } catch (e) { return ''; }
  };
  feedback.markSeen = function (newest) {
    if (typeof localStorage === 'undefined' || !newest) return;
    try { localStorage.setItem(feedback.SEEN_KEY, newest); } catch (e) {}
  };

  // Reporting something objectionable on a race or one of its photos
  // (2026-12-06, for Google Play's rules on what people post). It goes to the
  // admins, who look; nothing is hidden on a report's say-so.
  const REPORT_REASONS = [
    ['inappropriate', 'Nudity, violence or something else inappropriate'],
    ['harassment', 'Harassment, hate or bullying'],
    ['private', "Someone's private information"],
    ['spam', 'Spam or a scam'],
    ['other', 'Something else']
  ];
  function openReportModal(opts) {
    const o = opts || {};
    const photo = o.kind === 'photo';
    const esc = t => String(t == null ? '' : t).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
    const m = createModal(photo ? 'Report this photo' : 'Report this race', 'Send report');
    const s = auth.loadSession();
    const known = s && (s.email || s.username);
    m.body.innerHTML =
      `<p class="modal-lede">What is wrong with ${photo ? 'this photo' : 'this race'}? SendOff's admins look at every report.</p>` +
      '<div class="report-reasons" role="radiogroup" aria-label="What is wrong">' +
        REPORT_REASONS.map(([k, label]) =>
          `<label class="report-reason"><input type="radio" name="rpt-reason" value="${k}"> <span>${esc(label)}</span></label>`).join('') +
      '</div>' +
      '<label class="modal-field"><span>Anything else we should know (optional)</span>' +
        '<textarea id="rpt-details" rows="3" maxlength="1000"></textarea></label>' +
      (known ? '' : '<label class="modal-field"><span>Your email, if you want to hear back (optional)</span>' +
        '<input type="email" id="rpt-email" autocomplete="email" /></label>') +
      '<input type="text" id="rpt-website" tabindex="-1" autocomplete="off" aria-hidden="true" ' +
        'style="position:absolute;left:-9999px;width:1px;height:1px" />';
    m.primary.addEventListener('click', async () => {
      const picked = m.body.querySelector('input[name="rpt-reason"]:checked');
      if (!picked) return m.setMsg('Pick what is wrong.', 'err');
      const emailEl = m.body.querySelector('#rpt-email');
      m.primary.disabled = true; m.primary.textContent = 'Sending…';
      try {
        await api.report({ kind: photo ? 'photo' : 'race', slug: o.slug, photoId: o.photoId || null,
          reason: picked.value, details: m.body.querySelector('#rpt-details').value.trim(),
          email: emailEl ? emailEl.value.trim() : '', website: m.body.querySelector('#rpt-website').value });
        m.body.innerHTML = '<p class="modal-lede">Thank you. An admin will look at it.</p>';
        m.primary.hidden = true;
        m.overlay.querySelector('.modal-cancel').textContent = 'Close';
        m.setMsg('', '');
      } catch (err) {
        m.setMsg(err.message || 'Could not send that. Try again, or write to info@sendoff.run.', 'err');
        m.primary.disabled = false; m.primary.textContent = 'Send report';
      }
    });
  }

  function openFeedbackModal() {
    const held = feedback.held().length;
    const ctx = feedback.context();
    const m = createModal('Send feedback', 'Send');
    const s = auth.loadSession();
    const known = s && (s.email || s.username);
    // Only claim what is actually gathered. The race comes off the address of
    // the page, so the hub, the wizard and the admin page have no race to send:
    // telling somebody there not to describe it would lose the one thing the
    // report needs most.
    const lede = ctx.race
      ? 'The page, the race and the version go with it, so no need to describe those.'
      : 'The page and the version go with it. If this is about a particular race, say which.';
    m.body.innerHTML =
      '<p class="modal-lede">What happened, and what did you expect instead? ' + lede + '</p>' +
      '<label class="modal-field"><span>What happened</span>' +
        '<textarea id="fb-msg" rows="5" placeholder="The crew page would not…"></textarea></label>' +
      (known
        ? `<p class="modal-hint">Sent as ${esc(known)}.</p>`
        : '<label class="modal-field"><span>Your email, if you want a reply</span>' +
            '<input type="email" id="fb-email" autocomplete="email" placeholder="optional" /></label>') +
      // Never shown to a person; anything in it came from a bot.
      '<input type="text" id="fb-website" tabindex="-1" autocomplete="off" aria-hidden="true" ' +
        'style="position:absolute;left:-9999px;width:1px;height:1px" />' +
      (held ? `<p class="modal-hint">${held} earlier note${held > 1 ? 's' : ''} still waiting to send.</p>` : '');

    const submit = async () => {
      const message = m.body.querySelector('#fb-msg').value.trim();
      if (message.length < 3) return m.setMsg('Tell us what happened.', 'err');
      const emailEl = m.body.querySelector('#fb-email');
      const row = {
        message,
        email: known || (emailEl ? emailEl.value.trim() : ''),
        website: m.body.querySelector('#fb-website').value,
        writtenAt: new Date().toISOString(),
        // Re-read rather than reused: the queue may have moved, and the device
        // may have lost signal, between opening the box and pressing send.
        ...feedback.context()
      };
      m.primary.disabled = true; m.primary.textContent = 'Sending…';
      try {
        const sent = await feedback.send(row);
        m.setMsg(sent ? 'Sent. Thank you.'
                      : 'No signal. Saved on this phone and it will send itself later.', 'ok');
        setTimeout(m.close, sent ? 1200 : 2200);
      } catch (err) {
        m.setMsg(err.message || 'Could not send that.', 'err');
        m.primary.disabled = false; m.primary.textContent = 'Send';
      }
    };
    m.primary.addEventListener('click', submit);
    m.body.querySelector('#fb-msg').focus();
  }

  function openPasswordModal() {
    const m = createModal('Change password', 'Change password');
    m.body.innerHTML =
      '<label class="modal-field"><span>Current password</span>' +
        '<input type="password" id="pw-current" autocomplete="current-password" /></label>' +
      '<label class="modal-field"><span>New password</span>' +
        '<input type="password" id="pw-new" autocomplete="new-password" /></label>' +
      '<label class="modal-field"><span>Confirm new password</span>' +
        '<input type="password" id="pw-confirm" autocomplete="new-password" /></label>';
    const submit = async () => {
      const cur = m.body.querySelector('#pw-current').value;
      const nw = m.body.querySelector('#pw-new').value;
      const cf = m.body.querySelector('#pw-confirm').value;
      if (!cur || !nw) return m.setMsg('All fields are required.', 'err');
      if (nw.length < 8) return m.setMsg('New password must be at least 8 characters.', 'err');
      if (nw !== cf) return m.setMsg("New passwords don't match.", 'err');
      m.primary.disabled = true; m.primary.textContent = 'Saving…';
      try {
        const changed = await api.changePassword(cur, nw);
        // Changing the password ends every session signed in before it, this
        // one included, so the answer carries a new one for this device.
        // Without it the next thing this page did was "Session expired".
        if (changed && changed.token) {
          const had = auth.loadSession() || {};
          auth.saveSession({ ...had, session: changed.token, role: changed.role || had.role,
            email: changed.email || had.email, expiresAt: changed.expiresAt || had.expiresAt });
        }
        m.setMsg('Password changed. Other devices signed in to this account are signed out.', 'ok');
        setTimeout(m.close, 1200);
      } catch (err) {
        m.setMsg(err.message || 'Could not change password.', 'err');
        m.primary.disabled = false; m.primary.textContent = 'Change password';
      }
    };
    m.primary.addEventListener('click', submit);
    m.body.querySelector('#pw-confirm').addEventListener('keydown', e => { if (e.key === 'Enter') submit(); });
    m.body.querySelector('#pw-current').focus();
  }

  // The Account box: who you are signed in as, and every way you can sign in.
  // A password always, Google and Facebook when this site offers them or one
  // is still connected. Connecting runs the same check signing in does and
  // needs the same address; taking one off is one tap, because the password
  // is always there to fall back on.
  function openAccountModal() {
    const m = createModal('Account', 'Done');
    m.overlay.querySelector('.modal-cancel').hidden = true;
    m.primary.addEventListener('click', m.close);
    m.body.innerHTML = '<p class="acct-who">Loading…</p>';
    const when = iso => iso ? new Date(iso).toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' }) : '';
    const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c =>
      ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
    const LABEL = { google: 'Google', facebook: 'Facebook' };
    let state = null;

    const row = (name, status, action) =>
      `<div class="acct-row"><div class="acct-row-main"><b>${name}</b><span>${status}</span></div>${action}</div>`;
    const providerRow = (p) => {
      const link = state[p];
      if (!link && !(state.available && state.available[p])) return '';
      if (link) {
        return row(LABEL[p], `Connected${link.linkedAt ? ' since ' + esc(when(link.linkedAt)) : ''}`,
          `<button type="button" class="btn" data-acct-remove="${p}">Disconnect</button>`);
      }
      const connect = p === 'google'
        ? '<div class="signin-google acct-connect" hidden><div class="gsi-btn"></div></div>'
        : '<button type="button" class="signin-fb acct-connect" hidden>' + FB_MARK + '<span>Connect Facebook</span></button>';
      return row(LABEL[p], 'Not connected', '') + connect;
    };

    const via = async (p, fn) => {
      m.setMsg(`Connecting ${LABEL[p]}…`, 'ok');
      try {
        await fn();
        await load();
        m.setMsg(`${LABEL[p]} connected. You can sign in with it now.`, 'ok');
      } catch (err) { m.setMsg(err.message || `Could not connect ${LABEL[p]}.`, 'err'); }
    };

    // The plan, and paying for it (2026-11-23). Drawn only when the worker
    // says billing applies to this account: switched on for them, or a
    // subscription they already have. Everything about money happens on
    // Stripe's own pages; this only sends them there.
    function planRows() {
      const b = state.billing;
      if (!b || !b.enabled) return '';
      const sub = b.subscription;
      const until = sub && sub.currentPeriodEnd ? esc(when(sub.currentPeriodEnd)) : '';
      const status = !sub ? (b.plan === 'pro' ? 'Pro' : 'Free')
        : sub.status === 'past_due' ? 'Pro · the last payment did not go through, Stripe is trying again'
        : sub.status === 'trialing'
          ? `Pro trial${sub.trialEnd ? ` · ends ${esc(when(sub.trialEnd))}` : ''}${sub.cancelAtPeriodEnd ? '' : `, then by the ${esc(sub.interval || 'month')}`}`
        : sub.status === 'active'
          ? `Pro, by the ${esc(sub.interval || 'month')}${until ? (sub.cancelAtPeriodEnd ? ` · ends ${until}` : ` · renews ${until}`) : ''}`
        : `${b.plan === 'pro' ? 'Pro' : 'Free'} · subscription ${esc(sub.status)}`;
      // Inside a store app, the plan is shown and nothing is sold or managed
      // here (see app.kind).
      const inApp = !!app.kind();
      // A first subscription starts with the free trial (2026-12-05).
      const trial = +b.trialDays || 0;
      const ups = b.canSubscribe && !inApp ? (b.intervals || []).map(iv =>
        `<button type="button" class="btn primary" data-acct-upgrade="${esc(iv)}">${trial
          ? `Try Pro free for ${trial} days, then by the ${esc(iv)}` : `Pro, by the ${esc(iv)}`}</button>`).join(' ') : '';
      const trialNote = trial
        ? `No card is needed to start. Add one before the ${trial} days are up to stay on Pro; if you don't, the trial just ends and nothing is charged. `
        : '';
      return '<div class="acct-h">Plan</div>' +
        row('Plan', status, b.canManage && !inApp ? '<button type="button" class="btn" data-acct-billing>Manage billing</button>' : '') +
        (ups ? `<div class="acct-plan-actions">${ups}</div>` +
          `<p class="acct-note">${trialNote}Payment is taken by Stripe, on its own page. SendOff never sees your card. ` +
          '<a href="/privacy#payments">What Stripe is sent</a>.</p>' : '');
    }

    function render() {
      m.body.innerHTML =
        `<p class="acct-who">Signed in as <b>${esc(state.email)}</b></p>` +
        planRows() +
        '<div class="acct-h">Sign-in methods</div>' +
        row('Password', 'Always on', '<button type="button" class="btn" data-acct-password>Change</button>') +
        providerRow('google') + providerRow('facebook') +
        '<p class="acct-note">Google and Facebook can only connect when the email on them is the one above. ' +
          '<a href="/privacy">What they share</a>.</p>' +
        // Asked for ahead of the app stores, which both require it.
        '<div class="acct-h acct-h-gap">Delete account</div>' +
        row('Delete account', 'Everything on it, and the races you made', '<button type="button" class="btn danger" data-acct-delete>Delete</button>');
      const g = m.body.querySelector('.signin-google.acct-connect');
      if (g) mountGoogleButton(g, (credential) => {
        if (!credential) return m.setMsg('Google did not send a sign-in. Try again.', 'err');
        via('google', () => api.connectGoogle(credential));
      });
      const f = m.body.querySelector('.signin-fb.acct-connect');
      if (f) mountFacebookButton(f, (token) => via('facebook', () => api.connectFacebook(token)),
        () => m.setMsg('Facebook was cancelled.', 'err'));
    }

    async function load() {
      state = await api.authLinks();
      // A worker without billing, or one that cannot be asked, is no plan
      // section rather than an error on a screen that is about sign-in.
      try { state.billing = await api.billing(); } catch (e) { state.billing = null; }
      render();
    }

    m.body.addEventListener('click', async (e) => {
      if (e.target.closest('[data-acct-password]')) { m.close(); openPasswordModal(); return; }
      if (e.target.closest('[data-acct-delete]')) { m.close(); openDeleteAccountModal(); return; }
      const up = e.target.closest('[data-acct-upgrade]'), mg = e.target.closest('[data-acct-billing]');
      if (up || mg) {
        const btn = up || mg;
        btn.disabled = true;
        m.setMsg('Opening Stripe…', 'ok');
        try {
          const r = up ? await api.billingCheckout(up.dataset.acctUpgrade) : await api.billingPortal();
          if (r && r.url) { location.href = r.url; return; }
          throw new Error('Stripe did not send a page to go to.');
        } catch (err) { btn.disabled = false; m.setMsg(err.message || 'Could not open Stripe.', 'err'); }
        return;
      }
      const rm = e.target.closest('[data-acct-remove]');
      if (!rm) return;
      const p = rm.dataset.acctRemove;
      if (!confirm(`Disconnect ${LABEL[p]}? You can still sign in with your password, and connect it again later.`)) return;
      rm.disabled = true;
      try {
        await api.removeAuthLink(p);
        await load();
        m.setMsg(`${LABEL[p]} disconnected.`, 'ok');
      } catch (err) { rm.disabled = false; m.setMsg(err.message || 'Could not disconnect.', 'err'); }
    });

    load().catch(err => {
      m.body.innerHTML = '';
      m.setMsg(err.message || 'Could not load your account.', 'err');
    });
  }

  // Deleting your own account (2026-12-04, ahead of the app stores). It says
  // what goes before anything does: the account, and the races you made by
  // name, since other people may be on them and the way to keep one is to
  // ask for it to be handed over first. The password again, so a phone left
  // signed in on an aid station table cannot do this.
  function openDeleteAccountModal() {
    const m = createModal('Delete your account', 'Delete my account');
    const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c =>
      ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
    // Red text and border, as DESIGN.md has a button that cannot be undone,
    // rather than the filled teal of the thing a screen exists for.
    m.primary.classList.remove('primary');
    m.primary.classList.add('danger');
    m.primary.disabled = true;
    m.body.innerHTML = '<p class="acct-who">Checking what goes with it…</p>';
    let preview = null;
    const draw = () => {
      const made = preview.racesMade || [];
      m.body.innerHTML =
        `<p class="acct-who">This deletes <b>${esc(preview.email)}</b> and everything on it: your profile, ` +
          'your results, your username and any Google or Facebook link. It cannot be undone.</p>' +
        (made.length
          ? `<p class="acct-note del-races">The ${made.length === 1 ? 'race you made is' : made.length + ' races you made are'} deleted with it, ` +
            'with everything logged on them, for everybody on them:</p>' +
            `<ul class="del-race-list">${made.map(r => `<li>${esc(r.name)}</li>`).join('')}</ul>` +
            '<p class="acct-note">To keep one for the people on it, ask <a href="mailto:info@sendoff.run">info@sendoff.run</a> ' +
            'to hand it to one of them before you delete your account.</p>'
          : '') +
        (preview.racesOn ? `<p class="acct-note">You come off the ${preview.racesOn === 1 ? 'race' : preview.racesOn + ' races'} you were crew or following on.</p>` : '') +
        (preview.paidSubscription
          ? '<p class="acct-note del-blocked">You have a paid subscription. Cancel it from Manage billing in Account first, then come back here.</p>'
          : '<label class="modal-field"><span>Your password, to confirm</span>' +
            '<input type="password" id="del-me-pw" autocomplete="current-password" /></label>');
      const pw = m.body.querySelector('#del-me-pw');
      if (pw) {
        pw.addEventListener('input', () => { m.primary.disabled = !pw.value; });
        pw.focus({ preventScroll: true });
      }
    };
    api.deleteMePreview().then(p => { preview = p; draw(); })
      .catch(err => { m.body.innerHTML = ''; m.setMsg(err.message || 'Could not check your account.', 'err'); });
    m.primary.addEventListener('click', async () => {
      const pw = m.body.querySelector('#del-me-pw');
      if (!pw || !pw.value || !preview) return;
      m.primary.disabled = true;
      m.setMsg('Deleting…', 'ok');
      try {
        await api.deleteMe(pw.value, (preview.racesMade || []).map(r => r.slug));
        auth.logout();
        m.body.innerHTML = '<p class="acct-who">Your account is deleted. Thank you for using SendOff.</p>';
        m.setMsg('', 'ok');
        m.primary.textContent = 'Done';
        m.primary.classList.remove('danger');
        m.primary.classList.add('primary');
        m.primary.disabled = false;
        m.primary.onclick = () => { location.href = '/'; };
      } catch (err) {
        // The list changed under them: show the new one rather than delete
        // races they have not seen.
        if (err.body && err.body.racesMade) { preview.racesMade = err.body.racesMade; draw(); }
        m.primary.disabled = !(m.body.querySelector('#del-me-pw') || {}).value;
        m.setMsg(err.message || 'Could not delete the account.', 'err');
      }
    });
  }

  // Your fuelling defaults and the notes a crew would otherwise be told at the
  // trailhead and forget by mile 30. Per account, not per race, because a
  // runner's stomach does not reset between events.
  //
  // The fields are the built-in three, since a profile is not attached to any
  // one race and cannot know what a given race chose to track. A race that
  // tracks carbs will simply not find a default for them here, which is the
  // honest answer rather than a guess.
  function escapeAttrLite(v) {
    return String(v == null ? '' : v)
      .replace(/&/g, '&amp;').replace(/"/g, '&quot;')
      .replace(/</g, '&lt;').replace(/>/g, '&gt;');
  }

  function openProfileModal() {
    const m = createModal('Your profile', 'Save profile');
    const metrics = fuel.metrics(null);
    m.body.innerHTML =
      '<p class="modal-hint" id="prof-loading">Loading\u2026</p>' +
      '<div id="prof-form" style="display:none">' +
        '<label class="modal-field"><span>First name</span>' +
          '<input type="text" id="prof-first" autocomplete="given-name" placeholder="e.g. Jason" /></label>' +
        '<label class="modal-field"><span>Last name</span>' +
          '<input type="text" id="prof-last" autocomplete="family-name" placeholder="e.g. Dupree" /></label>' +
        '<label class="modal-field"><span>Name your crew will see</span>' +
          '<input type="text" id="prof-name" autocomplete="nickname" placeholder="e.g. Jason" /></label>' +
        '<p class="modal-hint">Leave the last one blank and your crew sees your ' +
          'first and last name. Fill it in when the board should say something ' +
          'else: a nickname, or just a first name where two people share one.</p>' +
        '<p class="modal-hint">Default hourly targets. A new race starts from these; ' +
          'changing them later does not touch a race already set up.</p>' +
        metrics.map(mt =>
          `<label class="modal-field"><span>${escapeAttrLite(fuel.fieldLabel(mt))} / hr</span>` +
            `<input type="number" min="0" step="${mt.step}" data-prof-target="${mt.key}PerHour" /></label>`).join('') +
        '<p class="modal-hint">Hour bands, if what you can take changes as a race wears on. ' +
          'Leave this empty and the defaults above hold the whole way. ' +
          'A band only overrides what you fill in; the rest stay on the defaults.</p>' +
        '<div id="prof-bands"></div>' +
        '<button type="button" class="modal-addrow" id="prof-add-band">+ Add an hour band</button>' +
        '<label class="modal-field"><span>Notes for your crew</span>' +
          '<textarea id="prof-notes" rows="4" placeholder="What you want them to know without being asked. ' +
            'Allergies, what settles late, what to do when you go quiet."></textarea></label>' +
      '</div>';

    // Bands are edited here, on the person, because what a stomach does after
    // hour six belongs to the runner and not to any one race.
    let bands = [];
    function renderBands() {
      const host = m.body.querySelector('#prof-bands');
      host.innerHTML = bands.map((b, i) => `
        <div class="prof-band">
          <div class="prof-band-head">
            <span>From hour</span>
            <input type="number" min="0" step="0.25" data-band="${i}" data-bk="fromHour" value="${b.fromHour}" />
            <input type="text" data-band="${i}" data-bk="label" value="${escapeAttrLite(b.label || '')}" placeholder="what to call it" />
            <button type="button" class="prof-band-del" data-band-del="${i}" aria-label="Remove band">\u00d7</button>
          </div>
          <div class="prof-band-targets">
            ${metrics.map(mt => `<label><span>${escapeAttrLite(fuel.fieldLabel(mt))}</span>` +
              `<input type="number" min="0" step="${mt.step}" data-band="${i}" data-bt="${mt.key}PerHour" ` +
              `value="${b.targets[mt.key + 'PerHour'] ?? ''}" placeholder="\u2014" /></label>`).join('')}
          </div>
        </div>`).join('');
    }
    m.body.querySelector('#prof-add-band').addEventListener('click', () => {
      const last = bands.length ? bands[bands.length - 1].fromHour : -1;
      bands.push({ fromHour: last + 1 > 0 ? last + 1 : 0, label: '', targets: {} });
      renderBands();
    });
    m.body.querySelector('#prof-bands').addEventListener('input', (e) => {
      const i = e.target.dataset.band;
      if (i == null) return;
      const b = bands[+i];
      if (e.target.dataset.bk === 'fromHour') b.fromHour = e.target.value;
      else if (e.target.dataset.bk === 'label') b.label = e.target.value;
      else if (e.target.dataset.bt) {
        const v = e.target.value.trim();
        if (v === '') delete b.targets[e.target.dataset.bt];
        else b.targets[e.target.dataset.bt] = parseFloat(v) || 0;
      }
    });
    m.body.querySelector('#prof-bands').addEventListener('click', (e) => {
      const d = e.target.dataset.bandDel;
      if (d == null) return;
      bands.splice(+d, 1);
      renderBands();
    });

    const form = m.body.querySelector('#prof-form');
    const loading = m.body.querySelector('#prof-loading');
    m.primary.disabled = true;

    api.profile().then(({ profile }) => {
      m.body.querySelector('#prof-first').value = profile.firstName || '';
      m.body.querySelector('#prof-last').value = profile.lastName || '';
      m.body.querySelector('#prof-name').value = profile.displayName || '';
      m.body.querySelector('#prof-notes').value = profile.notes || '';
      for (const el of m.body.querySelectorAll('[data-prof-target]')) {
        const v = (profile.targets || {})[el.dataset.profTarget];
        el.value = (v == null ? '' : v);
      }
      bands = (profile.phaseTargets || []).map(b => ({
        fromHour: b.fromHour, label: b.label || '', targets: { ...(b.targets || {}) }
      }));
      renderBands();
      loading.style.display = 'none';
      form.style.display = '';
      m.primary.disabled = false;
      m.body.querySelector('#prof-first').focus();
    }).catch(err => {
      loading.textContent = '';
      m.setMsg(err.message || 'Could not load your profile.', 'err');
    });

    m.primary.addEventListener('click', async () => {
      const targets = {};
      for (const el of m.body.querySelectorAll('[data-prof-target]')) {
        const v = el.value.trim();
        if (v !== '') targets[el.dataset.profTarget] = parseFloat(v) || 0;
      }
      m.primary.disabled = true; m.primary.textContent = 'Saving\u2026';
      try {
        await api.saveProfile({
          firstName: m.body.querySelector('#prof-first').value,
          lastName: m.body.querySelector('#prof-last').value,
          displayName: m.body.querySelector('#prof-name').value,
          targets,
          phaseTargets: bands
            .filter(b => b.fromHour !== '' && b.fromHour != null)
            .map(b => ({ fromHour: +b.fromHour, label: b.label, targets: b.targets })),
          notes: m.body.querySelector('#prof-notes').value
        });
        m.setMsg('Profile saved.', 'ok');
        // A race keeps the racer name it was given, so a new name here does
        // not reach the races already made. Offer to carry it over, to the
        // races this account is the linked racer on and nowhere else.
        const name = (m.body.querySelector('#prof-name').value.trim() ||
          [m.body.querySelector('#prof-first').value.trim(), m.body.querySelector('#prof-last').value.trim()].filter(Boolean).join(' '));
        let stale = [];
        if (name) { try { stale = await racerNames.mine(name); } catch (e) { stale = []; } }
        if (!stale.length) { setTimeout(m.close, 1000); return; }
        offerRacerNameSync(m, name, stale);
      } catch (err) {
        m.setMsg(err.message || 'Could not save.', 'err');
        m.primary.disabled = false; m.primary.textContent = 'Save profile';
      }
    });
  }

  // Your own racer name, on the races your account is linked to as the racer.
  // A race keeps the name it was set up with; this is how a later change of
  // name reaches it, by asking rather than by following the profile, because
  // a race page is a record of that day.
  const racerNames = {
    // Linked races whose racer name is not `name`.
    async mine(name) {
      const r = await api.myResults();
      return (r.races || []).map(x => {
        const me = ((x.config || {}).runners || [])[0] || {};
        return { slug: x.slug, raceName: (x.config || {}).name || x.slug, runnerId: me.id,
                 current: me.name || '', isPublic: x.visibility !== 'private' };
      }).filter(x => x.runnerId && x.current !== name);
    },
    // The same config save the settings page makes, one race at a time, and
    // the hub listing for a public race, which carries racer names too.
    async sync(name, races) {
      const out = [];
      for (const r of races) {
        try {
          let names = null;
          await gh.mutateJson(auth.cfg(), `races/${r.slug}/config.json`, (doc) => {
            const me = (doc.runners || []).find(x => x && x.id === r.runnerId);
            if (!me) throw new Error('you are no longer a racer on it');
            me.name = name;
            names = doc.runners.map(x => x.name);
            return doc;
          }, `profile: racer name on ${r.slug}`);
          if (r.isPublic && names) {
            await gh.mutateJson(auth.cfg(), 'races/index.json', (idx) => {
              const e = (idx.races || []).find(x => x.slug === r.slug);
              if (e) { e.runnerNames = names; idx.lastUpdated = new Date().toISOString(); }
              return idx;
            }, `profile: racer name in the hub listing for ${r.slug}`);
          }
          out.push({ ...r, ok: true });
        } catch (e) {
          out.push({ ...r, ok: false, error: e.message || String(e) });
        }
      }
      return out;
    }
  };

  function offerRacerNameSync(m, name, races) {
    const esc = (t) => String(t == null ? '' : t).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
    m.overlay.querySelector('.modal-title').textContent = 'Your name on your races';
    m.body.innerHTML =
      `<p class="ns-lead">Use <strong>${esc(name)}</strong> as your racer name on ${races.length === 1 ? 'this race' : 'these races'}?</p>` +
      '<p class="modal-hint">Each race keeps the name it was set up with until you change it. This changes your own name only, on races where you are the racer.</p>' +
      '<div class="ns-list">' + races.map((r, i) =>
        `<label class="ns-row"><input type="checkbox" data-ns="${i}" checked>` +
        `<span><strong>${esc(r.raceName)}</strong><span class="ns-now">now ${r.current ? '\u201c' + esc(r.current) + '\u201d' : 'no name'}</span></span></label>`).join('') +
      '</div>';
    const cancel = m.overlay.querySelector('.modal-cancel');
    cancel.textContent = 'Not now';
    const label = () => {
      const n = m.body.querySelectorAll('[data-ns]:checked').length;
      m.primary.textContent = n ? `Update ${n} race${n === 1 ? '' : 's'}` : 'Update';
      m.primary.disabled = !n;
    };
    label();
    m.body.addEventListener('change', label);
    m.setMsg('Profile saved.', 'ok');
    const fresh = m.primary.cloneNode(true);
    m.primary.replaceWith(fresh);
    m.primary = fresh;
    fresh.addEventListener('click', async () => {
      const picked = [...m.body.querySelectorAll('[data-ns]:checked')].map(el => races[+el.dataset.ns]);
      fresh.disabled = true; fresh.textContent = 'Updating\u2026';
      const done = await racerNames.sync(name, picked);
      const bad = done.filter(d => !d.ok);
      if (!bad.length) {
        m.setMsg(`Updated ${done.length} race${done.length === 1 ? '' : 's'}. The hub shows the new name within a minute or so.`, 'ok');
        cancel.textContent = 'Close';
        fresh.hidden = true;
        return;
      }
      m.setMsg(bad.map(b => `${b.raceName}: ${b.error}`).join(' \u00b7 ') +
        (done.length > bad.length ? ` (the other ${done.length - bad.length} updated)` : ''), 'err');
      cancel.textContent = 'Close';
      fresh.disabled = false; fresh.textContent = 'Try again';
    });
  }

  // Sign-in modal: opened from the account bar's "Sign in" button.
  // Google's sign-in script, loaded the first time a sign-in box needs it
  // and never on a page nobody signs in from.
  let gisLoading = null;
  function loadGoogleScript() {
    if (window.google && window.google.accounts && window.google.accounts.id) return Promise.resolve();
    if (!gisLoading) {
      gisLoading = new Promise((resolve, reject) => {
        const s = document.createElement('script');
        s.src = 'https://accounts.google.com/gsi/client';
        s.async = true;
        s.onload = () => resolve();
        s.onerror = () => { gisLoading = null; reject(new Error('Google sign-in did not load')); };
        document.head.appendChild(s);
      });
    }
    return gisLoading;
  }

  // The Google button, drawn into `host` when the worker has Google switched
  // on and left out entirely when it has not. onCredential gets the token.
  async function mountGoogleButton(host, onCredential) {
    const { google: clientId } = await auth.providers();
    if (!clientId || !host.isConnected) return false;
    try { await loadGoogleScript(); } catch (e) { return false; }
    if (!host.isConnected) return false;
    window.google.accounts.id.initialize({
      client_id: clientId,
      callback: (resp) => onCredential(resp && resp.credential),
      ux_mode: 'popup',
      auto_select: false
    });
    host.hidden = false;
    window.google.accounts.id.renderButton(host.querySelector('.gsi-btn'), {
      theme: 'filled_black', size: 'large', text: 'continue_with', shape: 'rectangular',
      width: Math.min(312, Math.max(200, host.clientWidth || 312))
    });
    return true;
  }

  // Facebook's SDK, the same way: loaded the first time a sign-in box needs
  // it, and only when the worker has Facebook switched on.
  let fbLoading = null;
  function loadFacebookSdk(appId) {
    if (window.FB && window.FB.login) return Promise.resolve();
    if (!fbLoading) {
      fbLoading = new Promise((resolve, reject) => {
        window.fbAsyncInit = () => {
          window.FB.init({ appId, version: 'v23.0', xfbml: false, cookie: false, status: false });
          resolve();
        };
        const s = document.createElement('script');
        s.src = 'https://connect.facebook.net/en_US/sdk.js';
        s.async = true; s.crossOrigin = 'anonymous';
        s.onerror = () => { fbLoading = null; reject(new Error('Facebook sign-in did not load')); };
        document.head.appendChild(s);
      });
    }
    return fbLoading;
  }

  // Our own button, in Facebook's colours and wording, which Facebook allows
  // for a login button. Disabled until the SDK is ready, because FB.login
  // has to run inside the tap: a popup opened a moment later is blocked.
  async function mountFacebookButton(btn, onToken, onCancel) {
    const { facebook: appId } = await auth.providers();
    if (!appId || !btn.isConnected) return false;
    btn.hidden = false;
    btn.disabled = true;
    try { await loadFacebookSdk(appId); } catch (e) { btn.hidden = true; return false; }
    btn.disabled = false;
    btn.addEventListener('click', () => {
      window.FB.login((resp) => {
        const token = resp && resp.authResponse && resp.authResponse.accessToken;
        if (token) onToken(token); else onCancel();
      }, { scope: 'email', auth_type: 'rerequest' });
    });
    return true;
  }

  const FB_MARK = '<svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true">' +
    '<circle cx="12" cy="12" r="12" fill="#fff"/>' +
    '<path fill="#1877F2" d="M16.7 15.5l.5-3.5h-3.3V9.8c0-1 .5-1.9 2-1.9h1.5V4.9s-1.4-.2-2.7-.2c-2.7 0-4.5 1.7-4.5 4.7V12H7.1v3.5h3.1V24h3.7v-8.5z"/></svg>';

  function openSigninModal() {
    const m = createModal('Sign in', 'Sign in');
    m.body.innerHTML =
      '<div class="signin-social" hidden>' +
        '<div class="signin-google" hidden><div class="gsi-btn"></div></div>' +
        '<button type="button" class="signin-fb" hidden>' + FB_MARK + '<span>Continue with Facebook</span></button>' +
        '<p class="signin-or"><span>or with your password</span></p>' +
      '</div>' +
      '<label class="modal-field"><span>Email</span>' +
        '<input type="email" id="si-email" autocomplete="username" spellcheck="false" /></label>' +
      '<label class="modal-field"><span>Password</span>' +
        '<input type="password" id="si-password" autocomplete="current-password" /></label>' +
      '<p class="modal-hint">Forgot your password? <a href="/app/?reset=1" style="color: var(--accent);">Request a password reset</a>.<br>' +
        'No account yet? <a href="/app/?invite=1" style="color: var(--accent);">Request an invite</a>.</p>';
    const submit = async () => {
      const email = m.body.querySelector('#si-email').value.trim();
      const password = m.body.querySelector('#si-password').value;
      if (!email || !password) return m.setMsg('Email and password required.', 'err');
      m.primary.disabled = true; m.primary.textContent = 'Signing in…';
      try {
        await auth.login(email, password);
        m.setMsg('Signed in.', 'ok');
        setTimeout(() => location.reload(), 600);
      } catch (err) {
        m.setMsg(err.message || 'Could not sign in.', 'err');
        m.primary.disabled = false; m.primary.textContent = 'Sign in';
      }
    };
    m.primary.addEventListener('click', submit);
    m.body.querySelector('#si-password').addEventListener('keydown', e => { if (e.key === 'Enter') submit(); });
    m.body.querySelector('#si-email').focus();
    const social = m.body.querySelector('.signin-social');
    const via = async (label, fn) => {
      m.setMsg(`Signing in with ${label}…`, 'ok');
      try {
        await fn();
        m.setMsg('Signed in.', 'ok');
        setTimeout(() => location.reload(), 600);
      } catch (err) {
        m.setMsg(err.message || `Could not sign in with ${label}.`, 'err');
      }
    };
    const shown = [
      mountGoogleButton(m.body.querySelector('.signin-google'), (credential) => {
        if (!credential) return m.setMsg('Google did not send a sign-in. Try again.', 'err');
        via('Google', () => auth.loginGoogle(credential));
      }),
      mountFacebookButton(m.body.querySelector('.signin-fb'),
        (token) => via('Facebook', () => auth.loginFacebook(token)),
        () => m.setMsg('Facebook sign-in was cancelled.', 'err'))
    ].map(p => p.catch(() => false));
    // Drawn as soon as the worker says either is on, so the box does not
    // jump when a script arrives; taken away again if neither script loads
    // (a blocker that stops Facebook's is common), leaving no lone divider.
    auth.providers().then(p => { if (p && (p.google || p.facebook)) social.hidden = false; });
    Promise.all(shown).then(r => { if (!r.some(Boolean)) social.hidden = true; });
  }

  // ---------- aid stations from a spreadsheet ----------
  // The setup wizard and the settings page both take a list of aid stations
  // from a CSV or an Excel file, because that is where most race directors
  // and crews already have it. The file is read here, in the browser, and
  // only fills the table: nothing is saved until the person saves.
  //
  // Columns are found by their headings, in any order, and only the name and
  // the distance are needed. The template under /templates/ has them all.
  // Excel files are read without a library: an .xlsx is a zip of XML, and
  // the browser can inflate it (DecompressionStream) and parse it (DOMParser).
  const aidImport = (function () {
    const TEMPLATE_XLSX = '/templates/sendoff-aid-stations.xlsx';
    const TEMPLATE_CSV = '/templates/sendoff-aid-stations.csv';

    // Heading words to field. First match wins, so "crew note" is tried
    // before "crew".
    const HEADINGS = [
      ['crewNote',    /note/],
      ['crewAccess',  /crew/],
      ['dropBag',     /drop/],
      ['pacerEligible', /pacer/],
      ['checkpoint',  /checkpoint|timing only|no aid/],
      ['cutoff',      /cut ?off|close/],
      ['distance',    /dist|mile|\bmi\b|\bkm\b|cumulative|mileage/],
      ['name',        /name|station|aid|location|checkpoint name/],
    ];

    function fieldFor(heading) {
      const h = String(heading || '').toLowerCase().replace(/[_\-]+/g, ' ').trim();
      if (!h) return null;
      for (const [f, re] of HEADINGS) if (re.test(h)) return f;
      return null;
    }

    function yes(v, fallback) {
      const s = String(v == null ? '' : v).trim().toLowerCase();
      if (!s) return fallback;
      if (/^(y|yes|true|1|x|✓|✔|on)$/.test(s)) return true;
      if (/^(n|no|false|0|off|-|–)$/.test(s)) return false;
      return fallback;
    }

    // "30", "30.5", "30:00", "30:30:00" to hours. A number from an Excel cell
    // formatted as a time arrives as a fraction of a day and is converted
    // before it gets here.
    function hours(v) {
      const s = String(v == null ? '' : v).trim();
      if (!s || s === '-' || s === '–') return null;
      const parts = s.split(':');
      if (parts.length >= 2 && parts.every(p => /^\d+(\.\d+)?$/.test(p))) {
        const [h, m, sec] = parts.map(Number);
        return h + (m || 0) / 60 + (sec || 0) / 3600;
      }
      const n = Number(s.replace(/\s*h(ou)?rs?$/i, ''));
      return Number.isFinite(n) && n >= 0 ? n : NaN;
    }

    // A cutoff as a race publishes it: "Sun 1:00 PM", "1pm", "Sat noon",
    // "13:00", "2026-10-04 13:00". { wd, date, time } with wd 0 for Sunday
    // and time as HH:MM, or null when it is not a time of day. A bare
    // "13:00" is a time of day unless the column says hours; "30:00"
    // cannot be one, so it is hours.
    const WD = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];
    const pad2 = (n) => String(n).padStart(2, '0');
    function clockAt(v, hoursColumn) {
      let s = String(v == null ? '' : v).trim().toLowerCase()
        .replace(/\bnoon\b/, '12:00 pm').replace(/\bmidnight\b/, '12:00 am').replace(/\s+/g, ' ');
      let m = /^(\d{4})-(\d{2})-(\d{2})[ t](\d{1,2}):(\d{2})(?::\d{2})?$/.exec(s);
      if (m && +m[4] < 24 && +m[5] < 60) return { wd: null, date: `${m[1]}-${m[2]}-${m[3]}`, time: `${pad2(+m[4])}:${m[5]}` };
      m = /^(?:(sun|mon|tue|wed|thu|fri|sat)[a-z]*\.?,? ?)?(\d{1,2})(?::(\d{2}))?(?::\d{2})? ?(?:([ap])\.? ?m?\.?)?$/.exec(s);
      if (!m) return null;
      const [, day, hh, mm, ap] = m;
      let h = +hh;
      const mi = mm == null ? 0 : +mm;
      if (mi > 59) return null;
      if (ap) {
        if (h < 1 || h > 12) return null;
        h = (h % 12) + (ap === 'p' ? 12 : 0);
      } else if (!day && (mm == null || hoursColumn || h > 23)) return null;
      if (h > 23) return null;
      return { wd: day ? WD.indexOf(day) : null, date: null, time: `${pad2(h)}:${pad2(mi)}` };
    }

    // "Sun 1:00 PM", to show a cutoff read from a file before the race has a
    // start date to place it against.
    function cutoffText(at) {
      if (!at) return '';
      const [h, mi] = at.time.split(':').map(Number);
      const clock = `${(h % 12) || 12}:${pad2(mi)} ${h < 12 ? 'AM' : 'PM'}`;
      if (at.date) return `${at.date} ${clock}`;
      return (at.wd == null ? '' : ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'][at.wd] + ' ') + clock;
    }

    // Each row's cutoff as the day and time it falls on, given the race's
    // start and zone. Rows carry { cut: {date, time} } already placed,
    // { cutoffAt } from a file, or { arriveCutoffHours }. A time with no day
    // goes on the first day it comes after the cutoff above it, so a
    // 100-miler's "6:00 AM" lands on the second morning. Returns a
    // { date, time } or null per row.
    function placeCutoffs(rows, startIso, zone) {
      const start = Date.parse(startIso);
      if (isNaN(start)) return rows.map(() => null);
      const days = tz.days(startIso, zone, 8);
      const wdOf = (date) => new Date(date + 'T12:00:00Z').getUTCDay();
      let prev = start;
      return rows.map(a => {
        let ms = null;
        const at = a && a.cutoffAt;
        if (a && a.cut && a.cut.date && a.cut.time) ms = tz.fromInputs(a.cut.date, a.cut.time, zone);
        else if (at && at.date) ms = tz.fromInputs(at.date, at.time, zone);
        else if (at) {
          const fits = days.filter(d => at.wd == null || wdOf(d.value) === at.wd)
            .map(d => tz.fromInputs(d.value, at.time, zone));
          ms = fits.find(t => t > prev);
          if (ms == null) ms = fits.find(t => t > start);
          if (ms == null) ms = null;
        } else if (a && a.arriveCutoffHours !== '' && a.arriveCutoffHours != null && !isNaN(+a.arriveCutoffHours)) {
          ms = tz.cutoffMs(start, a.arriveCutoffHours);
        }
        if (ms == null) return null;
        prev = Math.max(prev, ms);
        return tz.toInputs(ms, zone);
      });
    }

    function number(v) {
      const s = String(v == null ? '' : v).trim().replace(/\s*(mi|miles?|km)$/i, '');
      if (!s) return NaN;
      // "12,5" from a comma-decimal spreadsheet.
      const n = Number(/^\d+,\d+$/.test(s) ? s.replace(',', '.') : s.replace(/,/g, ''));
      return Number.isFinite(n) ? n : NaN;
    }

    // ---------- CSV ----------
    function parseCsv(text) {
      text = String(text).replace(/^﻿/, '');
      const first = text.split(/\r?\n/, 1)[0] || '';
      const count = (c) => first.split(c).length - 1;
      // Excel in much of Europe saves with semicolons; a tab file is CSV too.
      const sep = [['\t', count('\t')], [';', count(';')], [',', count(',')]].sort((a, b) => b[1] - a[1])[0][0];
      const rows = []; let row = [], cell = '', quoted = false;
      for (let i = 0; i < text.length; i++) {
        const c = text[i];
        if (quoted) {
          if (c === '"' && text[i + 1] === '"') { cell += '"'; i++; }
          else if (c === '"') quoted = false;
          else cell += c;
        } else if (c === '"') quoted = true;
        else if (c === sep) { row.push(cell); cell = ''; }
        else if (c === '\n' || c === '\r') {
          if (c === '\r' && text[i + 1] === '\n') i++;
          row.push(cell); rows.push(row); row = []; cell = '';
        } else cell += c;
      }
      if (cell || row.length) { row.push(cell); rows.push(row); }
      return rows.map(r => r.map(c => ({ v: c })));
    }

    // ---------- XLSX ----------
    async function unzip(buf, wanted) {
      const dv = new DataView(buf), u8 = new Uint8Array(buf);
      let eocd = -1;
      for (let i = buf.byteLength - 22; i >= Math.max(0, buf.byteLength - 66000); i--) {
        if (dv.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
      }
      if (eocd < 0) throw new Error('This does not look like an Excel file.');
      const count = dv.getUint16(eocd + 10, true);
      let p = dv.getUint32(eocd + 16, true);
      const dec = new TextDecoder();
      const out = {};
      for (let n = 0; n < count; n++) {
        if (dv.getUint32(p, true) !== 0x02014b50) break;
        const method = dv.getUint16(p + 10, true);
        const csize = dv.getUint32(p + 20, true);
        const nlen = dv.getUint16(p + 28, true), elen = dv.getUint16(p + 30, true), clen = dv.getUint16(p + 32, true);
        const local = dv.getUint32(p + 42, true);
        const name = dec.decode(u8.subarray(p + 46, p + 46 + nlen));
        p += 46 + nlen + elen + clen;
        if (!wanted(name)) continue;
        const start = local + 30 + dv.getUint16(local + 26, true) + dv.getUint16(local + 28, true);
        const raw = u8.subarray(start, start + csize);
        if (method === 0) out[name] = dec.decode(raw);
        else if (method === 8) {
          if (typeof DecompressionStream === 'undefined') throw new Error('This browser cannot open Excel files. Save the sheet as CSV and import that instead.');
          const stream = new Blob([raw]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
          out[name] = await new Response(stream).text();
        }
      }
      return out;
    }

    const colIndex = (ref) => {
      const letters = String(ref || '').replace(/\d+/g, '');
      let n = 0;
      for (const ch of letters) n = n * 26 + (ch.charCodeAt(0) - 64);
      return n - 1;
    };

    async function parseXlsx(buf) {
      const files = await unzip(buf, (n) => /^xl\/(workbook\.xml|_rels\/workbook\.xml\.rels|sharedStrings\.xml|styles\.xml|worksheets\/[^/]+\.xml)$/.test(n));
      const xml = (s) => s ? new DOMParser().parseFromString(s, 'application/xml') : null;
      const byTag = (doc, tag) => doc ? [...doc.getElementsByTagNameNS('*', tag)] : [];
      // The first sheet in the workbook's own order, which is not always sheet1.
      let sheetPath = null;
      const wb = xml(files['xl/workbook.xml']), rels = xml(files['xl/_rels/workbook.xml.rels']);
      const firstSheet = byTag(wb, 'sheet')[0];
      if (firstSheet && rels) {
        const rid = firstSheet.getAttribute('r:id') || [...firstSheet.attributes].find(a => /id$/i.test(a.name) && a.name !== 'sheetId')?.value;
        const rel = byTag(rels, 'Relationship').find(r => r.getAttribute('Id') === rid);
        if (rel) sheetPath = 'xl/' + rel.getAttribute('Target').replace(/^\/?xl\//, '').replace(/^\//, '');
      }
      if (!sheetPath || !files[sheetPath]) sheetPath = Object.keys(files).filter(n => /^xl\/worksheets\//.test(n)).sort()[0];
      if (!sheetPath) throw new Error('That Excel file has no sheets in it.');
      const shared = byTag(xml(files['xl/sharedStrings.xml']), 'si').map(si => byTag(si, 't').map(t => t.textContent).join(''));
      // Which cell styles are times, and which kind: 30:00 typed into Excel
      // is a 'duration' of 30 hours, 1:00 PM is a 'clock' time of day, and
      // 10/4/26 13:00 is a 'datetime'.
      const styles = xml(files['xl/styles.xml']);
      const custom = {};
      byTag(styles, 'numFmt').forEach(f => { custom[f.getAttribute('numFmtId')] = f.getAttribute('formatCode') || ''; });
      const xfs = byTag(byTag(styles, 'cellXfs')[0], 'xf').map(x => x.getAttribute('numFmtId'));
      const timeKind = (s) => {
        const id = xfs[+s];
        if (id == null) return false;
        if (['45', '46', '47'].includes(id)) return 'duration';
        if (['18', '19', '20', '21'].includes(id)) return 'clock';
        if (id === '22') return 'datetime';
        const code = (custom[id] || '').replace(/"[^"]*"|\[[^\]]*\$[^\]]*\]/g, '');
        if (/\[h|\[m/i.test(code)) return 'duration';
        if (!/h|ss|mm:/i.test(code)) return false;
        return /y|d/i.test(code) ? 'datetime' : 'clock';
      };
      const out = [];
      for (const r of byTag(xml(files[sheetPath]), 'row')) {
        const rowIdx = (+r.getAttribute('r') || out.length + 1) - 1;
        const cells = [];
        for (const c of byTag(r, 'c')) {
          const t = c.getAttribute('t');
          const vEl = byTag(c, 'v')[0];
          let v = '';
          if (t === 's') v = shared[+(vEl && vEl.textContent)] || '';
          else if (t === 'inlineStr') v = byTag(c, 't').map(x => x.textContent).join('');
          else if (t === 'b') v = vEl && vEl.textContent === '1' ? 'yes' : 'no';
          else v = vEl ? vEl.textContent : '';
          cells[colIndex(c.getAttribute('r'))] = { v, time: t !== 's' && t !== 'str' && t !== 'inlineStr' && timeKind(c.getAttribute('s')) };
        }
        out[rowIdx] = cells;
      }
      return [...out].map(r => (r || []).map(c => c || { v: '' }));
    }

    // ---------- rows to aid stations ----------
    // fallbackUnit is the race's own, used when the distance heading does not
    // say mi or km. Returns stations with distances in miles.
    function toStations(grid, fallbackUnit) {
      const errors = [];
      const blank = (r) => !r || r.every(c => !String(c && c.v || '').trim());
      const headerAt = grid.findIndex(r => !blank(r));
      if (headerAt < 0) return { stations: [], errors: ['The file is empty.'] };
      const header = grid[headerAt].map(c => String(c && c.v || ''));
      const cols = {};
      header.forEach((h, i) => { const f = fieldFor(h); if (f && cols[f] == null) cols[f] = i; });
      if (cols.name == null) errors.push('No column for the aid station name. Head it "Aid station".');
      if (cols.distance == null) errors.push('No column for the distance. Head it "Distance (mi)" or "Distance (km)".');
      if (errors.length) return { stations: [], errors };
      const dh = header[cols.distance].toLowerCase();
      // The old template's "Arrive cutoff (hours)": its 13:00 is 13 hours.
      const hoursColumn = cols.cutoff != null && /hour|\bhrs?\b|elapsed/i.test(header[cols.cutoff]);
      const unit = /\bkm\b|kilomet/.test(dh) ? 'km' : /\bmi\b|mile/.test(dh) ? 'mi' : (fallbackUnit === 'km' ? 'km' : 'mi');
      const KM = 1.609344;
      const stations = [];
      for (let i = headerAt + 1; i < grid.length; i++) {
        const r = grid[i];
        if (blank(r)) continue;
        const line = i + 1;
        const get = (f) => cols[f] == null ? null : (r[cols[f]] || { v: '' });
        const name = String(get('name').v || '').trim();
        const d = number(get('distance').v);
        if (!name) { errors.push(`Row ${line}: no name.`); continue; }
        if (!String(get('distance').v).trim()) { errors.push(`Row ${line} (${name}): no distance.`); continue; }
        if (!Number.isFinite(d) || d < 0) { errors.push(`Row ${line} (${name}): the distance "${get('distance').v}" is not a number.`); continue; }
        let cutoff = null, cutoffAt = null;
        const c = get('cutoff');
        if (c && String(c.v).trim()) {
          const n = Number(c.v);
          if (c.time === 'datetime' || (c.time && n > 3000)) {
            // An Excel date and time: days since 30 Dec 1899, read as a wall clock.
            const d = new Date(Math.round((n - 25569) * 86400) * 1000);
            cutoffAt = { wd: null, date: d.toISOString().slice(0, 10), time: d.toISOString().slice(11, 16) };
          } else if (c.time === 'clock' && !hoursColumn && n >= 0 && n < 1) {
            const mins = Math.round(n * 1440) % 1440;
            cutoffAt = { wd: null, date: null, time: `${pad2(Math.floor(mins / 60))}:${pad2(mins % 60)}` };
          } else if (c.time) cutoff = n * 24;
          else {
            cutoffAt = clockAt(c.v, hoursColumn);
            if (!cutoffAt) cutoff = hours(c.v);
          }
          if (Number.isNaN(cutoff)) { errors.push(`Row ${line} (${name}): the cutoff "${c.v}" is not a time like Sun 1:00 PM, or a number of hours.`); cutoff = null; }
          else if (cutoff != null) cutoff = tz.minuteHours(cutoff);
        }
        stations.push({
          name: name.slice(0, 80),
          mileage: Math.round((unit === 'km' ? d / KM : d) * 1000) / 1000,
          arriveCutoffHours: cutoff,
          cutoffAt,
          crewAccess: yes(get('crewAccess') && get('crewAccess').v, true),
          dropBag: yes(get('dropBag') && get('dropBag').v, false),
          pacerEligible: yes(get('pacerEligible') && get('pacerEligible').v, false),
          checkpoint: yes(get('checkpoint') && get('checkpoint').v, false),
          crewNote: String(get('crewNote') ? get('crewNote').v : '').trim().slice(0, 200)
        });
      }
      if (stations.length < 2) errors.push('A course needs at least two rows: the start and the finish.');
      if (stations.length && stations[0].mileage !== 0) errors.push(`The first row is the start, at 0 ${unit}. "${stations[0].name}" is at ${stations[0].mileage}.`);
      for (let i = 1; i < stations.length; i++) {
        if (stations[i].mileage <= stations[i - 1].mileage) {
          errors.push(`"${stations[i].name}" is not further along than "${stations[i - 1].name}". Distances count from the start and go up row by row.`);
        }
      }
      if (stations.length) { stations[0].arriveCutoffHours = null; stations[0].cutoffAt = null; }
      return { stations, errors, unit };
    }

    async function read(file, fallbackUnit) {
      if (!file) return { stations: [], errors: ['No file chosen.'] };
      if (file.size > 2 * 1024 * 1024) return { stations: [], errors: ['That file is over 2 MB, which is far more than a list of aid stations.'] };
      const name = (file.name || '').toLowerCase();
      let grid;
      try {
        if (/\.xls$/.test(name)) return { stations: [], errors: ['That is an old-style .xls file. In Excel, use Save As and pick .xlsx or CSV.'] };
        if (/\.(xlsx|xlsm)$/.test(name)) grid = await parseXlsx(await file.arrayBuffer());
        else grid = parseCsv(await file.text());
      } catch (e) {
        return { stations: [], errors: [e.message || 'That file could not be read.'] };
      }
      return toStations(grid, fallbackUnit);
    }

    // The two buttons both pages draw under their aid station table: import
    // a file, or download the template. ctx.unit() is the race's distance
    // unit, ctx.count() how many stations the table holds now, and
    // ctx.apply(stations) fills the table (distances in miles).
    function mount(host, ctx) {
      if (!host) return;
      const esc = (t) => String(t == null ? '' : t).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
      host.innerHTML = `
        <div class="aid-import">
          <label class="btn aid-import-btn">Import from Excel or CSV
            <input type="file" class="aid-import-file" accept=".xlsx,.csv,.tsv,.txt,text/csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"></label>
          <span class="aid-import-tpl">Template:
            <a href="${TEMPLATE_XLSX}" download>Excel</a> &middot; <a href="${TEMPLATE_CSV}" download>CSV</a></span>
        </div>
        <div class="aid-import-msg" role="status" aria-live="polite"></div>`;
      const input = host.querySelector('.aid-import-file'), msg = host.querySelector('.aid-import-msg');
      input.addEventListener('change', async () => {
        const file = input.files && input.files[0];
        input.value = '';
        if (!file) return;
        msg.className = 'aid-import-msg'; msg.textContent = `Reading ${file.name}…`;
        const { stations, errors, unit } = await read(file, ctx.unit());
        if (errors.length) {
          msg.className = 'aid-import-msg err';
          msg.innerHTML = `<strong>${esc(file.name)} was not imported.</strong> Nothing in the table changed.<ul>${
            errors.slice(0, 8).map(e => `<li>${esc(e)}</li>`).join('')}${errors.length > 8 ? `<li>and ${errors.length - 8} more</li>` : ''}</ul>`;
          return;
        }
        const have = ctx.count();
        if (have > 0 && !confirm(`Replace the ${have} aid station${have === 1 ? '' : 's'} in the table with the ${stations.length} in ${file.name}?`)) {
          msg.textContent = 'Not imported. The table is as it was.';
          return;
        }
        ctx.apply(stations);
        const last = stations[stations.length - 1].mileage;
        const shown = unit === 'km' ? (last * 1.609344).toFixed(1) + ' km' : last.toFixed(1) + ' mi';
        msg.className = 'aid-import-msg ok';
        msg.textContent = `Imported ${stations.length} aid stations from ${file.name}, ${shown} in all. Check them below, then ${ctx.saveWord || 'save'}.`;
      });
    }

    return { read, parseCsv, toStations, mount, clockAt, cutoffText, placeCutoffs, TEMPLATE_XLSX, TEMPLATE_CSV };
  })();

  // ---------- the tutorial ----------
  // What a screen says the first time somebody lands on it.
  //
  // One store, one banner, and a menu item that reopens it, because the
  // alternative is fifteen screens each growing their own version of this and
  // none of them agreeing on where the text sits or how it goes away.
  //
  // Deliberately not a modal. The hub has one and it earns it: somebody
  // arriving there is deciding whether to use SendOff at all. Every other
  // screen is somebody who has already decided, and on the pit board it is
  // somebody with a runner in front of them. A door in front of that screen is
  // worse than no teaching at all.
  //
  // What it does not do: it holds no copy of its own and knows nothing about
  // roles. A page passes the words, so a page that shows crew and viewers
  // different screens can pass different words, and the store stays a store.
  const tutorial = (function () {
    const KEY = 'race-hub-tutorial-v1';
    // Last resort. Storage throws in private mode on some engines, and a
    // teaching banner is never worth breaking a page for: with no storage the
    // screen teaches once per page load and forgets, which is the right way
    // round to fail.
    let mem = {};
    let current = null;

    function load() {
      try { const raw = localStorage.getItem(KEY); if (raw) return JSON.parse(raw) || {}; } catch (e) {}
      try { const raw = sessionStorage.getItem(KEY); if (raw) return JSON.parse(raw) || {}; } catch (e) {}
      return mem;
    }
    function save(obj) {
      mem = obj;
      try { localStorage.setItem(KEY, JSON.stringify(obj)); return; } catch (e) {}
      try { sessionStorage.setItem(KEY, JSON.stringify(obj)); } catch (e) {}
    }

    // A number per screen rather than a flag, so rewriting one screen's copy
    // shows it again to people who dismissed the old words without resetting
    // every other screen too. Bumping KEY resets the lot.
    function seen(key, version) {
      const v = load()[key];
      return typeof v === 'number' && v >= (version || 1);
    }
    function markSeen(key, version) {
      const all = load();
      all[key] = Math.max(all[key] || 0, version || 1);
      save(all);
    }
    function forget(key) {
      const all = load();
      if (key) delete all[key]; else for (const k of Object.keys(all)) delete all[k];
      save(all);
    }

    function render(cfg) {
      const host = typeof cfg.where === 'string' ? document.querySelector(cfg.where) : cfg.where;
      if (!host) return null;
      // Reopening from the menu replaces rather than stacks.
      const old = document.querySelector('.tut');
      if (old) old.remove();

      const el = document.createElement('aside');
      el.className = 'tut';
      el.setAttribute('role', 'note');
      el.innerHTML =
        '<div class="tut-head">' +
          '<span class="tut-title"></span>' +
          '<button type="button" class="tut-close">Got it</button>' +
        '</div>' +
        '<ol class="tut-points"></ol>';
      el.querySelector('.tut-title').textContent = cfg.title || 'How this page works';
      const list = el.querySelector('.tut-points');
      for (const point of cfg.points || []) {
        const li = document.createElement('li');
        // Markup on purpose: a point whose whole job is to name a button reads
        // better with the button's name set in the type the button uses. The
        // copy is ours, written here, not anything a race carries.
        li.innerHTML = point;
        list.appendChild(li);
      }
      el.querySelector('.tut-close').addEventListener('click', () => {
        markSeen(cfg.key, cfg.version);
        el.remove();
      });
      // First thing in whatever it was given. A page that wants it somewhere
      // other than the top of a section passes an empty element sitting where
      // it wants it, which is more predictable than a position argument.
      host.insertBefore(el, host.firstChild);
      return el;
    }

    return {
      // Called by a page once it knows what it is. Shows the banner if this
      // screen has not been seen, and puts the menu item up either way.
      register(cfg) {
        if (!cfg || !cfg.key) return null;
        current = cfg;
        // The header mounts on DOMContentLoaded and a page registers after
        // that, so the menu was already built without the item in it.
        if (accountWidgetRender) accountWidgetRender();
        // A screen that already has its own first-visit thing registers to get
        // the menu item and nothing else. The hub is the one: it opens a full
        // dialog, which it earns, and which until now could never be seen a
        // second time by anybody who pressed Look around first.
        if (typeof cfg.open === 'function') return null;
        if (seen(cfg.key, cfg.version)) return null;
        return render(cfg);
      },
      // The menu item. Shows it again whether or not it has been seen, and
      // marks it seen, since it now has been.
      open() {
        if (!current) return null;
        if (typeof current.open === 'function') return current.open();
        const el = render(current);
        markSeen(current.key, current.version);
        return el;
      },
      // Put it away without anybody pressing Got it. The pit board calls this
      // on the first press: somebody who has started working has read it or
      // decided not to, and either way a banner between them and the next
      // racer is in the way. Nothing to dismiss is not a failure.
      dismiss() {
        const el = document.querySelector('.tut');
        if (!el) return false;
        el.remove();
        if (current) markSeen(current.key, current.version);
        return true;
      },
      has() { return !!current; },
      seen, markSeen, forget
    };
  })();

  // ---------- install ----------
  // SendOff has a manifest and a service worker, so a phone can keep it on the
  // home screen and open it full screen, with no browser bar, straight into
  // the races. Few people ever find the browser's own menu item for that, so
  // the menu here has one. Where the browser lets a page ask (Chrome, Edge and
  // Samsung Internet, on Android and on a computer), it asks, with the
  // browser's own dialog. Safari on an iPhone gives a page no way to, so there
  // it says the taps that do it. Inside Instagram's or Facebook's own browser
  // there is no way at all, and it says to open the page in a real one first.
  // Light or dark (2026-12-04). Dark is the default and the brand; Light is
  // for full sun at an aid station and for anybody who prefers it; Auto
  // follows the phone. Saved per device. The page's <head> applies it before
  // anything is drawn (a one-line script in every page), so this only has to
  // change it: the attribute, the browser's chrome colour, and an event the
  // map listens for to swap its tiles.
  const THEMES = ['dark', 'light', 'auto'];
  const theme = {
    chosen() {
      try { const t = localStorage.getItem('sendoff-theme'); return THEMES.includes(t) ? t : 'dark'; }
      catch (e) { return 'dark'; }
    },
    // What is showing: the choice, with Auto worked out.
    resolved() {
      const t = theme.chosen();
      if (t !== 'auto') return t;
      return typeof matchMedia === 'function' && matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark';
    },
    label(t) { return { dark: 'Dark', light: 'Light', auto: 'Auto' }[t || theme.chosen()]; },
    apply() {
      const root = document.documentElement;
      root.dataset.theme = theme.chosen();
      const bg = getComputedStyle(root).getPropertyValue('--bg').trim();
      document.querySelectorAll('meta[name="theme-color"]').forEach(m => { if (bg) m.setAttribute('content', bg); });
      try { document.dispatchEvent(new CustomEvent('sendoff-theme', { detail: theme.resolved() })); } catch (e) {}
    },
    set(t) {
      if (!THEMES.includes(t)) return;
      try { localStorage.setItem('sendoff-theme', t); } catch (e) {}
      theme.apply();
    },
    next() { const i = THEMES.indexOf(theme.chosen()); theme.set(THEMES[(i + 1) % THEMES.length]); }
  };
  // Auto follows the phone while the page is open, too.
  try {
    matchMedia('(prefers-color-scheme: light)').addEventListener('change', () => { if (theme.chosen() === 'auto') theme.apply(); });
  } catch (e) {}
  try { if (document.readyState !== 'loading') theme.apply(); else document.addEventListener('DOMContentLoaded', theme.apply); } catch (e) {}

  // Which app the site is running inside, if any (2026-12-04): the Android
  // app opens https://sendoff.run/app/?app=android, or the page sees the
  // app as its referrer. Kept in sessionStorage, which is the app's own tab,
  // and not localStorage: the Android app shares Chrome's storage with the
  // browser, and a mark that stayed would follow the person into Chrome.
  // Inside an app the store's rules apply: no install offer (it is
  // installed), and no buying Pro (Play and the App Store take payments for
  // digital subscriptions themselves).
  const app = {
    kind() {
      try {
        const q = new URLSearchParams(location.search).get('app');
        const ref = String(document.referrer || '');
        const seen = q === 'android' || ref.startsWith('android-app://run.sendoff.app') ? 'android'
          : q === 'ios' ? 'ios' : null;
        if (seen) { try { sessionStorage.setItem('sendoff-app', seen); } catch (e) {} return seen; }
        const kept = sessionStorage.getItem('sendoff-app');
        return kept === 'android' || kept === 'ios' ? kept : null;
      } catch (e) { return null; }
    }
  };

  const install = {
    // The browser's offer, kept for when somebody asks. Kept from appearing on
    // its own as well: an install bar sliding over the pit board mid-race is
    // the wrong moment, and the menu is always there.
    _prompt: null,
    // Whether this phone already has it, where the browser will say (Chrome
    // on Android, through the manifest's related_applications). Chrome never
    // offers to install what is already installed, so without this a crew
    // member who installed it last month and opened a link in the browser got
    // instructions for something already done.
    _have: false,
    async check() {
      try {
        if (typeof navigator.getInstalledRelatedApps !== 'function') return;
        const apps = await navigator.getInstalledRelatedApps();
        install._have = !!(apps && apps.length);
        if (install._have && accountWidgetRender) accountWidgetRender();
      } catch (e) {}
    },
    installed() {
      const mm = (q) => typeof window.matchMedia === 'function' && window.matchMedia(q).matches;
      return mm('(display-mode: standalone)') || mm('(display-mode: fullscreen)') || navigator.standalone === true;
    },
    platform() {
      const ua = navigator.userAgent || '';
      if (/FBAN|FBAV|FB_IAB|Instagram/.test(ua)) return 'inapp';
      if (/iPhone|iPad|iPod/.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1)) return 'ios';
      if (/Android/.test(ua)) return 'android';
      return 'other';
    },
    // Whether the menu offers it: not from inside the installed app, and on a
    // computer only where the browser can do it.
    offered() {
      if (install.installed() || app.kind()) return false;
      return !!install._prompt || install.platform() !== 'other';
    },
    // The browser's own dialog, straight from the tap that asked for it,
    // since it only opens from one.
    open() {
      const p = install._prompt;
      if (!p) { install.guide(); return; }
      install._prompt = null;
      try {
        p.prompt();
        Promise.resolve(p.userChoice).catch(() => {}).then(() => { if (accountWidgetRender) accountWidgetRender(); });
      } catch (e) { install.guide(); }
    },
    guide() {
      const where = install.platform();
      const m = createModal(install._have ? 'SendOff is already on this phone' : 'Add SendOff to your home screen', 'Got it');
      m.overlay.querySelector('.modal-cancel').hidden = true;
      m.primary.addEventListener('click', m.close);
      // Why the button could not just do it, first, so the steps read as the
      // way round rather than as the button not working.
      const why = install._have
        ? 'It is installed already, so there is nothing to add. Open it from your home screen or your app list, where it opens full screen.'
        : where === 'ios'
        ? 'On an iPhone or iPad, Apple only lets a website be added from the Share menu, in Safari or Chrome alike. Three taps:'
        : where === 'inapp'
        ? 'This page is open inside Instagram or Facebook, whose browser cannot add apps to a home screen.'
        : 'This browser has not offered to install SendOff here, so it takes its own menu:';
      const steps = install._have ? []
        : where === 'inapp'
        ? ['Tap the \u22ef or \u22ee menu and choose Open in browser (Open in Safari, or Open in Chrome).',
           'There, open this menu again and tap Install app.']
        : where === 'ios'
        ? ['Tap the Share button, the square with an arrow pointing up: at the bottom of the screen in Safari, beside the address in Chrome.',
           'Scroll down the list and tap Add to Home Screen.',
           'Tap Add. SendOff is on your home screen, and opens full screen.']
        : ['Open the browser\u2019s menu (\u22ee, top right in Chrome).',
           'Tap Install app, or Add to Home screen.',
           'Confirm, and SendOff is on your home screen, and opens full screen.'];
      m.body.innerHTML = `<p class="install-why">${esc(why)}</p>` +
        (steps.length ? '<ol class="install-steps">' + steps.map(t => `<li>${esc(t)}</li>`).join('') + '</ol>' : '');
    }
  };
  if (typeof window !== 'undefined' && window.addEventListener) {
    window.addEventListener('beforeinstallprompt', (e) => {
      e.preventDefault();
      install._prompt = e;
      if (accountWidgetRender) accountWidgetRender();
    });
    window.addEventListener('appinstalled', () => {
      install._prompt = null;
      install._have = true;
      if (accountWidgetRender) accountWidgetRender();
    });
    install.check();
  }

  function mountAccountWidget() {
    const header = document.querySelector('header.site');
    if (!header) return;

    let bar = document.querySelector('.account-bar');
    if (!bar) {
      bar = document.createElement('div');
      bar.className = 'account-bar';
    }
    // Last child of the header, so it sits opposite the brand rather than on a
    // line of its own. Re-appending a bar that is already there is a no-op.
    if (bar.parentNode !== header) header.appendChild(bar);

    // The page's own navigation, taken out of the header and kept aside. Each
    // page still declares its links in its own markup; they are moved rather
    // than copied, so the ids and hrefs the page sets later still apply, and
    // race.html revealing "Pit →" once it knows you can edit still works with
    // the link sitting in the menu.
    if (!navLinks) {
      navLinks = [...header.querySelectorAll('a[href]')]
        .filter(a => !a.classList.contains('wordmark') && !bar.contains(a));
      for (const a of navLinks) {
        a.classList.add('account-menu-item', 'nav-hoisted');
        a.setAttribute('role', 'menuitem');
        a.remove();
      }
    }

    // The pages separate the items on that line with a middot. Taking the
    // links out leaves those stranded: a trailing dot after the wordmark, or
    // two in a row where a link used to sit between them.
    //
    // Outside the block above on purpose. A page that calls nav.setRace before
    // DOM ready has already filled navLinks by the time this runs, so the
    // block is skipped and the tidy went with it: the pit board and the charts
    // have been carrying a stray separator after their own name ever since.
    if (!metaTidied) {
      metaTidied = true;
      const meta = header.querySelector('.brand-meta');
      if (meta) {
        const isDot = (el) => el && el.tagName === 'SPAN' && el.textContent.trim() === '\u00b7';
        let kids = [...meta.children];
        for (let i = 0; i < kids.length; i++) {
          if (!isDot(kids[i])) continue;
          const prev = kids.slice(0, i).reverse().find(k => k.offsetParent !== null || !isDot(k));
          const next = kids.slice(i + 1).find(k => true);
          if (!prev || isDot(prev) || !next) { kids[i].remove(); kids[i] = null; }
        }
        kids = [...meta.children];
        while (kids.length && isDot(kids[kids.length - 1])) { kids.pop().remove(); }
      }
    }

    // The open menu's own cleanup, from the last render: what it put on the
    // document has to come off before the markup it belongs to is replaced.
    let forgetOpenMenu = null;

    function render() {
      if (!hub.isProxyMode()) { bar.style.display = 'none'; return; }
      bar.style.display = '';
      // A redraw that is genuinely needed, the links having changed, still
      // must not close a menu somebody has open. Noted before the markup goes.
      const oldMenu = bar.querySelector('.account-menu');
      const wasOpen = !!(oldMenu && !oldMenu.hidden);
      if (forgetOpenMenu) { forgetOpenMenu(); forgetOpenMenu = null; }
      const s = auth.loadSession();
      const signedIn = !!(s && s.session && (!s.expiresAt || s.expiresAt > Date.now()));

      // Below the rest and above signing in or out: a thing done once, not
      // every visit, and not one to tap by mistake reaching for the page links.
      const installItem = install.offered()
        ? '<button type="button" class="account-menu-item" role="menuitem" data-act="install">Install app</button>' : '';

      // Light or dark, for everybody, signed in or not. It is why there is
      // always a menu now: it used to collapse to a lone Sign in button when
      // there was nothing else to put in it.
      const themeItem = `<button type="button" class="account-menu-item" role="menuitem" data-act="theme" ` +
        `aria-label="Theme: ${theme.label()}. Tap to change">Theme: ${theme.label()}</button>`;

      // Four buttons and an address did not fit across a phone: the address got
      // cut to two characters and the buttons wrapped onto their own line above
      // the wordmark. All of it lives behind one control now, the address
      // included, which is why the header can hold it.
      const email = signedIn ? (s.email || s.username || 'account') : null;
      const isAdmin = signedIn && s.role === 'admin';
      bar.innerHTML =
        '<button type="button" class="account-menu-btn" aria-haspopup="true" aria-expanded="false" ' +
          'aria-label="Menu"><span class="account-bars"></span></button>' +
        '<div class="account-menu" role="menu" hidden>' +
          '<div class="account-menu-nav"></div>' +
          // Above the account items and below the page links, because it is
          // about the page, not about you.
          (tutorial.has()
            ? '<button type="button" class="account-menu-item" role="menuitem" data-act="tutorial">How this page works</button>'
            : '') +
          (signedIn
            ? '<div class="account-menu-who"></div>' +
              (isAdmin ? '<a class="account-menu-item" role="menuitem" href="/admin">Admin</a>' : '') +
              // The profile is a page now, with the name and goals modal
              // one button inside it: races and results do not fit a modal.
              '<a class="account-menu-item" role="menuitem" href="/profile">Profile</a>' +
              '<button type="button" class="account-menu-item" role="menuitem" data-act="account">Account</button>' +
              '<button type="button" class="account-menu-item" role="menuitem" data-act="feedback">Send feedback</button>' +
              themeItem + installItem +
              '<button type="button" class="account-menu-item danger" role="menuitem" data-act="signout">Sign out</button>'
            : '<button type="button" class="account-menu-item" role="menuitem" data-act="feedback">Send feedback</button>' +
              themeItem + installItem +
              '<button type="button" class="account-menu-item" role="menuitem" data-act="signin">Sign in</button>') +
        '</div>';

      // Where you can go, above who you are. The same elements every render,
      // moved back in rather than rebuilt, so whatever the page has done to
      // them survives a sign-in or sign-out.
      const nav = bar.querySelector('.account-menu-nav');
      for (const a of navLinks) nav.appendChild(a);
      nav.hidden = !navLinks.length;

      if (signedIn) {
        // The only place the address appears now, so it is never abbreviated.
        bar.querySelector('.account-menu-who').textContent = email;
      }

      // Feedback nobody has read yet, shown against the one menu item that
      // leads to it. An operator should not have to remember to go and look,
      // and mail is not a queue: it gets read on a laptop days later, or not
      // at all. Failures are silent on purpose, since a number on a menu is
      // not worth an error message.
      if (isAdmin) {
        // Once per page load, not once per render. This render runs from
        // nav._build, which runs from setRace, which every race page calls
        // inside load() — and load() is the poll. At a five second interval
        // that was 720 of these an hour, each one a KV list() on the worker,
        // against a free-plan allowance of a thousand a day: an admin with a
        // pit board open exhausted the day's budget in under ninety minutes,
        // and the first thing to say so was Manage access refusing to load.
        //
        // Holding the promise rather than the answer means concurrent renders
        // share one request too. A badge counting unread feedback has no business
        // being live to the second.
        if (!feedbackCountOnce) feedbackCountOnce = api.feedbackCount(feedback.seen());
        feedbackCountOnce.then((r) => {
          const item = bar.querySelector('a[href="/admin"]');
          if (!item || !r || !r.new) return;
          item.classList.add('has-count');
          const tag = document.createElement('span');
          tag.className = 'menu-count';
          tag.textContent = r.new > 99 ? '99+' : String(r.new);
          tag.title = `${r.new} unread feedback report${r.new > 1 ? 's' : ''}`;
          item.appendChild(tag);
        }).catch(() => {});
      }

      const btn = bar.querySelector('.account-menu-btn');
      const menu = bar.querySelector('.account-menu');

      function closeMenu(refocus) {
        if (menu.hidden) return;
        menu.hidden = true;
        btn.setAttribute('aria-expanded', 'false');
        document.removeEventListener('click', onDocClick, true);
        document.removeEventListener('keydown', onKey, true);
        if (refocus) btn.focus();
      }
      function onDocClick(e) { if (!bar.contains(e.target)) closeMenu(false); }
      function onKey(e) { if (e.key === 'Escape') { e.stopPropagation(); closeMenu(true); } }
      function openMenu(focusFirst) {
        menu.hidden = false;
        btn.setAttribute('aria-expanded', 'true');
        // Captured, so a click anywhere else closes it before that click does
        // whatever else it was going to do.
        document.addEventListener('click', onDocClick, true);
        document.addEventListener('keydown', onKey, true);
        forgetOpenMenu = () => {
          document.removeEventListener('click', onDocClick, true);
          document.removeEventListener('keydown', onKey, true);
        };
        const first = focusFirst && menu.querySelector('.account-menu-item');
        if (first) first.focus();
      }

      btn.addEventListener('click', () => {
        if (!menu.hidden) return closeMenu(false);
        openMenu(true);
      });
      // Put back as it was, without moving focus: whoever had it open is
      // reading, not starting over.
      if (wasOpen) openMenu(false);

      menu.addEventListener('click', (e) => {
        const item = e.target.closest('.account-menu-item');
        if (!item) return;
        const act = item.dataset.act;
        if (act === 'theme') {
          // Changed in place, with the menu left open on the same item, so
          // the three can be stepped through and seen.
          theme.next();
          item.textContent = 'Theme: ' + theme.label();
          item.setAttribute('aria-label', `Theme: ${theme.label()}. Tap to change`);
          return;
        }
        closeMenu(false);
        if (act === 'tutorial') tutorial.open();
        else if (act === 'feedback') openFeedbackModal();
        else if (act === 'account') openAccountModal();
        else if (act === 'signin') openSigninModal();
        else if (act === 'install') install.open();
        else if (act === 'signout') { auth.logout(); location.reload(); }

      });
    }

    // Let auth.saveSession/clearSession refresh the bar on later sign-in/out.
    accountWidgetRender = render;

    // hub.json may still be loading; render once now and again once it resolves.
    render();
    hub.load().then(render);
  }

  // ---------- beta badge ----------
  // SendOff is being used on real races while it is still being built, so it
  // says so, on every page, next to its own name. Mounted from here rather
  // than written into eleven headers, because the day it comes off it should
  // come off everywhere at once.
  //
  // Deliberately not a button. It sits on the pit board and the racer page,
  // where every tappable thing is something a crew member might mean to press
  // with cold hands mid-race; a badge that opened a dialog there would be a
  // trap. The explanation lives on the intro screen, where there is room for
  // it and nobody is in a hurry.
  function mountBetaBadge() {
    for (const meta of document.querySelectorAll('.brand-meta')) {
      if (meta.querySelector('.beta-badge')) continue;
      const wm = meta.querySelector('.wordmark');
      if (!wm) continue;
      const tag = document.createElement('span');
      tag.className = 'beta-badge';
      tag.textContent = 'Beta';
      tag.title = 'SendOff is new and still changing. It is being used on real races; expect rough edges.';
      wm.insertAdjacentElement('afterend', tag);
    }
  }

  function mountHeaderExtras() {
    // Anything written with no signal goes out now, quietly.
    feedback.flush().catch(() => {});
    // The badge first: the account widget hoists the page's own links out of
    // this row and tidies the separators around them, and it should see the
    // row in its final shape.
    mountBetaBadge();
    mountAccountWidget();
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', mountHeaderExtras);
  } else {
    mountHeaderExtras();
  }

  // Tapping the live-pulse dot in the header refreshes the page.
  function wirePulseRefresh() {
    document.querySelectorAll('.pulse').forEach(el => {
      if (el.dataset.pulseWired) return;
      el.dataset.pulseWired = '1';
      el.setAttribute('role', 'button');
      el.setAttribute('tabindex', '0');
      el.setAttribute('title', 'Refresh');
      el.setAttribute('aria-label', 'Refresh');
      el.addEventListener('click', () => location.reload());
      el.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); location.reload(); }
      });
    });
  }
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', wirePulseRefresh);
  } else {
    wirePulseRefresh();
  }

  // ---------- charts ----------
  // Builds the race charts into a container element. Shared by charts.html
  // and print-report.html so both render identically. Needs the .chart-*
  // CSS classes on the host page.
  const charts = {
    _esc(s) {
      return String(s == null ? '' : s)
        .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
    },

    // Calls redraw when the element is shown at a different width from the
    // one it was drawn at. One observer per element, holding the latest redraw.
    _redrawOnResize(el, drawnAt, redraw) {
      el._drawnAt = drawnAt; el._redraw = redraw;
      if (el._resizeWatch || typeof ResizeObserver === 'undefined') return;
      el._resizeWatch = new ResizeObserver(() => {
        const w = Math.floor(el.clientWidth || el.getBoundingClientRect().width);
        if (w >= 200 && Math.abs(w - el._drawnAt) > 1) el._redraw();
      });
      el._resizeWatch.observe(el);
    },

    _linePath(points, xs, ys) {
      if (!points.length) return '';
      return points.map((p, i) => (i === 0 ? 'M' : 'L') + xs(p.x).toFixed(1) + ',' + ys(p.y).toFixed(1)).join(' ');
    },

    // Draw a line chart into the given <svg> element. Drawn at the width it
    // is shown at, so the labels are the size they say: drawn at a fixed 1000
    // and shrunk to a phone, their 11px came out under 4. Redrawn when that
    // width changes; a chart not yet on screen is drawn at 1000 until it is.
    lineChart(svg, series, opts) {
      if (!svg) return;
      opts = opts || {};
      const shown = Math.floor(svg.clientWidth || svg.getBoundingClientRect().width);
      const W = shown >= 200 ? shown : 1000;
      const H = Math.round(Math.min(opts.height || 320, Math.max(180, W * 0.55)));
      charts._redrawOnResize(svg, W, () => charts.lineChart(svg, series, opts));
      const padL = 56, padR = 16, padT = 16, padB = 32;
      const innerW = W - padL - padR, innerH = H - padT - padB;

      const allX = series.flatMap(s => [...s.points, ...(s.projection || [])].map(p => p.x));
      const allY = series.flatMap(s => [...s.points, ...(s.projection || [])].map(p => p.y));
      // A target is either one number, or a staircase: [{x, y}, ...] giving the
      // goal in force from that x onward. Bands make the second shape the
      // honest one, since a race whose plan steps down at hour six never had a
      // single horizontal line to draw.
      const targetSteps = Array.isArray(opts.target)
        ? opts.target.filter(t => t && Number.isFinite(+t.x) && Number.isFinite(+t.y))
                     .map(t => ({ x: +t.x, y: +t.y })).sort((a, b) => a.x - b.x)
        : null;
      if (targetSteps) targetSteps.forEach(t => allY.push(t.y));
      else if (opts.target != null) allY.push(opts.target);
      const xMin = opts.xMin != null ? opts.xMin : Math.min(...allX, 0);
      const xMax = opts.xMax != null ? opts.xMax : Math.max(...allX, 1);
      const yMin = opts.yMin != null ? opts.yMin : Math.min(...allY, 0);
      const yMax = opts.yMax != null ? opts.yMax : Math.max(...allY, 1);

      const xScale = x => padL + ((x - xMin) / Math.max(0.001, xMax - xMin)) * innerW;
      const yScale = y => padT + innerH - ((y - yMin) / Math.max(0.001, yMax - yMin)) * innerH;

      const xTicks = opts.xTicks || 6;
      const yTicks = opts.yTicks || 5;
      let grid = '', xAxis = '', yAxis = '';
      for (let i = 0; i <= yTicks; i++) {
        const y = yMin + (i / yTicks) * (yMax - yMin);
        const yy = yScale(y).toFixed(1);
        grid += `<line x1="${padL}" y1="${yy}" x2="${W - padR}" y2="${yy}"/>`;
        yAxis += `<text x="${padL - 8}" y="${yy}" text-anchor="end" dominant-baseline="middle">${(opts.yFmt ? opts.yFmt(y) : y.toFixed(1))}</text>`;
      }
      // Every tick keeps its place, but on a narrow chart only every second
      // or third is labelled, so the labels do not run into each other.
      const labelEvery = Math.max(1, Math.ceil((xTicks + 1) / Math.max(2, Math.floor(innerW / 56))));
      for (let i = 0; i <= xTicks; i++) {
        if (i % labelEvery) continue;
        const x = xMin + (i / xTicks) * (xMax - xMin);
        const xx = xScale(x).toFixed(1);
        xAxis += `<text x="${xx}" y="${H - padB + 16}" text-anchor="middle">${(opts.xFmt ? opts.xFmt(x) : x.toFixed(1))}</text>`;
      }
      const axisLines =
        `<line x1="${padL}" y1="${padT}" x2="${padL}" y2="${H - padB}"/>` +
        `<line x1="${padL}" y1="${H - padB}" x2="${W - padR}" y2="${H - padB}"/>`;

      let lines = '';
      // Goals first, so the racer's own line is drawn over theirs.
      for (const s of series) {
        if (s.goal && s.goal.length >= 2) {
          lines += `<path class="data-line goal-line" d="${charts._linePath(s.goal, xScale, yScale)}" stroke="${s.color}"/>`;
        }
      }
      for (const s of series) {
        lines += `<path class="data-line" d="${charts._linePath(s.points, xScale, yScale)}" stroke="${s.color}"/>`;
        if (s.projection && s.projection.length >= 2) {
          lines += `<path class="data-line projection" d="${charts._linePath(s.projection, xScale, yScale)}" stroke="${s.color}"/>`;
          const end = s.projection[s.projection.length - 1];
          lines += `<circle class="data-dot projection-dot" cx="${xScale(end.x).toFixed(1)}" cy="${yScale(end.y).toFixed(1)}" r="4" fill="${s.color}"/>`;
        }
        if (opts.dots !== false) {
          for (const p of s.points) {
            lines += `<circle class="data-dot" cx="${xScale(p.x).toFixed(1)}" cy="${yScale(p.y).toFixed(1)}" r="3" fill="${s.color}"/>`;
          }
        }
      }

      let target = '';
      if (targetSteps && targetSteps.length) {
        // Drawn as a staircase: flat across each band, a riser at each change.
        let d = '', prev = null;
        for (const t of targetSteps) {
          const x = xScale(Math.max(xMin, t.x)).toFixed(1);
          const y = yScale(t.y).toFixed(1);
          d += prev === null ? `M ${padL} ${y}` : ` L ${x} ${prev} L ${x} ${y}`;
          prev = y;
        }
        if (prev !== null) d += ` L ${W - padR} ${prev}`;
        const last = targetSteps[targetSteps.length - 1];
        target = `<path class="target" d="${d}" fill="none"/>` +
          `<text class="target-label" x="${W - padR}" y="${yScale(last.y) - 4}" text-anchor="end">` +
          `target ${opts.yFmt ? opts.yFmt(last.y) : last.y}</text>`;
      } else if (opts.target != null && opts.target >= yMin && opts.target <= yMax) {
        const ty = yScale(opts.target).toFixed(1);
        target = `<line class="target" x1="${padL}" y1="${ty}" x2="${W - padR}" y2="${ty}"/>` +
          `<text class="target-label" x="${W - padR}" y="${ty - 4}" text-anchor="end">target ${opts.yFmt ? opts.yFmt(opts.target) : opts.target}</text>`;
      }
      let cutoff = '';
      if (opts.cutoff != null && opts.cutoff >= yMin && opts.cutoff <= yMax) {
        const cy = yScale(opts.cutoff).toFixed(1);
        cutoff = `<line class="cutoff" x1="${padL}" y1="${cy}" x2="${W - padR}" y2="${cy}"/>` +
          // At the left end when vertical lines are drawn too, since the
          // finish cutoff's label is up the line at the right end.
          (opts.vlines && opts.vlines.length
            ? `<text class="cutoff-label" x="${padL + 6}" y="${cy + 14}" text-anchor="start">${charts._esc(opts.cutoffLabel || 'cutoff')}</text>`
            : `<text class="cutoff-label" x="${W - padR}" y="${cy + 14}" text-anchor="end">${charts._esc(opts.cutoffLabel || 'cutoff')}</text>`);
      }
      // Times that matter, as vertical lines: on the cumulative chart, every
      // cutoff on the race clock. Labelled up the line from the top, and a
      // label that would sit on its neighbour's is left off rather than
      // stacked; the line still shows.
      let vlines = '', lastLabelX = -Infinity;
      for (const v of (opts.vlines || []).slice().sort((a, b) => a.x - b.x)) {
        if (!(v.x >= xMin && v.x <= xMax)) continue;
        const vx = xScale(v.x);
        vlines += `<line class="cutoff" x1="${vx.toFixed(1)}" y1="${padT}" x2="${vx.toFixed(1)}" y2="${H - padB}"/>`;
        if (v.label && vx - lastLabelX >= 14) {
          vlines += `<text class="cutoff-label" transform="translate(${(vx - 4).toFixed(1)} ${padT + 6}) rotate(-90)" text-anchor="end">${charts._esc(v.label)}</text>`;
          lastLabelX = vx;
        }
      }

      svg.setAttribute('viewBox', `0 0 ${W} ${H}`);
      svg.innerHTML =
        `<g class="grid">${grid}</g>` +
        `<g class="axis">${axisLines}${xAxis}${yAxis}</g>` +
        `${target}${cutoff}${vlines}${lines}`;
    },

    // Where the pace so far is heading, for the cumulative chart: a curve to
    // the finish rather than a straight line, because a racer slowing down
    // through the night will not finish at the speed they had at dawn, and
    // one picking it up will beat it.
    //
    // Each finished leg gives a rate: the hours it took, with the stop before
    // it, over its effort, which is its miles plus a mile for every 1,000 ft
    // of climb (as Race.skip shares out a missed check-in). A line is fitted
    // through the last eight of those against how far into the race each
    // one was, the latest counted most, and each leg still to come gets the
    // rate that line gives where it falls, times its own effort. The trend is
    // held between three quarters and 1.8 times the rate now, so one fast leg
    // down a hill cannot promise a sprint to the finish. Needs three finished
    // legs; with fewer, null, and the caller draws the straight line.
    //
    // cp: the finished legs as chart points { x: hours, y: miles, leg }.
    // here: where they are now. Returns chart points from here, or null.
    trendProjection(cfg, cp, startX, here, maxX) {
      const effortOf = (i) => {
        const d = course.legAt(cfg, i) || {};
        return Math.max(0, +d.distanceMi || 0) + Math.max(0, +d.elevationGainFt || 0) / 1000;
      };
      const rates = [];
      let prevX = startX, E = 0;
      for (const p of cp) {
        const e = effortOf(p.leg), h = p.x - prevX;
        if (e > 0 && h > 0) rates.push({ mid: E + e / 2, rate: h / e });
        prevX = p.x; E += e;
      }
      const recent = rates.slice(-8);
      if (recent.length < 3) return null;
      let sw = 0, sx = 0, sy = 0, sxx = 0, sxy = 0;
      recent.forEach((r, k) => {
        const w = k + 1;
        sw += w; sx += w * r.mid; sy += w * r.rate; sxx += w * r.mid * r.mid; sxy += w * r.mid * r.rate;
      });
      const den = sw * sxx - sx * sx;
      const slope = den > 1e-9 ? (sw * sxy - sx * sy) / den : 0;
      const mean = sy / sw;
      let rNow = mean + slope * (E - sx / sw);
      if (!(rNow > 0)) rNow = mean;
      if (!(rNow > 0)) return null;
      const lo = rNow * 0.75, hi = rNow * 1.8;
      const rateAt = (m) => Math.min(hi, Math.max(lo, rNow + slope * (m - E)));

      const total = course.legCount(cfg);
      const cur = cp[cp.length - 1].leg + 1;
      const out = [{ x: here.x, y: here.y }];
      let t = here.x, eAt = E;
      for (let i = cur; i <= total; i++) {
        const d = course.legAt(cfg, i);
        if (!d) break;
        const e = effortOf(i);
        const startMi = d.cumulativeMi - (+d.distanceMi || 0);
        // Only the part still to run, on whichever leg they are really on.
        // That is usually the one after the last check-in, but a racer who
        // checks in only at the pit is placed by distance, part way round a
        // lap whose stations they have not pressed: counting those legs in
        // full put the line up to a lap too far out.
        const done = d.distanceMi > 0
          ? Math.max(0, Math.min(1, (here.y - startMi) / d.distanceMi))
          : (here.y >= d.cumulativeMi ? 1 : 0);
        if (done >= 1 && i < total) { eAt += e; continue; }
        const left = e * (1 - done);
        const dt = left * rateAt(eAt + e * done + left / 2);
        if (t + dt >= maxX) {
          const f = dt > 0 ? (maxX - t) / dt : 0;
          const fromMi = Math.max(here.y, startMi);
          out.push({ x: maxX, y: fromMi + (d.cumulativeMi - fromMi) * f });
          return out.length >= 2 ? out : null;
        }
        t += dt; eAt += e;
        out.push({ x: t, y: d.cumulativeMi });
      }
      return out.length >= 2 ? out : null;
    },

    // Where a racer on their goal would be, hour by hour, for the cumulative
    // chart: [{ x: hours, y: miles }], or null with no goal. A finish time is
    // shared out over the legs the way a trail runner plans one, by distance
    // with every 1,000 ft of climb counted as another mile, so the line
    // steepens on the flat and eases on the climbs rather than being one
    // straight diagonal. A timed race's goal is a distance by the end of the
    // clock, at an even pace.
    goalLine(cfg, runner, startX, cutoffHours) {
      const g = goal.of(cfg, runner);
      if (!g) return null;
      if (course.isTimed(cfg)) {
        return g.mi > 0 && cutoffHours > 0 ? [{ x: startX, y: 0 }, { x: startX + cutoffHours, y: g.mi }] : null;
      }
      const n = course.legCount(cfg);
      const legs = [];
      for (let i = 1; i <= n; i++) {
        const d = course.legAt(cfg, i) || {};
        const mi = Math.max(0, +d.distanceMi || 0);
        legs.push({ mi, w: mi + Math.max(0, +d.elevationGainFt || 0) / 1000 });
      }
      const total = legs.reduce((a, l) => a + l.w, 0);
      if (!(total > 0)) return null;
      const pts = [{ x: startX, y: 0 }];
      let w = 0, mi = 0;
      for (const l of legs) {
        w += l.w; mi += l.mi;
        pts.push({ x: startX + g.hours * w / total, y: mi });
      }
      return pts;
    },

    // An axis of leg numbers with a tick on whole legs only. The ticks used to
    // be the span divided into ten, so nine legs ticked every 0.9 of a leg and
    // rounding the labels printed some leg numbers twice and skipped others.
    // At most ten ticks, every leg or every few, the end pushed out to fit.
    legAxis(lo, hi) {
      const span = Math.max(1, hi - lo);
      const step = Math.max(1, Math.ceil(span / 10));
      const ticks = Math.max(1, Math.ceil(span / step));
      return { xMin: lo, xMax: lo + ticks * step, xTicks: ticks };
    },

    // A runner's stops, as minutes at the end of each leg that ends at a place
    // they stop. Not checkpoints: a turnaround with no aid is gone straight
    // through, and drawing it as a stop put a 0 on the chart every lap.
    pitStops(runner, cfg) {
      const sorted = (runner.legs || []).slice().sort((a, b) => a.index - b.index);
      const pts = [];
      for (let i = 0; i < sorted.length - 1; i++) {
        if (!sorted[i].endTime || !sorted[i + 1].startTime) continue;
        if ((course.legAt(cfg, sorted[i].index) || {}).checkpoint) continue;
        pts.push({ x: sorted[i].index, y: (new Date(sorted[i + 1].startTime) - new Date(sorted[i].endTime)) / 60000 });
      }
      return pts;
    },

    // Build the chart cards into `container` and draw every chart.
    render(container, cfg, data) {
      if (!container || !cfg || !data) return;
      const runners = (data.runners || []).map(d => {
        const meta = (cfg.runners || []).find(r => r.id === d.id) || {};
        return { ...meta, ...d };
      });
      // Timeline origin: race start, or the earliest logged leg if activity
      // predates it: keeps the cumulative x-axis from going negative.
      let originMs = new Date(cfg.startTime).getTime();
      for (const r of runners) {
        for (const l of (r.legs || [])) {
          if (l.startTime) originMs = Math.min(originMs, new Date(l.startTime).getTime());
        }
      }
      const start = new Date(originMs);
      const cutoffHours = (cfg.cutoffs && cfg.cutoffs.totalHours) || 0;
      const totalDist = course.totalDistanceMi(cfg);
      // A timed race has as many legs as the furthest runner has run.
      const legCount = course.isTimed(cfg)
        ? Math.max(1, ...runners.map(r => course.legCountFor(cfg, r)))
        : course.legCount(cfg);

      // Goals belong to runners now, so the goal line on a chart of everyone's
      // intake is drawn only when they are all on the same plan. With one
      // runner, which is most races, that is always true and it is theirs.
      const agree = fuel.plansAgree(cfg);
      const plan = fuel.forRunner(cfg, runners[0]);

      const legendHtml = runners.map(r =>
        `<span><span class="legend-dot" style="background:${safeColor(r.color, 'var(--accent)')}"></span>${charts._esc(r.name)}</span>`
      ).join('');

      // Climb and descent per leg (2026-11-21), when the course has them:
      // from a course file or typed in, on the same leg axis as the pace
      // above it, so a slow leg can be read against its hill. A course with
      // no elevation gets no empty chart. Its legend is the two lines, in the
      // board's neutral inks: the racers' colours are for racers.
      const elevLegs = [];
      for (let i = 1; i <= legCount; i++) {
        const d = course.legAt(cfg, i);
        if (d && (d.elevationGainFt != null || d.elevationLossFt != null)) {
          elevLegs.push({ i, gain: +d.elevationGainFt || 0, loss: Math.abs(+d.elevationLossFt || 0) });
        }
      }
      const elevCard = elevLegs.length
        ? `<div class="chart-card"><div class="chart-head"><div>` +
          `<div class="chart-title">Elevation per leg</div><div class="chart-sub">Climb and descent on each leg (${charts._esc(units.elevationLabel(cfg))}); descent below the line</div>` +
          `</div><div class="chart-legend"><span><span class="legend-dot" style="background:var(--text-dim)"></span>Climb</span>` +
          `<span><span class="legend-dot" style="background:var(--text-muted)"></span>Descent</span></div></div>` +
          `<svg id="chart-elev" class="chart-svg"></svg></div>`
        : '';
      const card = (title, sub, svgId) =>
        `<div class="chart-card"><div class="chart-head"><div>` +
        `<div class="chart-title">${title}</div><div class="chart-sub">${sub}</div>` +
        `</div><div class="chart-legend">${legendHtml}</div></div>` +
        `<svg id="${svgId}" class="chart-svg"></svg></div>`;

      container.innerHTML =
        card('Leg time', 'Time per leg, by leg index', 'chart-leg-time') +
        card('Leg pace', 'Per-leg pace (' + units.paceLabel(cfg) + ')', 'chart-pace') +
        elevCard +
        card('Aid station time', 'Minutes stopped at aid or the pit, after each leg; checkpoints are not stops', 'chart-pit') +
        // A race that tracks no fuel gets no empty grid to explain.
        (fuel.metrics(cfg).length
          ? '<div class="intake-grid">' +
              fuel.metrics(cfg).map(m =>
                `<div class="intake-card"><h3>${charts._esc(fuel.fieldLabel(m))} / hour` +
                (agree ? '' : ' <span class="chart-sub">goals differ per runner</span>') +
                `</h3><svg id="chart-fuel-${m.key}" class="chart-svg"></svg></div>`).join('') +
            '</div>'
          : '') +
        card('Cumulative progress', (course.isTimed(cfg)
          ? 'Distance covered over race time; dashed = where the pace so far ends up when the clock stops'
          : 'Distance covered over race time; dashed = projected finish, red lines = cutoffs') +
          (runners.some(r => goal.of(cfg, r)) ? '; dotted = on goal' : ''), 'chart-cum');
      const svg = id => container.querySelector('#' + id);

      const legTimeSeries = runners.map(r => {
        const pts = [];
        for (const l of (r.legs || [])) {
          if (l.startTime && l.endTime) {
            pts.push({ x: l.index, y: (new Date(l.endTime) - new Date(l.startTime)) / 1000 });
          }
        }
        return { name: r.name, color: safeColor(r.color, 'var(--accent)'), points: pts };
      });
      charts.lineChart(svg('chart-leg-time'), legTimeSeries, {
        height: 320, ...charts.legAxis(1, legCount),
        yFmt: s => fmt.durationShort(s), xFmt: x => 'L' + Math.round(x)
      });

      const paceSeries = runners.map(r => {
        const pts = [];
        for (const l of (r.legs || [])) {
          if (l.startTime && l.endTime) {
            const def = course.legAt(cfg, l.index);
            const dist = (def && def.distanceMi) || 0;
            if (dist > 0) pts.push({ x: l.index, y: ((new Date(l.endTime) - new Date(l.startTime)) / 1000) / dist });
          }
        }
        return { name: r.name, color: safeColor(r.color, 'var(--accent)'), points: pts };
      });
      charts.lineChart(svg('chart-pace'), paceSeries, {
        height: 260, ...charts.legAxis(1, legCount),
        yFmt: s => units.pace(s, cfg), xFmt: x => 'L' + Math.round(x)
      });

      if (elevLegs.length) {
        const ev = ft => Math.round(units.elevationVal(ft, cfg));
        charts.lineChart(svg('chart-elev'), [
          { name: 'Climb', color: 'var(--text-dim)', points: elevLegs.map(l => ({ x: l.i, y: ev(l.gain) })) },
          { name: 'Descent', color: 'var(--text-muted)', points: elevLegs.map(l => ({ x: l.i, y: -ev(l.loss) })) }
        ], {
          height: 240, ...charts.legAxis(1, legCount),
          yFmt: y => (y > 0 ? '+' : '') + Math.round(y).toLocaleString(), xFmt: x => 'L' + Math.round(x)
        });
      }

      const pitSeries = runners.map(r => ({ name: r.name, color: safeColor(r.color, 'var(--accent)'), points: charts.pitStops(r, cfg) }));
      charts.lineChart(svg('chart-pit'), pitSeries, {
        height: 240, ...charts.legAxis(1, Math.max(1, legCount - 1)),
        yFmt: y => y.toFixed(0) + 'm', xFmt: x => 'L' + Math.round(x)
      });

      const intakeOne = extract => runners.map(r => {
        const pts = [];
        for (const l of (r.legs || [])) {
          if (l.startTime && l.endTime) {
            const hours = ((new Date(l.endTime) - new Date(l.startTime)) / 1000) / 3600;
            const val = extract(l);
            if (val != null && hours > 0) pts.push({ x: l.index, y: val / hours });
          }
        }
        return { name: r.name, color: safeColor(r.color, 'var(--accent)'), points: pts };
      });
      // These charts run on leg index, and bands are stated in hours, so a
      // banded goal has to be placed at the leg where that hour arrives. Which
      // leg that is depends on the runner, and one line is drawn for all of
      // them, so it is placed by whoever is furthest along: the plan as the
      // race is actually unfolding rather than an average of nobody.
      const bands = fuel.bands(plan);
      const pace = runners
        .map(r => (r.legs || []).filter(l => l.startTime && l.endTime).sort((a, b) => a.index - b.index))
        .sort((a, b) => b.length - a.length)[0] || [];
      const raceStart = cfg.startTime ? new Date(cfg.startTime).getTime() : null;
      const legIndexAtHour = (h) => {
        if (!raceStart || !pace.length) return null;
        for (const l of pace) {
          if ((new Date(l.endTime).getTime() - raceStart) / 3600000 >= h) return l.index;
        }
        return null;     // that hour has not been reached yet
      };

      for (const m of fuel.metrics(plan)) {
        // One line drawn across everyone's intake can only speak for one plan.
        // When the runners are on different ones there is no such line to draw,
        // so the chart shows the intake and says why the goal is missing rather
        // than picking a runner and implying it is everybody's.
        let target = agree ? m.targetPerHour : null;
        if (agree && bands.length) {
          const steps = [];
          for (const b of bands) {
            const y = fuel.targetAt(plan, m.key, b.fromHour);
            if (y == null) continue;
            const x = b.fromHour <= 0 ? 1 : legIndexAtHour(b.fromHour);
            if (x == null) continue;
            if (steps.length && steps[steps.length - 1].y === y) continue;
            steps.push({ x, y });
          }
          // A metric no band changes collapses to one value, which is a flat
          // line and should be drawn as one rather than as a staircase of one
          // step. Only a goal that actually moves gets the staircase.
          if (steps.length > 1) target = steps;
          else if (steps.length === 1) target = steps[0].y;
        }
        charts.lineChart(svg('chart-fuel-' + m.key), intakeOne(l => l[m.key]), {
          height: 220, xMin: 1, xMax: legCount,
          target: target == null ? undefined : target,
          yFmt: y => m.decimals ? y.toFixed(m.decimals) : Math.round(y)
        });
      }

      // Cumulative progress with the clipped pace-projection ray.
      const raceStartMs = new Date(cfg.startTime).getTime();
      const cutoffWindowX = (raceStartMs - start.getTime()) / 3600000 + (cutoffHours || 24);
      const cumSeries = runners.map(r => {
        const sorted = (r.legs || []).slice().sort((a, b) => a.index - b.index);
        const pts = [{ x: 0, y: 0 }];
        const completed = [];
        let miles = 0;
        for (const l of sorted) {
          if (l.endTime) {
            const def = course.legAt(cfg, l.index);
            miles += (def && def.distanceMi) || 0;
            const p = { x: (new Date(l.endTime) - start) / 3600000, y: miles, leg: l.index };
            pts.push(p); completed.push(p);
          }
        }
        const pred = compute.predictedMileage(r, cfg);
        const onCourse = pred.state === 'on-course' || pred.state === 'in-pit';
        if (onCourse) pts.push({ x: (Date.now() - start) / 3600000, y: pred.courseMi });
        const firstLeg = sorted.find(l => l.startTime);
        const runnerStartX = firstLeg ? (new Date(firstLeg.startTime) - start) / 3600000 : 0;
        return {
          name: r.name, color: safeColor(r.color, 'var(--accent)'), points: pts,
          _completed: completed, _onCourse: onCourse, _runnerStartX: runnerStartX
        };
      });
      // Each racer's goal, from when they started (or the gun, before they have).
      cumSeries.forEach((s, i) => {
        const line = charts.goalLine(cfg, runners[i], s._runnerStartX, cutoffHours || 24);
        if (line) s.goal = line;
      });
      let cumMaxX = cutoffWindowX;
      cumSeries.forEach(s => [...s.points, ...(s.goal || [])].forEach(p => { if (p.x > cumMaxX) cumMaxX = p.x; }));
      // A timed race has no distance to finish at, so there is no finish to
      // project to and no distance to draw a cutoff at: the clock is the
      // cutoff, and it is the end of the time axis. The dashed line goes to
      // where the pace so far puts each runner when it stops, the same figure
      // the race page shows under At the end.
      const timed = course.isTimed(cfg);
      if (timed) {
        cumSeries.forEach((s, i) => {
          const c = compute.runner(runners[i], cfg);
          const here = s.points[s.points.length - 1];
          if (c.projectedMiles == null || !s._completed.length) return;
          if (cutoffWindowX > here.x && c.projectedMiles > here.y) {
            s.projection = [{ x: here.x, y: here.y }, { x: cutoffWindowX, y: c.projectedMiles }];
          }
        });
      }
      cumSeries.forEach(s => {
        const cp = s._completed;
        if (timed || !s._onCourse || !cp.length) return;
        const here = s.points[s.points.length - 1];
        if (here.y <= 0 || here.y >= totalDist || here.x >= cumMaxX) return;
        // The trend in their pace, leg by leg, carried to the finish with
        // each leg's climb counted. Only when there is too little to read a
        // trend from does it fall back to the straight line below.
        const curve = charts.trendProjection(cfg, cp, s._runnerStartX, here, cumMaxX);
        if (curve) { s.projection = curve; return; }
        const last = cp[cp.length - 1];
        const anchor = cp.length >= 4 ? cp[cp.length - 4] : { x: s._runnerStartX, y: 0 };
        const dt = last.x - anchor.x, dm = last.y - anchor.y;
        if (dt <= 0 || dm <= 0) return;
        const mph = dm / dt;
        const goalH = here.x + (totalDist - here.y) / mph;
        let endH, endMiles;
        if (goalH <= cumMaxX) { endH = goalH; endMiles = totalDist; }
        else { endH = cumMaxX; endMiles = here.y + (cumMaxX - here.x) * mph; }
        if (endH > here.x) s.projection = [{ x: here.x, y: here.y }, { x: endH, y: endMiles }];
      });
      // Up to the course for a race to a finish. For a timed race, up to the
      // furthest anybody has gone or is headed, or their goal before anybody
      // has gone anywhere, rounded to a top that five gridlines divide evenly.
      let cumMaxY = totalDist;
      if (timed) {
        let far = 0;
        cumSeries.forEach(s => [...s.points, ...(s.projection || [])].forEach(p => { if (p.y > far) far = p.y; }));
        if (!far) runners.forEach(r => { const g = goal.of(cfg, r); if (g && g.mi > far) far = g.mi; });
        const step = (far || 10) / 5, mag = Math.pow(10, Math.floor(Math.log10(step)));
        cumMaxY = 5 * mag * ([1, 2, 2.5, 5, 10].find(m => m * mag >= step - 1e-9) || 10);
      }
      // Every cutoff on the race clock, as a vertical line: each aid station's,
      // the last lap's start, and the finish. Hours from the gun, put on this
      // axis, which starts at the earliest logged leg if that came first.
      const gunX = (raceStartMs - start.getTime()) / 3600000;
      const cutoffLines = [];
      // Two cutoffs at the same moment are one line. When one of them is the
      // finish it is named for that: on a loop course the last lap's own
      // cutoff is the finish cutoff, and the line read "Lap 6".
      const atHours = (h, label, wins) => {
        if (h === '' || h == null || !isFinite(+h) || +h <= 0) return;
        const same = cutoffLines.find(c => Math.abs(c.x - (gunX + +h)) < 1e-6);
        if (same) { if (wins) same.label = label; return; }
        cutoffLines.push({ x: gunX + +h, label });
      };
      if (!timed) {
        for (let i = 1; i <= legCount; i++) {
          const d = course.legAt(cfg, i);
          if (d) atHours(d.arriveCutoffHours, d.toAid || d.name);
        }
      }
      const cuts = cfg.cutoffs || {};
      atHours(cuts.lastLegStartHours, cfg.courseType === 'loops' ? 'Last lap start' : 'Last leg start');
      if (!timed) atHours(cutoffHours, 'Finish cutoff', cfg.courseType === 'loops');
      cutoffLines.forEach(c => { if (c.x > cumMaxX) cumMaxX = c.x; });
      charts.lineChart(svg('chart-cum'), cumSeries, {
        height: 360, xMin: 0, xMax: cumMaxX, yMin: 0, yMax: cumMaxY,
        vlines: cutoffLines, cutoffLabel: 'finish',
        cutoff: timed ? undefined : totalDist, yFmt: y => Math.round(units.distanceVal(y, cfg)) + units.distanceLabel(cfg), xFmt: x => x.toFixed(0) + 'h',
        dots: false
      });
    }
  };

  // ---------- a button that says what it is doing ----------
  // Saving used to be announced by a strip at the bottom of the screen: three
  // seconds of "Race details saved." a long way from the button that had just
  // been pressed. On a phone, with the keyboard closing and the page settling
  // under it, it was easy to press Save and never see that anything happened.
  //
  // So the button reports on itself. Save changes, Saving, Saved, and back to
  // Save changes. It is the thing the finger is already on and the thing the
  // eye is already on, and it cannot be missed by looking at the wrong part of
  // the screen.
  //
  // Failure is not reported here. What went wrong needs a sentence, and a
  // button is one or two words wide, so fail() puts the button back as it was
  // and the message goes where messages go.
  const saveBtn = {
    // How long "Saved" stays up. Long enough to be seen by somebody who
    // glanced away while it was in flight; short enough that nobody is waiting
    // on it, since the button is live again the whole time.
    DONE_MS: 2200,

    // WeakMaps rather than a property on the element: a redraw throws the
    // button away and these go with it, which is what should happen. A page
    // that rebuilds its buttons passes a selector instead and gets the state
    // put back on whatever is there now.
    _orig: new WeakMap(),
    _timer: new WeakMap(),

    _el(btn) { return typeof btn === 'string' ? document.querySelector(btn) : btn; },

    // The label it goes home to, remembered once. Pressing Save twice in quick
    // succession must not leave "Saving" as the label to go home to.
    _remember(el) {
      if (!saveBtn._orig.has(el)) saveBtn._orig.set(el, el.textContent);
      clearTimeout(saveBtn._timer.get(el));
      return saveBtn._orig.get(el);
    },

    busy(btn, label) {
      const el = saveBtn._el(btn);
      if (!el) return;
      saveBtn._remember(el);
      // Pinned to the width it had while it was still saying its own name.
      // "Save changes", "Saving" and "Saved" are three different lengths, and
      // without this the button shrinks and grows twice on every save, which
      // on a right-aligned row drags the button out from under the finger
      // that is still on it.
      if (el.offsetWidth) el.style.minWidth = el.offsetWidth + 'px';
      el.disabled = true;
      el.classList.remove('is-saved');
      el.classList.add('is-busy');
      el.textContent = label || 'Saving\u2026';
    },

    // Enabled again straight away, deliberately. Somebody who changed
    // something else while this was in flight should not have to wait out a
    // confirmation to save that too.
    done(btn, label) {
      const el = saveBtn._el(btn);
      if (!el) return;
      const orig = saveBtn._remember(el);
      // Pinned here as well as in busy(), and not only for tidiness: a page
      // that rebuilds its buttons hands this a brand new element that never
      // saw busy() and carries no width, so without this the pit board's
      // Save intake shrank to fit the word "Saved" the moment it landed.
      // On an element busy() already pinned this measures the pinned width
      // and sets it again, which changes nothing.
      if (el.offsetWidth) el.style.minWidth = el.offsetWidth + 'px';
      el.disabled = false;
      el.classList.remove('is-busy');
      el.classList.add('is-saved');
      el.textContent = label || 'Saved';
      saveBtn._timer.set(el, setTimeout(() => {
        el.classList.remove('is-saved');
        el.textContent = orig;
        el.style.minWidth = '';
      }, saveBtn.DONE_MS));
    },

    fail(btn) {
      const el = saveBtn._el(btn);
      if (!el) return;
      const orig = saveBtn._remember(el);
      el.disabled = false;
      el.classList.remove('is-busy', 'is-saved');
      el.textContent = orig;
      el.style.minWidth = '';
    }
  };

  // ---------- page navigation ----------
  // The four pages of a race are siblings: the dashboard, the pit board, the
  // charts and the printout. Being on one of them should not mean going back to
  // the race page first to reach the others, so every one of them offers the
  // whole set, minus itself.
  //
  // Declared here rather than in four headers, because the list is the same
  // list and the rule about who may see the pit board is the same rule.
  const RACE_PAGES = [
    { key: 'race',   label: 'Race',      file: '/race' },
    { key: 'pit',    label: 'Crew',      file: '/pit', needsEdit: true },
    { key: 'racer',  label: 'Racer',     file: '/racer', needsEdit: true },
    { key: 'settings', label: 'Settings', file: '/settings', needsEdit: true },
    { key: 'charts', label: 'Charts',    file: '/charts' },
    { key: 'print',  label: 'Print',     file: '/print-report' }
  ];

  const nav = {
    // Called once a page knows which race it is showing. `canEdit` may be a
    // boolean or a function returning one; a function is re-asked after
    // hub.json has loaded, because until it does auth.mode() is not 'proxy'
    // and auth.email() answers null, which would quietly hide the pit board
    // from the person who owns the race.
    setRace(slug, current, canEdit) {
      if (!slug) return;
      if (typeof canEdit === 'function') {
        const fn = canEdit;
        nav._build(slug, current, !!fn());
        // Rebuilt whether or not hub.json loads. It used to be rebuilt only on
        // success, so a phone with no signal answered the question once, too
        // early, and hid the pit and racer pages from the crew member holding
        // it. Offline is exactly when they need them.
        hub.load().catch(() => {}).then(() => nav._build(slug, current, !!fn()));
        return;
      }
      nav._build(slug, current, !!canEdit);
    },

    _build(slug, current, canEdit) {
      const links = [];
      const mk = (href, text) => {
        const a = document.createElement('a');
        a.href = href;
        a.textContent = text;
        return a;
      };
      // '/app/', not 'index.html'. The hub used to be the site root, so this
      // was right until the app moved under /app/ and the root became the
      // marketing page. Every page here carries <base href="/">, so the
      // relative form resolved to /index.html and the Hub link quietly sent
      // crew to the landing page.
      links.push(mk('/app/', '\u2190 Hub'));
      for (const pg of RACE_PAGES) {
        if (pg.key === current) continue;
        if (pg.needsEdit && !canEdit) continue;
        links.push(mk(`${pg.file}?id=${encodeURIComponent(slug)}`, pg.label));
      }
      // Nothing to do if the links are what they already were. Every race
      // page calls setRace from inside its poll, twice a poll counting the
      // hub.json follow-up, and the answer is the same every time. Rebuilding
      // anyway redrew the whole menu every five seconds, closed, so it snapped
      // shut under somebody still reading it.
      const sig = links.map(a => a.getAttribute('href') + '|' + a.textContent).join('\n');
      if (sig === navSig && navLinks) return;
      navSig = sig;
      navLinks = links;
      for (const a of navLinks) {
        a.classList.add('account-menu-item', 'nav-hoisted');
        a.setAttribute('role', 'menuitem');
      }
      if (accountWidgetRender) accountWidgetRender();
    }
  };

  // ---------- offline ----------
  // The service worker makes the app openable without signal. This is the part
  // the person sees: whether what is on screen came off the network or out of
  // storage, and how old it is. Showing a saved split as though it were live is
  // the one thing worse than showing nothing.
  const offline = {
    // Where each thing on screen came from, by file. Per file rather than one
    // flag, because a page shows several: the config, the splits, the course.
    // A single boolean meant the last read to finish decided the answer for all
    // of them, so a fresh course could clear the notice that the splits were an
    // hour old, and the page then presented saved times as live ones. That is
    // the failure this bar exists to prevent.
    _by: new Map(),

    get stale() { for (const v of offline._by.values()) if (v.stale) return true; return false; },
    // The oldest thing on screen, not the newest: the bar should not claim the
    // page is fresher than its stalest part.
    get staleAt() {
      let out = null;
      for (const v of offline._by.values()) {
        if (!v.stale || !v.at) continue;
        if (!out || v.at < out) out = v.at;
      }
      return out;
    },

    note(key, stale, at) {
      const d = at ? new Date(at) : null;
      offline._by.set(key || '', { stale, at: (d && !isNaN(d)) ? d : null });
      offline.render();
    },

    // A read answered from the service worker's cache; the worker stamps the
    // header. Anything else came off the network just now.
    noteResponse(res, key) {
      if (res && res.headers) {
        const hit = res.headers.get('X-SendOff-Cache') === 'hit';
        offline.note(key, hit, hit ? res.headers.get('date') : null);
      }
      return res;
    },

    // A read that fell all the way back to what this device saw last. Same
    // effect as a cache hit, and for the same reason: what is on screen is not
    // what is on the server, and saying so is the whole point of the bar. The
    // time is when the copy was taken, not when it was displayed.
    noteSaved(at, key) { offline.note(key, true, at); },

    // Nothing on screen is from storage any more.
    noteFresh() { offline._by.clear(); offline.render(); },

    // What the bar says, in priority order: writes that gave up matter more
    // than writes still waiting, which matter more than a stale read, because
    // the first is data the crew thinks is saved and is not.
    message() {
      const failed = queue.failed().length;
      if (failed) {
        return { tone: 'bad', text: `${failed} update${failed > 1 ? 's' : ''} could not be saved. Tap to see.` };
      }
      const waiting = queue.held().length;
      if (waiting && queue.needsSignIn()) {
        return { tone: 'warn', text: `Sign in again. ${waiting} update${waiting > 1 ? 's are' : ' is'} saved on this phone and will send when you do. Tap to sign in.` };
      }
      const when = offline.staleAt
        ? offline.staleAt.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })
        : null;
      if (waiting) {
        return { tone: 'warn', text: navigator.onLine === false
          ? `No signal. ${waiting} update${waiting > 1 ? 's' : ''} saved on this phone, will sync.`
          : `Syncing ${waiting} update${waiting > 1 ? 's' : ''}\u2026` };
      }
      if (!offline.stale && navigator.onLine !== false) return null;
      return { tone: 'warn', text: navigator.onLine === false
        ? (when ? `No signal. Showing what was saved at ${when}.` : 'No signal. Showing saved data.')
        : (when ? `Could not reach the network. Showing ${when}.` : 'Could not reach the network. Showing saved data.') };
    },

    // The bar is pinned to the bottom of the viewport, so on its own it sits on
    // top of whatever is down there. On the racer page that is the one button
    // the runner has, which is not a thing to cover with a status message.
    // --so-offline-h is how tall it currently is, or 0px when it is gone;
    // anything anchored to the bottom of the screen offsets by it.
    reserve(el) {
      const h = el ? Math.ceil(el.getBoundingClientRect().height) : 0;
      document.documentElement.style.setProperty('--so-offline-h', h + 'px');
    },

    render() {
      let el = document.getElementById('so-offline-bar');
      const msg = offline.message();
      if (!msg) { if (el) el.remove(); offline.reserve(null); return; }
      if (!el) {
        el = document.createElement('div');
        el.id = 'so-offline-bar';
        el.setAttribute('role', 'status');
        document.body.appendChild(el);
        // Injected rather than asked of every page, so a page that gains a bar
        // cannot forget to make room for it.
        if (!document.getElementById('so-offline-style')) {
          const st = document.createElement('style');
          st.id = 'so-offline-style';
          st.textContent = 'body{padding-bottom:var(--so-offline-h,0px)}';
          document.head.appendChild(st);
        }
        el.addEventListener('click', () => {
          const bad = queue.failed();
          if (!bad.length) {
            if (queue.needsSignIn()) { try { openSigninModal(); } catch (e) {} return; }
            queue.flush(); return;
          }
          const lines = bad.map(e => `\u00b7 ${e.message}\n    ${e.error || 'rejected'}`).join('\n');
          // Sending again comes first because it is the one that cannot lose
          // anything. Discarding is asked separately, and only after a no.
          if (confirm(`These could not be saved:\n\n${lines}\n\nThey are still on this phone. Try sending them again?`)) {
            queue.retryFailed().then(() => offline.render());
          } else if (confirm('Discard them instead? They will be gone for good.')) {
            queue.discardFailed();
          }
          offline.render();
        });
      }
      const bad = msg.tone === 'bad';
      el.style.cssText =
        'position:fixed;left:0;right:0;bottom:0;z-index:2000;padding:9px 14px;' +
        "font-family:'JetBrains Mono',monospace;font-size:11px;letter-spacing:0.08em;" +
        'text-align:center;border-top:1px solid;cursor:pointer;' +
        (bad ? 'background:#3A1414;color:#E5484D;border-color:#E5484D;'
             : 'background:#3A2A12;color:#FFB07A;border-color:#FFB07A;');
      el.textContent = msg.text;
      // After the text, because the height depends on how many lines it wraps to.
      offline.reserve(el);
    },

    register() {
      if (!('serviceWorker' in navigator)) return;
      // file:// and plain http have no worker, and registering from a page
      // served off something other than the site root would scope it wrongly.
      if (location.protocol !== 'https:' && location.hostname !== 'localhost') return;
      window.addEventListener('load', () => {
        navigator.serviceWorker.register('/sw.js').catch(() => {});
      });
      window.addEventListener('online', () => {
        offline.noteFresh(); queue.flush(); feedback.flush().catch(() => {});
      });
      window.addEventListener('offline', offline.render);
      // Two lines in portrait can be one in landscape.
      window.addEventListener('resize', () => offline.reserve(document.getElementById('so-offline-bar')));
    }
  };

  offline.register();

  // Whenever the queue changes, the bar changes with it.
  queue.onChange(() => offline.render());

  // The three moments worth retrying: the page opens, the phone comes back to
  // the foreground after being in a vest pocket, and a slow tick for the case
  // where the browser never fires either. `flush` is a no-op when there is
  // nothing waiting, so none of these cost anything on a normal race day.
  //
  // The first of them is done by hub.load, when the page asks for hub.json.
  // Whether there is a session to send as is only known once that has loaded,
  // so the flush that used to sit here, at script load, found nobody signed in
  // and did nothing, every time, and a press saved before the tab was closed
  // sat until the half-minute tick. Found while testing the saved-first queue,
  // 2026-11-13.
  if (typeof window !== 'undefined' && typeof document !== 'undefined') {
    document.addEventListener('visibilitychange', () => {
      if (!document.hidden) queue.flush();
    });
    setInterval(() => { if (queue.pending().length) queue.flush(); }, 30000);
  }


  // ---------- manage access ----------
  // The roster, the invites, the share links, the display units and the delete
  // button. It lived on the dashboard, but the pit board is where a race is
  // actually run and where the roster is edited, so it is mounted from here and
  // both pages get the same panel from one copy of the code.
  // Deleting a race, on its own rather than tucked inside the access panel.
  // It is not an access control: it is the one irreversible thing on the page,
  // and it now gets a section of its own that a person has to open on purpose.
  //
  // ctx: { slug, cfg(), data?(), }  — cfg and data are getters because the
  // settings page reassigns both on every load.
  function mountDeleteRace(host, ctx) {
    if (!host || !ctx || !ctx.slug) return null;
    host.innerHTML =
      '<div class="access-help">Removes the course, the roster and every logged ' +
      'leg, and takes the race off the hub. Share links stop working. ' +
      (ctx.asAdmin
        ? 'This is not your race: you can delete it as a site admin. You will be asked ' +
          'why, and the person who made it is emailed your reason. To only take it off ' +
          'the hub, use Who can find this race above.'
        : 'Only you can do this, crew cannot.') + '</div>' +
      '<div class="access-add" style="margin-top:10px">' +
        '<button class="btn danger" id="ax-delete">Delete race</button>' +
      '</div>' +
      '<div id="ax-delete-result"></div>';

    const del = host.querySelector('#ax-delete');
    const out = host.querySelector('#ax-delete-result');
    del.addEventListener('click', async () => {
      const cfg = ctx.cfg ? ctx.cfg() : null;
      const name = (cfg && cfg.name) || ctx.slug;
      const said = await confirmDeleteRace(name, ctx.data ? ctx.data() : null, { askReason: !!ctx.asAdmin });
      if (!said) return;
      del.disabled = true; del.textContent = 'Deleting…';
      out.innerHTML = '';
      try {
        const res = await api.deleteRace(ctx.slug, ctx.asAdmin ? said : undefined);
        if (res && res.ok === false) {
          // A 207: some of it went, some did not. Say which rather than
          // claiming success and leaving the repository half tidied.
          const bits = [];
          if (res.manifestErr) bits.push('the hub listing');
          if ((res.failed || []).length) bits.push((res.failed || []).map(f => f.path).join(', '));
          out.innerHTML = `<div class="access-err">Partly deleted. Still there: ${esc(bits.join('; '))}. Try again, or remove them in GitHub.</div>`;
          del.disabled = false; del.textContent = 'Delete race';
          return;
        }
        if (ctx.asAdmin && res && res.mailed === false) {
          // Deleted, but the creator has not heard. Stay on the page so the
          // admin reads it, rather than whisking them back to the hub.
          out.innerHTML = `<div class="access-err">Deleted, but the email to the person who made it did not go: ${esc(res.mailErr || 'unknown')}. Tell them another way.</div>`;
          return;
        }
        out.innerHTML = `<div style="color: var(--green); font-size: 11px; margin-top: 8px;">Deleted${
          ctx.asAdmin ? ', and the person who made it was emailed your reason' : ''}. Back to the hub…</div>`;
        setTimeout(() => { location.href = '/app/'; }, ctx.asAdmin ? 2000 : 900);
      } catch (err) {
        out.innerHTML = `<div class="access-err">${esc(err.message)}</div>`;
        del.disabled = false; del.textContent = 'Delete race';
      }
    });
    return { host };
  }

  // Who can find a race, as opposed to who can open it. Listed puts it on the
  // hub and in the public manifest; private takes it off both, takes down its
  // share page, moves the GPX out of the public repository, and closes every
  // read to the people on the race.
  //
  // The creator or a site admin, matching the endpoint. It lives next to
  // Delete because it is a decision about the race's existence in public, not
  // a setting the crew adjusts while working.
  function mountVisibility(host, ctx) {
    if (!host || !ctx || !ctx.slug) return null;

    const state = () => {
      const cfg = ctx.cfg ? ctx.cfg() : null;
      return (cfg && cfg.visibility) === 'private' ? 'private' : 'public';
    };

    // What the panel was last built for. The settings page reloads itself
    // every thirty seconds and redraws from what comes back, and without this
    // that would throw away a choice somebody was part way through making, or
    // wipe "Saved" off the button a moment after it appeared. A redraw is only
    // for a race whose stored visibility has actually moved.
    let drawnAs = null;
    // Whether unlisting is out of reach on this plan, and which plan that is.
    // False until the answer arrives, because the panel should not wait on a
    // request to appear and the generous guess costs a sentence at worst: the
    // worker refuses anything the plan does not allow whatever this says.
    let gated = false;
    let planLabel = '';

    function draw() {
      const now = state();
      if (drawnAs === now && host.querySelector('#ax-vis')) return;
      drawnAs = now;
      // The trap worth naming. A race already private on a plan that cannot
      // make one private still shows as private, and the worker will take it
      // public;
      // what it will not do is give it back. Saying so beforehand is the whole
      // point of greying the option out rather than refusing at the press.
      // A public race can be unlisted and cannot be made private, which is the
      // one thing somebody pressing this needs to know and cannot see. While a
      // race is public its hub entry, share page, preview card and course file
      // are committed to a public repository; this takes them out of the
      // current files and starts checking who is asking, and cannot take them
      // out of that repository's history.
      // What was published while this race was on the hub, said before the
      // press and again afterwards. The second half is the one that took a
      // correction: a race reading as plainly "private" the moment it flips is
      // the comfortable answer and the wrong one, and the warning used to
      // vanish at exactly the moment it became a statement of fact.
      const cfgNow = ctx.cfg ? ctx.cfg() : null;
      const everPublic = !!(cfgNow && cfgNow.everPublic);
      const KEPT =
        'its hub entry, share card and course file carry the race name, the date, ' +
        'the place and the racers\' names, and they stay in a public repository\'s ' +
        'history. Splits, notes, photos and the roster were never published and are ' +
        'not affected.';
      const publishedNote =
        now === 'public'
          ? '<div class="access-help" style="border-left-color: var(--yellow)">' +
            'This race is on the hub, so it has already been published. Taking it off ' +
            'stops it being listed and closes it to everyone but the people on it, ' +
            'which is worth doing. What it cannot do is take back what was published: ' +
            KEPT + ' A race that has to be private has to be made private when ' +
            'it is created.</div>'
        : everPublic
          ? '<div class="access-help" style="border-left-color: var(--yellow)">' +
            'This race was on the hub before, so it is unlisted rather than fully ' +
            'private. It is closed now and only the people on it can open it, and ' +
            KEPT + '</div>'
          : '';
      const gateNote = !gated ? '' :
        '<div class="access-help" style="border-left-color: var(--yellow)">' +
        `Private races are a <b>Pro</b> feature. You are on the ${esc(planLabel)} plan, ` +
        'so it can be listed on the hub but not taken off it' +
        (now === 'private'
          ? '. It is private today, and moving it to the hub on this plan cannot be undone.'
          : '.') +
        '</div>';
      host.innerHTML =
        '<div class="access-help">Listed puts the race on the hub, where anyone ' +
        'can find it and follow along without an account. Private takes it off ' +
        'the hub, takes down its share card, moves the course file out of public ' +
        'storage, and opens it only for the people on it. Crew log the race ' +
        'either way. ' +
        '<a href="/privacy#public" target="_blank" rel="noopener">What ' +
        'private means</a>.</div>' +
        publishedNote +
        gateNote +
        '<div class="access-add" style="margin-top:10px">' +
          '<select id="ax-vis" aria-label="Who can see this race">' +
            `<option value="public"${now === 'public' ? ' selected' : ''}>Listed on the hub</option>` +
            `<option value="private"${now === 'private' ? ' selected' : ''}` +
              `${gated && now !== 'private' ? ' disabled' : ''}>Private</option>` +
          '</select>' +
          '<button class="btn" id="ax-vis-save">Save</button>' +
        '</div>' +
        '<div id="ax-vis-result"></div>';

      const sel = host.querySelector('#ax-vis');
      const btn = host.querySelector('#ax-vis-save');
      const out = host.querySelector('#ax-vis-result');

      btn.addEventListener('click', async () => {
        const want = sel.value;
        out.innerHTML = '';
        if (want === state()) { saveBtn.done(btn, 'No change'); return; }
        saveBtn.busy(btn);
        try {
          const res = await api.setVisibility(ctx.slug, want);
          // The config is the fact; the manifest and the course follow it. A
          // half-done move is worth naming rather than swallowing, because the
          // race did change and an operator can act on what is left.
          const left = [];
          if (res && res.manifestErr) left.push('the hub listing');
          if (res && res.courseErr) left.push(res.courseErr);
          if (res && res.shareErr) left.push(res.shareErr);
          const cfg = ctx.cfg ? ctx.cfg() : null;
          if (cfg) cfg.visibility = want;
          // So the next reload's redraw is a no-op rather than rebuilding the
          // panel and taking the confirmation off the button with it.
          drawnAs = want;
          if (left.length) {
            out.innerHTML = `<div class="access-err">Saved, but: ${esc(left.join('; '))}.</div>`;
            saveBtn.fail(btn);
          } else {
            saveBtn.done(btn);
          }
          if (ctx.onChanged) ctx.onChanged(want);
        } catch (err) {
          out.innerHTML = `<div class="access-err">${esc(err.message)}</div>`;
          saveBtn.fail(btn);
        }
      });
    }

    draw();

    // The gate the worker applies is the race owner's, and here that is the
    // person reading this: the only other people who see this panel are site
    // admins, who are not gated at all because this is the moderation lever.
    //
    // Asked after the first draw rather than before it, so the panel is on
    // screen either way. The answer is cached for the page's life, so the
    // thirty-second reload does not ask again.
    if (!auth.isAdmin()) {
      plans.entitlements().then((ent) => {
        if (!ent || ent.privateRaces !== false) return;
        gated = true;
        planLabel = plans.label(ent.plan);
        // The one redraw this is allowed, and only while the select still
        // shows what the race is. A slow answer landing after somebody has
        // already picked something must not take the pick away from them; the
        // worker refuses what the plan does not allow either way.
        const sel = host.querySelector('#ax-vis');
        if (sel && sel.value !== state()) return;
        drawnAs = null;
        draw();
      }).catch(() => { /* the worker is still the authority */ });
    }

    return { host, redraw: draw };
  }

  const access = {
    // `section` is a <section class="access"> holding a .access-head and an
    // .access-body. Nothing renders for someone who cannot manage the race.
    //
    // ctx: { slug, cfg(), data?(), onUnitsSaved?(units), onRosterChanged?() }
    // cfg is a getter because both pages reassign theirs on every load.
    mountDelete: mountDeleteRace,
    // The type-the-name modal on its own, for the admin page's race rows.
    confirmDelete: confirmDeleteRace,
    mountVisibility: mountVisibility,
    mount(section, ctx) {
      if (!section || !ctx || !ctx.slug) return null;
      const panel = new AccessPanel(section, ctx);
      access._last = panel;
      panel.refresh();
      return panel;
    },
    // The roster the panel last fetched, for pages that need to name the people
    // on a race. It used to be read off the config; the config no longer lists
    // anybody, because it is a file in a public repository and a roster is a
    // list of addresses. Null when no panel is mounted or it has not loaded.
    roster() {
      const p = access._last;
      if (!p || !p.state) return null;
      return {
        createdBy: p.state.createdBy || null,
        people: roles.people(p.state.people ? p.state
                  : { editors: p.state.editors, viewers: p.state.viewers })
      };
    },
    // What a page needs to decide whether to bother mounting.
    canManage(cfg) {
      if (!hub.isProxyMode() || !auth.has()) return false;
      return roles.canEdit(cfg, auth.email());
    }
  };

  function esc(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function AccessPanel(section, ctx) {
    this.section = section;
    this.ctx = ctx;
    this.state = null;
    this.loaded = false;
    this.wired = false;
  }

  AccessPanel.prototype.cfg = function () { return this.ctx.cfg() || {}; };
  AccessPanel.prototype.slug = function () { return this.ctx.slug; };

  // Deleting is creator-only, stricter than managing: an editor was invited to
  // help run the race, not to unmake it.
  AccessPanel.prototype.isCreator = function () {
    if (!hub.isProxyMode() || !auth.has()) return false;
    const me = (auth.email() || '').toLowerCase();
    // From the panel's own fetch when it has one, since the config no longer
    // names the creator: it is a file in a public repository. The worker's
    // myRole answers it otherwise, and both fall back to the old field for a
    // race written before any of this.
    const s = this.state;
    if (s && s.createdBy !== undefined) return !!me && String(s.createdBy || '').toLowerCase() === me;
    const cfg = this.cfg() || {};
    if (cfg.myRole !== undefined) return cfg.myRole === 'owner';
    return !!me && ((cfg.createdBy || '').toLowerCase() === me);
  };

  // Called on every page load: shows the panel to whoever can use it, hides it
  // from everyone else, and wires the header once.
  AccessPanel.prototype.refresh = function () {
    const sec = this.section;
    if (!access.canManage(this.cfg())) { sec.style.display = 'none'; return; }
    sec.style.display = '';
    if (!this.wired) {
      const self = this;
      sec.querySelector('.access-head').addEventListener('click', () => {
        sec.classList.toggle('open');
        if (sec.classList.contains('open') && !self.loaded) self.load();
      });
      this.wired = true;
    }
  };

  AccessPanel.prototype.body = function () { return this.section.querySelector('.access-body'); };

  AccessPanel.prototype.load = async function () {
    const body = this.body();
    body.innerHTML = '<div class="access-section"><div class="access-section-title">Loading…</div></div>';
    try {
      this.state = await api.accessList(this.slug());
      // Best effort, like the share links: the roster matters more than the
      // list of AI crew, and a worker from before AI crew answers 404.
      try { this.state.aiCrew = (await api.aiCrewList(this.slug())).aiCrew; }
      catch (e) { this.state.aiCrew = e && e.status === 404 ? undefined : null; }
      this.loaded = true;
      await this.render();
    } catch (err) {
      body.innerHTML = `<div class="access-err">Could not load access: ${esc(err.message)}</div>`;
    }
  };

  // Everyone on the race, newest shape first. A race written before roles
  // arrives as editors[]/viewers[] and roles.people reads it as the roles it
  // always meant.
  // What was typed in the add box: an address has an @ with something on
  // both sides of it; anything else, @ or not, is a username.
  const isUsernameEntry = (v) => !/^[^@\s]+@[^@\s]+$/.test(String(v || '').trim());

  AccessPanel.prototype.people = function () {
    const s = this.state;
    if (!s) return [];
    const byEmail = new Map((s.people || []).map(p => [String(p.email || '').toLowerCase(), p]));
    return roles.people(s.people ? s : { editors: s.editors, viewers: s.viewers })
      .map(p => ({ ...p, displayName: (byEmail.get(p.email) || {}).displayName || '',
                   username: (byEmail.get(p.email) || {}).username || '' }));
  };

  // The people who could plausibly be running: the creator, plus anyone
  // invited to race or pace. Used by the pit board's runner picker, so a runner
  // row can be tied to the account that will log it.
  AccessPanel.prototype.racers = function () {
    const s = this.state;
    if (!s) return [];
    const out = [];
    if (s.createdBy) out.push({ email: String(s.createdBy).toLowerCase(), role: 'owner', displayName: s.createdByName || '' });
    for (const p of this.people()) {
      if (p.email === (s.createdBy || '').toLowerCase()) continue;
      if (p.role === 'racer') out.push(p);
    }
    return out;
  };

  AccessPanel.prototype.render = async function () {
    const s = this.state;
    if (!s) return;
    const self = this;
    const cfg = this.cfg();
    const me = (auth.email() || '').toLowerCase();
    const u = units.of(cfg);
    const people = this.people().filter(p => p.email !== (s.createdBy || '').toLowerCase());

    // The worker is the gate; this decides which controls are worth drawing.
    // Someone who cannot change the roster still sees it, because knowing who
    // else is on your race is not a privilege.
    const mayInvite = s.canManageAccess !== undefined
      ? !!s.canManageAccess
      : roles.canInvite({ ...cfg, teamCanInvite: s.teamCanInvite }, me);

    // A name if they have set one, and the address underneath, because the
    // address is what an invite is sent to and what has to match.
    const who = (email, name, username) => {
      const handle = username ? ` <span style="color: var(--accent);">@${esc(username)}</span>` : '';
      const you = email.toLowerCase() === me ? ' <span style="color: var(--text-muted);">(you)</span>' : '';
      return name
        ? `<span class="who"><strong>${esc(name)}</strong>${handle} <span style="color: var(--text-muted);">${esc(email)}</span>${you}</span>`
        : `<span class="who">${esc(email)}${handle}${you}</span>`;
    };

    const personRow = (email, role, fixed, name, username) => `
      <div class="row">
        ${who(email, name, username)}
        ${fixed
          ? `<span class="tag creator">Creator</span><span></span>`
          : mayInvite
            ? `<select class="role-pick" data-set-role="${esc(email)}" aria-label="Role for ${esc(email)}">
                 ${roles.all.map(r =>
                   `<option value="${r.key}"${r.key === role ? ' selected' : ''}>${esc(r.label)}</option>`).join('')}
               </select>
               <button data-revoke="${esc(email)}">Revoke</button>`
            : `<span class="tag">${esc(roles.label(role))}</span><span></span>`}
      </div>`;

    // An AI on the race is listed with the people, as what it is, so nobody
    // takes it for a person.
    const aiCrew = Array.isArray(s.aiCrew) ? s.aiCrew : [];
    const until = (t) => t ? new Date(t).toLocaleDateString([], { month: 'short', day: 'numeric' }) : '';
    const aiRow = (a) => `
      <div class="row">
        <span class="who"><strong>${esc(a.label)}</strong> <span style="color: var(--text-muted);">AI crew for ${esc(a.runnerName)}</span></span>
        <span class="tag ai">AI</span><span></span>
      </div>`;
    const rosterHtml = (s.createdBy ? [personRow(s.createdBy, 'owner', true, s.createdByName)] : [])
      .concat(people.map(p => personRow(p.email, p.role, false, p.displayName, p.username)))
      .concat(aiCrew.map(aiRow))
      .join('') || `<div class="empty">Nobody has access yet.</div>`;
    const racersOnCfg = (cfg.runners || []).filter(r => r && r.id);
    const aiLinksHtml = s.aiCrew === null
      ? '<div class="access-hint">Could not check for AI crew just now. Any already connected still work.</div>'
      : aiCrew.map(a => `
          <div class="share-row">
            <div>
              <div class="lbl">${esc(a.label)} · crew for ${esc(a.runnerName)} · until ${esc(until(a.expiresAt))}</div>
              ${a.url ? `<div class="url">${esc(a.url)}</div>` : ''}
            </div>
            ${a.url ? `<button class="copy" data-copy-share="${esc(a.url)}">Copy</button>
            <button class="revoke" data-revoke-ai="${esc(a.token)}" data-ai-label="${esc(a.label)}">Remove</button>` : ''}
          </div>`).join('');

    const dir = location.pathname.replace(/[^/]*$/, '');
    const shareUrl = tok => `${location.origin}${dir}race?id=${encodeURIComponent(this.slug())}&t=${encodeURIComponent(tok)}`;
    // The address of the race, which on a public race is the whole story: the
    // worker allows a public race before it ever looks at a token, so a
    // generated link grants nothing the plain URL does not, and offering one
    // implies a control that is not there. Revoking it would change nothing.
    const isPrivate = (this.cfg() || {}).visibility === 'private';
    // A private race that was on the hub before is unlisted, not private: what
    // was published while it was listed is in a public repository's history.
    const wasPublished = !!(this.cfg() || {}).everPublic;

    // Which of the two addresses to hand somebody.
    //
    //   /races/<slug>/      a real page for this race, built by
    //                       tools/make-og.py, whose social tags name the race
    //                       and whose preview image is the race's own card. It
    //                       forwards into the app, so it is the same thing to
    //                       click. This is what should be pasted anywhere a
    //                       link gets a preview: a chat, a text, a post.
    //   race.html?id=       the app. One static file serving every race, so it
    //                       can only carry one set of preview tags and they are
    //                       the generic ones.
    //
    // The share page only exists for public races that have been through
    // make-og.py, which reads the public manifest. So an unlisted race never
    // has one, by construction, and a race made minutes ago may not have one
    // yet. Hence the ask: default to the address that always works, and upgrade
    // once the better one is known to be there.
    const appUrl = `${location.origin}${dir}race?id=${encodeURIComponent(this.slug())}`;
    const cardUrl = `${location.origin}${dir}${raceHref(this.slug(), true)}`;
    let pageUrl = appUrl;
    if (!isPrivate) {
      try {
        const probe = await fetch(cardUrl, { method: 'HEAD', cache: 'no-store' });
        if (probe.ok) pageUrl = cardUrl;
      } catch (e) { /* no signal, or no page: the app address is always right */ }
    }
    // null means the worker could not read them, which is not the same as
    // there being none, and saying "none" would invite somebody to generate a
    // second link for a race that already has one.
    const shareLinksUnknown = s.shareLinks === null;
    const shareLinksHtml = shareLinksUnknown
      ? '<div class="access-hint">Could not check existing view links just now. Any that exist still work.</div>'
      : (s.shareLinks || []).length
      ? (s.shareLinks || []).map(sh => {
          const exp = sh.expiresAt ? new Date(sh.expiresAt).toLocaleDateString([], { year: 'numeric', month: 'short', day: 'numeric' }) : 'no expiry';
          const url = shareUrl(sh.token);
          return `
            <div class="share-row">
              <div>
                <div class="lbl">View link · expires ${exp}</div>
                <div class="url">${esc(url)}</div>
              </div>
              <button class="copy" data-copy-share="${esc(url)}">Copy</button>
              <button class="revoke" data-revoke-share="${esc(sh.token)}">Revoke</button>
            </div>`;
        }).join('')
      : `<div class="empty">No share links yet.</div>`;

    const inviteUrl = token => `${location.origin}${dir}signup?invite=${encodeURIComponent(token)}`;
    const pendingHtml = (s.pendingInvites || []).length
      ? (s.pendingInvites || []).map(inv => {
          const exp = inv.expiresAt ? new Date(inv.expiresAt).toLocaleDateString([], { year: 'numeric', month: 'short', day: 'numeric' }) : 'no expiry';
          const url = inviteUrl(inv.token);
          return `
            <div class="share-row">
              <div>
                <div class="lbl">Invite for ${esc(inv.email)} (${esc(inv.role)}) · expires ${exp}</div>
                <div class="url">${esc(url)}</div>
              </div>
              <button class="copy" data-copy-share="${esc(url)}">Copy</button>
              <button class="revoke" data-revoke-invite="${esc(inv.token)}">Cancel</button>
            </div>`;
        }).join('')
      : '';

    this.body().innerHTML = `
      <div class="access-section">
        <div class="access-section-title">Who has access</div>
        <div class="access-list">${rosterHtml}</div>
        <div class="access-help">
          ${roles.all.map(r => `<strong>${esc(r.label)}</strong>: ${esc(r.blurb)}.`).join('<br>')}
          <br>Changing someone's role takes effect the next time they load the race.
        </div>
      </div>

      ${!mayInvite ? '' : `
      <div class="access-section">
        <div class="access-section-title">Invite someone</div>
        <div class="access-add">
          <input type="text" id="ax-email" placeholder="email or @username" autocomplete="off" spellcheck="false" autocapitalize="off" aria-label="Email or @username" />
          <select id="ax-role">
            ${roles.all.map(r => `<option value="${r.key}">${esc(r.label)}</option>`).join('')}
          </select>
          <button class="btn primary" id="ax-invite">Generate invite link</button>
          <button class="btn" id="ax-add-existing">Add (already has account)</button>
          <div class="ax-suggest" id="ax-suggest" hidden></div>
        </div>
        <div class="access-help">
          <strong>Invite link</strong>: generates a one-time link you send to them; they pick a password and get access in one step.<br>
          <strong>Add (already has account)</strong>: adds them by email, or by @username if they have one and let people find them. No notification is sent. Once added, the people who run this race can see their email address, as they can for everyone on it.
        </div>
        <div id="ax-invite-result"></div>
      </div>

      <div class="access-section">
        <div class="access-section-title">Share this race</div>
        <div class="share-row">
          <div>
            <div class="lbl">Page link</div>
            <div class="url">${esc(pageUrl)}</div>
          </div>
          <button class="copy" data-copy-share="${esc(pageUrl)}">Copy</button>
        </div>
        <div class="access-hint">${isPrivate
          ? (wasPublished
            ? 'This race is unlisted rather than fully private: it was on the hub before, and its hub entry, share card and course file stay in a public repository\'s history. It is closed now, and this address opens it only for the people on it. A view link below lets somebody watch without an account.'
            : 'This race is private. It is kept off the hub and out of search, and this address opens it only for the people on it: SendOff checks who is asking every time, and answers anybody else as it would a race that does not exist. A view link below lets somebody watch without an account.')
          : (pageUrl === cardUrl
            ? 'This race is public. Send this to anyone. It opens the race and, pasted anywhere that shows a preview, carries this race\'s own card. There is nothing else to generate: a token would not make it any more or less open than the address itself.'
            : 'This race is public. Send this to anyone. There is nothing else to generate: a token would not make it any more or less open than the address itself.')}</div>
        ${isPrivate ? `
          <div class="access-list">${shareLinksHtml}</div>
          <div class="access-add">
            <button class="btn primary" id="ax-share">Generate view link</button>
            <span style="color: var(--text-muted); font-size: 11px;">Expires in 30 days. Anyone with it can watch without signing in.</span>
          </div>
          <div id="ax-share-result"></div>
        ` : ((shareLinksUnknown || (s.shareLinks || []).length) ? `
          <div class="access-list">${shareLinksHtml}</div>
          <div class="access-hint">These were made while the race was private. They do nothing while it is public, and start working again if you make it private.</div>
        ` : '')}
      </div>

      ${s.aiCrew === undefined ? '' : `
      <div class="access-section" id="ax-ai">
        <div class="access-section-title">AI as crew</div>
        <div class="access-help">
          For a racer with no crew, or a crew that wants another pair of hands.
          Connect an assistant such as Claude and the racer tells it what they eat
          and drink as they go: it logs its best guess onto their leg, shown with
          a ~ until somebody types the real number, and answers where they are,
          what the next aid station is and how they are doing against their plan.
          It can add food, drink, one-tap items and notes for the racer you
          pick, or for every racer if you choose that. It cannot check anybody
          in or out, or change the course, the roster or who can see the race.
        </div>
        <div class="access-list">${aiLinksHtml}</div>
        <div class="access-add">
          ${racersOnCfg.length > 1 ? `<select id="ax-ai-runner" aria-label="Crew for which racer">
            ${racersOnCfg.map(r => `<option value="${esc(r.id)}">Crew for ${esc(r.name || r.id)}</option>`).join('')}
            <option value="*">Crew for every racer</option>
          </select>` : ''}
          <input type="text" id="ax-ai-label" maxlength="40" placeholder="Its name, like Claude" aria-label="Name for this AI crew" />
          <button class="btn primary" id="ax-ai-make"${racersOnCfg.length ? '' : ' disabled'}>Make a connection link</button>
        </div>
        <div class="access-hint ax-ai-privacy"><strong>What it shares.</strong> Connecting an AI sends
          this race's course and cutoffs, and that racer's splits, food, drink, notes
          and goals, to whoever runs the assistant (Anthropic for Claude, OpenAI for
          ChatGPT, and so on), under their terms rather than SendOff's. Remove it
          here and it stops at once. <a href="/privacy#ai-crew">More on this</a></div>
        <div id="ax-ai-result"></div>
        ${(() => {
          // The page is one racer's own (its prompt is the racer talking), so
          // it follows a link for one racer, not one crewing every racer.
          const one = aiCrew.filter(a => a.runnerId !== '*');
          return one.length ? aiPageHtml(cfg.name || 'the race', one[one.length - 1].runnerName || 'the racer', false) : '';
        })()}
      </div>`}

      ${pendingHtml ? `
        <div class="access-section">
          <div class="access-section-title">Pending invites</div>
          <div class="access-list">${pendingHtml}</div>
        </div>
      ` : ''}
      `}

      ${!this.isCreator() ? '' : `
        <div class="access-section">
          <div class="access-section-title">Who can invite</div>
          <label class="switch-row">
            <input type="checkbox" id="ax-team-invite" ${s.teamCanInvite ? 'checked' : ''} />
            <span>Let the team invite people too</span>
          </label>
          <div class="access-help">
            Off, and you are the only one who can add people, change a role, or
            hand out a share link. On, and anyone who can log the race can do it
            as well, which is worth it when a crew chief is assembling the team
            for you. Either way, only you can delete the race.
          </div>
          <div id="ax-team-invite-result"></div>
        </div>

      `}
    `;

    this.wireHandlers();
    if (this.ctx.onRosterChanged) this.ctx.onRosterChanged(this);
    void self;
  };

  // Deleting a race destroys logged legs, so the dialog says how many rather
  // than asking someone to guess what they are about to lose. Typing the name
  // is the gate: a race with splits on it should be hard to delete by reflex.
  AccessPanel.prototype.confirmDelete = function () {
    const cfg = this.cfg();
    return confirmDeleteRace(cfg.name || this.slug(), this.ctx.data ? this.ctx.data() : null);
  };

  // Standalone, because deleting a race is no longer part of the access panel:
  // it has its own section on the settings page. Same modal either way, so
  // there is one place deciding what a person has to type to mean it.
  // opts.askReason: a site admin deleting somebody else's race says why, and
  // the person who made it is emailed that. Resolves to the reason then, to
  // true otherwise, and to false on Cancel.
  function confirmDeleteRace(name, data, opts) {
    const askReason = !!(opts && opts.askReason);
    const legCount = ((data && data.runners) || [])
      .reduce((n, r) => n + ((r.legs || []).length), 0);
    return new Promise(resolve => {
      const ov = document.createElement('div');
      ov.className = 'modal-overlay';
      ov.innerHTML = `
        <div class="modal-box" role="dialog" aria-modal="true" aria-labelledby="del-title">
          <div class="modal-title" id="del-title" style="color: var(--red);">Delete this race?</div>
          <p style="font-size: 12px; line-height: 1.6; color: var(--text-dim); margin: 0 0 12px;">
            <strong>${esc(name)}</strong> and everything logged on it:
            ${data ? `${legCount} leg${legCount === 1 ? '' : 's'}, ` : 'every leg, '}the roster and the course.
            Share links stop working. This cannot be undone from the app.
          </p>
          ${askReason ? `<label class="modal-field">
            <span>Why are you deleting it? The person who made it is emailed this</span>
            <textarea id="del-reason" rows="3" maxlength="1000"></textarea>
          </label>` : ''}
          <label class="modal-field">
            <span>Type the race name to confirm</span>
            <input type="text" id="del-confirm" autocomplete="off" spellcheck="false" />
          </label>
          <div class="modal-actions">
            <button class="btn" id="del-cancel">Cancel</button>
            <button class="btn danger" id="del-go" disabled>Delete race</button>
          </div>
        </div>`;
      document.body.appendChild(ov);
      const input = ov.querySelector('#del-confirm');
      const why = ov.querySelector('#del-reason');
      const go = ov.querySelector('#del-go');
      const done = (v) => { document.removeEventListener('keydown', onKey, true); ov.remove(); resolve(v); };
      const reason = () => (why ? why.value.trim() : '');
      function matches() {
        return input.value.trim().toLowerCase() === String(name).trim().toLowerCase() &&
          (!askReason || reason().length >= 3);
      }
      const yes = () => done(askReason ? reason() : true);
      function onKey(e) {
        if (e.key === 'Escape') { e.preventDefault(); done(false); }
        // Enter in the reason box is a new line, not a delete.
        else if (e.key === 'Enter' && e.target === input && matches()) { e.preventDefault(); yes(); }
      }
      input.addEventListener('input', () => { go.disabled = !matches(); });
      if (why) why.addEventListener('input', () => { go.disabled = !matches(); });
      ov.querySelector('#del-cancel').addEventListener('click', () => done(false));
      go.addEventListener('click', () => { if (matches()) yes(); });
      ov.addEventListener('click', e => { if (e.target === ov) done(false); });
      document.addEventListener('keydown', onKey, true);
      (why || input).focus({ preventScroll: true });
    });
  }

  AccessPanel.prototype.wireHandlers = function () {
    const self = this;
    const slug = this.slug();
    const body = this.body();

    const teamToggle = body.querySelector('#ax-team-invite');
    if (teamToggle) {
      teamToggle.addEventListener('change', async () => {
        const out = body.querySelector('#ax-team-invite-result');
        const want = teamToggle.checked;
        teamToggle.disabled = true;
        try {
          await api.teamInvite(slug, want);
          if (out) out.innerHTML = `<div class="access-invite-result">${want
            ? 'The team can now invite people and hand out share links.'
            : 'Only you can invite people now.'}</div>`;
          await self.load();
        } catch (err) {
          teamToggle.checked = !want;
          teamToggle.disabled = false;
          if (out) out.innerHTML = `<div class="access-invite-result">Could not change that: ${esc(err.message)}</div>`;
        }
      });
    }

    body.querySelectorAll('[data-revoke]').forEach(b => {
      b.addEventListener('click', async () => {
        const email = b.dataset.revoke;
        if (!confirm(`Remove ${email} from this race?`)) return;
        b.disabled = true; b.textContent = '…';
        try { await api.accessRemove(slug, email); await self.load(); }
        catch (err) { alert('Could not revoke: ' + err.message); b.disabled = false; b.textContent = 'Revoke'; }
      });
    });
    // Changing a role is the same call as adding one, so a promotion never
    // leaves someone briefly with no access at all.
    body.querySelectorAll('[data-set-role]').forEach(sel => {
      const was = sel.value;
      sel.addEventListener('change', async () => {
        const email = sel.dataset.setRole;
        sel.disabled = true;
        try { await api.accessAdd(slug, email, sel.value); await self.load(); }
        catch (err) {
          alert('Could not change role: ' + err.message);
          sel.value = was; sel.disabled = false;
        }
      });
    });
    body.querySelectorAll('[data-copy-share]').forEach(b => {
      b.addEventListener('click', () => copyToClipboard(b.dataset.copyShare, b));
    });
    body.querySelectorAll('[data-revoke-share]').forEach(b => {
      b.addEventListener('click', async () => {
        if (!confirm('Revoke this share link?')) return;
        b.disabled = true; b.textContent = '…';
        try { await api.shareRevoke(b.dataset.revokeShare); await self.load(); }
        catch (err) { alert('Could not revoke: ' + err.message); b.disabled = false; b.textContent = 'Revoke'; }
      });
    });
    body.querySelectorAll('[data-revoke-ai]').forEach(b => {
      b.addEventListener('click', async () => {
        if (!confirm(`Remove ${b.dataset.aiLabel || 'this AI crew'}? Its link stops working at once.`)) return;
        b.disabled = true; b.textContent = '…';
        try { await api.aiCrewRevoke(b.dataset.revokeAi); await self.load(); }
        catch (err) { alert('Could not remove: ' + err.message); b.disabled = false; b.textContent = 'Remove'; }
      });
    });
    const aiMake = body.querySelector('#ax-ai-make');
    if (aiMake) aiMake.addEventListener('click', async () => {
      const cfgNow = self.cfg();
      const pick = body.querySelector('#ax-ai-runner');
      // "*" is one assistant crewing every racer (2026-11-21): every tool
      // then asks which racer, by name.
      const all = !!pick && pick.value === '*';
      const runner = all ? { id: '*', name: 'every racer' }
        : (cfgNow.runners || []).find(r => r.id === (pick ? pick.value : ((cfgNow.runners || [])[0] || {}).id));
      if (!runner) return;
      const label = (body.querySelector('#ax-ai-label').value || '').trim() || 'AI crew';
      const name = runner.name || runner.id;
      // Said again at the moment it happens, not only on a page nobody reads
      // mid-race.
      if (!confirm(`Connecting ${label} sends this race's course and ${all ? 'every racer\'s' : name + '\'s'} splits, food, drink, notes and goals to whoever runs it, under their terms. Make the link?`)) return;
      aiMake.disabled = true; aiMake.textContent = 'Making…';
      try {
        const r = await api.aiCrewCreate(slug, runner.id, label);
        await self.load();
        const out = self.body().querySelector('#ax-ai-result');
        if (out) {
          out.innerHTML = `
            <div class="access-invite-result">
              <div class="ax-ai-what">The connection link for <strong>${esc(label)}</strong>, crew for ${esc(name)}:</div>
              <span class="url">${esc(r.url)}</span>
              <button class="btn copy" data-copy-share="${esc(r.url)}">Copy link</button>
              <ol class="ax-ai-steps">
                <li>In Claude, open Settings, then Connectors, and choose Add custom connector.</li>
                <li>Name it SendOff, paste this link as its address, and add it.</li>
                <li>In a chat, turn the SendOff connector on and tell it what ${all ? 'a racer ate, by name ("Jasmine had a gel")' : esc(name) + ' ate'}.</li>
              </ol>
              <div class="access-hint">Any assistant that takes an MCP server address works the same way.
                Keep the link to yourself: whoever has it can log food and notes for ${esc(name)}.</div>
            </div>`;
          out.querySelector('[data-copy-share]').addEventListener('click', (e) => copyToClipboard(r.url, e.currentTarget));
          // The race page comes next, so its steps open now.
          const page = self.body().querySelector('.ax-ai-page');
          if (page) page.open = true;
        }
      } catch (err) {
        aiMake.disabled = false; aiMake.textContent = 'Make a connection link';
        const out = body.querySelector('#ax-ai-result');
        if (out) out.innerHTML = `<div class="access-err">${esc(err.message)}</div>`;
      }
    });
    body.querySelectorAll('[data-revoke-invite]').forEach(b => {
      b.addEventListener('click', async () => {
        if (!confirm('Cancel this pending invite? The link will stop working.')) return;
        b.disabled = true; b.textContent = '…';
        try { await api.shareRevoke(b.dataset.revokeInvite); await self.load(); }
        catch (err) { alert('Could not cancel: ' + err.message); b.disabled = false; b.textContent = 'Cancel'; }
      });
    });

    const inviteBtn = body.querySelector('#ax-invite');
    if (inviteBtn) inviteBtn.addEventListener('click', async () => {
      const email = body.querySelector('#ax-email').value.trim();
      const role = body.querySelector('#ax-role').value;
      const out = body.querySelector('#ax-invite-result');
      if (!email) { out.innerHTML = `<div class="access-err">Email required.</div>`; return; }
      if (isUsernameEntry(email)) {
        out.innerHTML = `<div class="access-err">An invite link goes to an email address. To add somebody by username, use Add.</div>`;
        return;
      }
      inviteBtn.disabled = true; inviteBtn.textContent = 'Generating…';
      try {
        const r = await api.invite(slug, email, role);
        // Re-render the panel first (it shows the new pending invite), then
        // render the result box into the fresh node so it isn't wiped.
        await self.load();
        const out2 = self.body().querySelector('#ax-invite-result');
        if (out2) {
          out2.innerHTML = `
            <div class="access-invite-result">
              <div>Send this link to <strong>${esc(email)}</strong>. They'll set a password and land on the race as ${esc(roles.label(role))}.</div>
              <span class="url">${esc(r.url)}</span>
              <button class="btn copy" data-copy-share="${esc(r.url)}">Copy link</button>
            </div>`;
          out2.querySelector('[data-copy-share]').addEventListener('click', (e) => copyToClipboard(r.url, e.currentTarget));
        }
      } catch (err) {
        out.innerHTML = `<div class="access-err">${esc(err.message)}</div>`;
        inviteBtn.disabled = false; inviteBtn.textContent = 'Generate invite link';
      }
    });

    // Typing @ and a few letters offers matching usernames to pick from.
    const axInput = body.querySelector('#ax-email'), axSuggest = body.querySelector('#ax-suggest');
    let axTimer = null;
    if (axInput && axSuggest) {
      axInput.addEventListener('input', () => {
        clearTimeout(axTimer);
        const v = axInput.value.trim();
        if (!/^@[A-Za-z0-9_.]{2,}$/.test(v)) { axSuggest.hidden = true; return; }
        axTimer = setTimeout(async () => {
          let found = [];
          try { found = (await api.searchUsers(v)).results || []; } catch (e) { found = []; }
          if (axInput.value.trim() !== v) return;
          axSuggest.innerHTML = found.map(r => `<button type="button" data-pick-user="${esc(r.username)}">@${esc(r.username)}${
            r.displayName ? ` <span>${esc(r.displayName)}</span>` : ''}</button>`).join('');
          axSuggest.hidden = !found.length;
        }, 250);
      });
      axSuggest.addEventListener('click', (e) => {
        const b = e.target.closest('[data-pick-user]');
        if (!b) return;
        axInput.value = '@' + b.dataset.pickUser;
        axSuggest.hidden = true;
        axInput.focus();
      });
    }

    const addExistingBtn = body.querySelector('#ax-add-existing');
    if (addExistingBtn) addExistingBtn.addEventListener('click', async () => {
      const email = body.querySelector('#ax-email').value.trim();
      const role = body.querySelector('#ax-role').value;
      const out = body.querySelector('#ax-invite-result');
      if (!email) { out.innerHTML = `<div class="access-err">An email address or @username is required.</div>`; return; }
      // An address has an @ in the middle; anything else is a username.
      const username = isUsernameEntry(email) ? email.replace(/^@/, '') : null;
      addExistingBtn.disabled = true; addExistingBtn.textContent = 'Adding…';
      try {
        if (username) await api.accessAddByUsername(slug, username, role);
        else await api.accessAdd(slug, email, role);
        await self.load();
        const out2 = self.body().querySelector('#ax-invite-result');
        const whom = username ? '@' + username : email;
        if (out2) out2.innerHTML = `<div class="access-invite-result">Added ${esc(whom)} as ${esc(roles.label(role))}. They'll see this race in their hub on next visit.</div>`;
      } catch (err) {
        out.innerHTML = `<div class="access-err">${esc(err.message)}</div>`;
        addExistingBtn.disabled = false; addExistingBtn.textContent = 'Add (already has account)';
      }
    });

    const shareBtn = body.querySelector('#ax-share');
    if (shareBtn) shareBtn.addEventListener('click', async () => {
      const out = body.querySelector('#ax-share-result');
      shareBtn.disabled = true; shareBtn.textContent = 'Generating…';
      try {
        const r = await api.shareLink(slug, 'view');
        await self.load();
        const out2 = self.body().querySelector('#ax-share-result');
        if (out2) {
          out2.innerHTML = `
            <div class="access-share-result">
              <div>Anyone with this link can view the live dashboard for the next 30 days. Revoke any time below.</div>
              <span class="url">${esc(r.url)}</span>
              <button class="btn copy" data-copy-share="${esc(r.url)}">Copy link</button>
            </div>`;
          out2.querySelector('[data-copy-share]').addEventListener('click', (e) => copyToClipboard(r.url, e.currentTarget));
        }
      } catch (err) {
        out.innerHTML = `<div class="access-err">${esc(err.message)}</div>`;
        shareBtn.disabled = false; shareBtn.textContent = 'Generate view share link';
      }
    });
  };

  // A race page in the racer's own assistant (asked for after Rio del Lago,
  // 2026-11-09): logging food by messaging Claude meant switching to SendOff
  // to see the race, so Claude built a claude.ai artifact with the live race,
  // one-tap items and a crew chat on one phone screen. This is the prompt that
  // gets every racer the same page, whichever assistant and watch they use:
  // written for Claude, where it is known to work, with a fall back to the
  // same board in the chat for an assistant that cannot make a live page.
  // The page has no backend: it calls the SendOff connector the racer
  // already added, as them.
  function aiPagePrompt(raceName, runnerName) {
    return [
      `Build me a live race page: one phone screen where I can see my race and tell you what I ate or how I feel, without going back and forth between you and SendOff. It's for ${runnerName} at ${raceName}. I check in and out of aid stations on SendOff's racer screen, which works with no signal, so this page doesn't need to.`,
      '',
      "Use the SendOff connector I've added (the MCP server named SendOff; if I named it something else, use that name). One HTML page with no backend, made for a phone (390px wide), dark, with big tap targets. It calls SendOff as me, through my connection, and asks you for the crew chat.",
      '',
      'In Claude, make it a claude.ai artifact that declares these capabilities:',
      '- mcp: { servers: [{ server: "SendOff", tools: ["race_status", "log_item", "log_intake", "add_note", "mark_notes_read"] }] }',
      '- sample: {} so the page can ask you.',
      "In another assistant, use whatever it has for a live page that can call my connectors and ask you. If it has nothing like that, say so, and instead show me the same board here in the chat each time I message: call race_status first and answer with the next aid station, per hour against plan, and the one-tap items.",
      '',
      "If I have a watch connected (Coros, Garmin or another), add a readiness strip under the header from its sleep, HRV and recovery data, using that connector's own tools, and declare them too. Leave it out otherwise.",
      '',
      'Sections, top to bottom:',
      '1. Header: the race name; a state chip, green when state is "on course" or "at aid station"; the race clock and elapsed time.',
      '2. Next aid station: nextStation.to, legDistance, "at mi X", and the cutoff with cutoffIn (red when under 60 minutes), with its dropBag, crewCanMeet and pacerPickup flags. When atStation is present, show "At <station>" instead.',
      '3. Per hour vs plan: intake.perHourSoFar against intake.planPerHourRightNow for calories, fluid and sodium, as bars that turn amber under 85% of plan and red under 70%. Race totals from intake.raceTotal underneath. Hide the per-hour figures when the race isn\'t live.',
      '4. One tap: a button for every item in oneTapItems, in SendOff\'s order. Each calls log_item with {item, count: 1}, then shows "Logged 1 <item>" with an Undo that calls log_item with count: -1.',
      "5. Crew chat: ask you with page tools that wrap race_status, log_intake, log_item, add_note and mark_notes_read (in Claude, through sample()). Its instructions follow SendOff's crew instructions: call race_status first; log anything in notesToHandleFirst before answering, passing those lines in forNotes; use log_item for anything on the one-tap list; never log the same thing twice; reply in three short lines or fewer. Keep the last 7 turns as context.",
      '',
      'Live data: refresh race_status every minute and right after every log. In Claude: mcp.watchTool("SendOff", "race_status", null, handler, { cache: { staleTime: 30000 }, refetchInterval: 60000 }), and mcp.invalidate("SendOff", "race_status") after every log.',
      '',
      'When a call fails, say what to do in words. In Claude, by McpError code:',
      "- needs_reauth: tell me to reconnect SendOff in claude.ai Settings, Connectors.",
      '- server_not_connected: tell me to add SendOff there.',
      "- not_in_manifest or approval_required: tell me to allow it from the page's permissions."
    ].join('\n');
  }
  function aiPageHtml(raceName, runnerName, open) {
    const prompt = aiPagePrompt(raceName, runnerName);
    return `
      <details class="ax-ai-page"${open ? ' open' : ''}>
        <summary>Build a race page with your AI</summary>
        <div class="access-help">One phone screen with the live race, one-tap items and a crew chat,
          so the racer can tell their AI crew what they ate and see where they stand without going
          back and forth between apps. Check-ins stay on SendOff's racer screen, which keeps working
          with no signal. Made in the
          racer's own assistant, as a live page where it can make one (a claude.ai artifact in
          Claude), or as the same board in the chat where it cannot.</div>
        <ol class="ax-ai-steps">
          <li>Connect SendOff in the assistant first, with its connection link (in Claude: Settings, Connectors, Add custom connector).</li>
          <li>Start a new chat with the SendOff connector on, and send it this prompt.</li>
          <li>Open the page it makes on the racer's phone, allow SendOff when it asks, and keep it handy for race day.</li>
        </ol>
        <textarea class="ax-ai-prompt" readonly rows="8" aria-label="Prompt for the assistant">${esc(prompt)}</textarea>
        <button class="btn copy" type="button" data-copy-share="${esc(prompt)}">Copy prompt</button>
        <div class="access-hint">The page lives in the racer's own account with their assistant. It reads and logs
          through the same connection as the chat, so it can do exactly what the chat can, and no more.
          A watch is only used if the racer has connected one to their assistant themselves.</div>
      </details>`;
  }

  function copyToClipboard(text, btn) {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(() => flashBtn(btn, 'Copied ✓'), () => fallbackCopy(text, btn));
    } else {
      fallbackCopy(text, btn);
    }
  }

  function fallbackCopy(text, btn) {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    try { document.execCommand('copy'); flashBtn(btn, 'Copied ✓'); }
    catch (e) { flashBtn(btn, 'Copy failed'); }
    ta.remove();
  }

  function flashBtn(btn, label) {
    if (!btn) return;
    const was = btn.textContent;
    btn.textContent = label;
    setTimeout(() => { btn.textContent = was; }, 1600);
  }

  // ---------- expose ----------
  window.Race = { fmt, units, slug, qs, raceHref, poll, raceState, everyRunnerDone, POLL_MS, live, hub, config, auth, share, api, gh, queue, roles, plans, archive, activities, nav, course, stationAt, fuel, compute, gpx, charts, access, mountAccountWidget, openProfileModal, mountBetaBadge, modal: createModal, offline, lastSeen, feedback, openFeedbackModal, openReportModal, openSigninModal, tutorial, media, saveBtn, aidImport, racerNames, tz, feel, skip, checkIns, stations, laps, legFix, install, goal, safeColor, safeConfig, backyard, splits, app, theme };
})();
