# SendOff: Roadmap

What is not built yet, and the order worth building it in.

`FEATURES.md` is the other half of this: it describes what the app does
today. Nothing here ships until it moves there.

Status of every item below was checked against the codebase on 2026-09-07 and
the storage and ordering sections again on 2026-09-08, not from memory. Where
something is partly there, this says which part. "Races that were made and
never run" was added 2026-09-22 and its claims checked the same day. Its
decision about what may happen automatically, "An admin view of every race"
and "Load a course after the race is created" were added 2026-09-23, with the
schema behind the first one's query, and the helpers the last one would use,
read rather than remembered.

Sources:

- The pricing draft (Pricing & Features, Draft v1) and its feature matrix
- Ideas raised while building, recorded here rather than lost in a thread

---

## Next: the order to build in

Written 2026-09-08, with the Sangre de Cristo 100 on the 26th and a code freeze
on the 19th. The calendar decides more of this than the backlog does.

**Nothing new ships before the freeze.** Two days of dry-run testing produced
six real bugs in the offline path, three of them introduced that same week, and
every one was found on a phone rather than by reading code. That is not a
backlog problem, it is a "this has never been run in anger" problem, and more
surface area is the wrong answer to it. The eleven days go to `DRY-RUN.md`.
Step 1 there, a crew member signing in on her own phone, is still unrun and is
the only step with no race-day workaround.

After the race, in this order:

1. ~~**Finish the storage move.**~~ **Done 2026-09-30.** Race data goes to
   D1 and nowhere else, with no setting left that can say otherwise, and
   `races/**` is purged from the history. See "Doing it without a big bang".
2. ~~**The race archive, as a racer profile page**~~ **Built 2026-09-30**,
   private to the account; the public profile is the part left. (Stats and
   post-race results, section 2.) The cheapest real feature here, because the logic
   already ships: `Race.archive` in `lib/race-core.js` has the distance
   buckets, `resultFor`, `records` and `sort`, and no page uses any of it. It
   needs a page and a hub link. It also lands at the first moment there is a
   finished race to show. Build it together with the hub filters ("Finding a
   race among many" below): both want the same chips over the same list.
**Reordered 2026-10-02**: time-based races and cheers and messages moved to
the front, with usernames beside them as the start of following a racer.

3. **Time-based races.** *Built: timed loop races, and loop courses of more
   than one loop, each with its own stations and course file (2026-10-14);
   backyard rules (2026-11-13).* 24-hour obstacle races, backyard ultras and fixed-time
   loops, where the clock is fixed and the distance is the result. The pit
   board already fits; what changes is everything that counts the race. See
   "Time-based races" in section 1.
4. **Cheers and messages for the next aid station.** A one-tap cheer and a
   line of text from anyone following, delivered to the crew at the next aid
   station to be read out, never to the racer's own screen. The live
   connection that carries photos is the delivery path this used to wait on.
   See section 3.
5. ~~**Usernames.**~~ **Built 2026-10-02.** A handle on the profile that is
   not used to sign in but names a person: to find them, to add them to a
   race, and, later, to follow them. See "Usernames" in section 3.
6. ~~**Public racer profiles.**~~ **Built 2026-10-02.** The profile page,
   made public by choice, at sendoff.run/@username. See "Public racer
   profile" in section 2.
6a. ~~**Race time zone and cutoffs as clock times.**~~ Asked for 2026-10-03.
   **Built 2026-10-03, shipped once the Hennepin 100 had finished.** The
   projected finish is a clock time on the race page too (2026-10-07).
   Decided:
   - **Each race gets a time zone**, chosen in setup and settings, and every
     time anybody types in (the start, cutoffs, a corrected split) is read
     in that zone, and every time shown is shown in it, with the zone named.
     Family watching from another zone see the race's clock, not theirs.
   - **Cutoffs are entered and shown as clock times**, the way races publish
     them ("Sun 1:00 PM"), with a day picked from the race's own dates.
   - **They stay at those clock times** if the start is moved afterwards. A
     delayed start does not quietly hand anybody extra minutes.
   - The cutoff arithmetic (margin, projection, tight and off pace) is
     unchanged; existing races keep their cutoffs and show them as times.
   - The aid station template's cutoff column takes times; hours still work.
   - A race from before zones has none and shows times in each viewer's own
     zone, as it always did, until somebody picks one in settings.
   - Not yet in the zone: the dates on a profile's results list, which come
     from the saved result and carry no zone of their own.
7. **Goal-time planner.** Target finish in, per-aid target times out, live
   delta against them. Self-contained, needs no billing, and it is what makes a
   second race better than the first. *The first half built 2026-10-15: a goal
   per racer, and on pace, tight or off pace against it. Left: the per-aid
   target times.*
8. **Printable crew sheet.** One sheet per crew member, two or three racers to
   a sheet: checkpoints, which of them crew can reach, cutoffs as clock times,
   racer details, and room to write. Printed the night before. Every number on it already exists, so it
   is mostly a second print template. It comes after the planner because
   target times are the one column that is not already computable, and it is
   the layer under the offline layer: paper has no battery and can be handed
   to a pacer who just showed up.
9. **Data export.** CSV, JSON, GPX. Small, read-only, no race-day risk, and it
   is what lets somebody trust a season of their racing to this: they can
   always get it back out.

Two held back on purpose:

- **Race-to-race transfer** looks like an easy win and is not. Half of it is
  already built through another door, as its own section below explains. The
  decision comes before the code.
- **Billing** is item zero for everything in the paid column and still the
  wrong thing to start next. The free caps, one runner and two crew, are
  enforceable in the worker today. Until something worth paying for is not
  grandfathered, a checkout flow gates nothing.

---

## Every race, forever

Decided 2026-09-09, and it replaces the pricing draft's cap of three historical
races on the free tier.

> Every public race stays readable, forever, by anyone. No account, no app, no
> plan. The hub lists them all, each one opens, and the splits, the course, the
> charts and the printout are all there years later.

This was already how it worked. What was missing was saying so, and a line in
the pricing draft that quietly said otherwise.

Why it is worth writing down rather than leaving as an accident of the build:

- A cap on history is the one paywall that bites hardest exactly when somebody
  cares most, which is when they go back to look at a race they ran. That is
  the moment a person decides whether their own data is theirs, and the answer
  has to be yes.
- It contradicts the promise above it. Nothing is taken away from anyone is not
  compatible with hiding a race somebody already ran.
- Every other free-tier limit is a cap on **scale**, one racer and two crew.
  None of them withholds something already made. A history cap would have been
  the only one, and the odd one out is usually the wrong one.

If the archive is ever sold, what is sold is the **analysis**: records, distance
buckets, comparison across races, trends. Never the history itself. A race page
is not a feature, it is the thing the person made.

One consequence to be deliberate about rather than surprised by: `races/index.json`
is a single public manifest, so the hub is already a public directory of every
public race anybody has run here. At four races that is a list. At four thousand
it is a product decision, and "public" may read to a creator as "anyone with the
link" rather than "listed on the front page". Worth a separate look before there
are enough races for it to matter, and it does not change the commitment above:
listed or not, a public race stays readable by anyone forever.

---

## Races that were made and never run — *not built*

Raised 2026-09-22, from a real one. A friend set up the Jr Texas Water Safari,
the race ran on the 19th, and on the day he did not end up using SendOff. The
race sits on the hub as a public race with a course, a roster and no splits,
and nothing about it says so.

At four races that is something somebody notices and mentions. At four hundred
the front page is mostly races nobody worked, and a visitor's first impression
of the product is a list of empty ones. This is the separate look the section
above asks for, arriving earlier than it expected to.

What "never run" means has to be settled before anything can act on it, and
the data already answers it: a race whose start time has passed and whose
`data.json` holds no leg carrying a `startTime` or an `endTime` was never
worked. Cheap to compute, and hard to argue with. A race with two legs logged
and then abandoned is a different case and probably not one to touch at all.

What to do about it is the open question, in rough order of how much each
presumes:

- **Drop it from the listing, leave everything else.** Once its day has passed
  with nothing logged, it stops appearing on the hub. It keeps its link, stays
  readable, and stops being the front page. Reversible, and it decides nothing
  on the creator's behalf.
- **Tell the creator.** One mail a few days after: this one never got used,
  here is how to unlist it or delete it. Puts the decision with the person
  whose race it is. Needs the lever below to exist first, or the mail offers
  something that cannot be done.
- **A dormant marker on the race itself.** Honest to a visitor who arrives by
  link, and the most work, since it means designing how an empty race
  introduces itself.

Nothing here should delete anybody's race on its own. "Every public race stays
readable, forever" is a promise made two sections up, and a race nobody worked
is still somebody's race.

**Decided 2026-09-23: nothing unlists itself either, and the reason is new.**
Until this week, unlisting a race was cosmetic: the files were on a public host
and the address was the only thing protecting them, so dropping a race from the
hub took nothing away from anybody. That stopped being true. Unlisting now
*closes* a race: `/public` answers 404, every read is checked against the
roster, and somebody who had the link and no account loses it. Doing that to a
race automatically would silently break every spectator link to it.

For a race that genuinely was never worked nobody is watching, so the harm is
nil. The problem is the ones the detector gets wrong, and it will: a crew that
logged on paper, a race set up only for its course map, a `data.json` write
that failed. In those cases somebody loses access to their own race and is not
told, which is a worse failure than an empty card on the hub.

So the two decisions are separated, and the separation is the whole answer:

- **"Should this be on the hub's front page" is a listing question.** It costs
  nothing when it is wrong, so it can be fully automatic: a never-run race
  drops out of the hub's default view and sits behind a filter, keeping its
  link, its access and its readability. This is the first bullet above, and it
  is the only part that should ever happen by itself.
- **"Who may open this" is an access question.** It takes a person: the
  creator, or an admin with a reason. That is the lever below, pulled by hand.

Which leaves the second bullet, telling the creator, as the piece worth
building next. It now has the lever it needs.

### Log an admin opening a race that is not theirs — *not built*

Raised 2026-09-24, the night the admin override went in. An admin can now read
and edit any race, its owner is not told, and nothing anywhere records that it
happened. The settings page says it to the admin's face while they do it,
which stops it being used by accident, and that is all it does.

What is missing is the record: who opened which race, when, and whether they
changed anything. It wants somewhere that is not a public repository and not
the race's own files, so D1, and it wants to be written on the read as well as
on the write, because reading somebody's roster is the part they would care
about. It also wants an answer to who gets to read that log, which is the same
question one level up.

Until it exists, `ADMIN_RACE_ACCESS="false"` in `worker/wrangler.toml` is the
only control, and it is all or nothing.

### An admin view of every race — *not built*

Raised 2026-09-23. There is no such view: `/account-races` answers for one
email at a time, which is enough to support an account and no use at all for
"what is on this service". Finding a race means knowing whose it is first.

What it wants is the accounts page's own shape, which already exists and
already works: a list, a search box, and filters. Search by name, slug or
creator; filter by visibility, by state (upcoming, live, finished, never run)
and by plan; the visibility lever on each row; a link through to the race.

**The lever went in early, on 2026-09-24, on the per-account rows that already
exist.** Not as a down payment on this: to close a one-way door. The control
lived only on a race's settings page, and that page cannot open a race an
admin is not on, because a private race has no published copy and the worker
refuses the read. So an admin who took a race off the hub lost the page that
did it in the same press and could never put it back. The lever needs nothing
out of the race, so it belongs somewhere that does not have to read one. What
is still missing is the finding: `/account-races` answers for one email, so
reaching a race still means knowing whose it is.

**Back it with one query, not a walk.** The instinct is to list the slugs and
load every config, which is what `/account-races` does and what `/my-races`
does, and it is a config parse per race on every page load. It does not need
to be: `races` already has name, location, `start_time`, `visibility`,
`created_by` and `updated_at` as columns, and `legs` has a row per leg with
`start_time` and `end_time` on it. So the whole listing, including the thing
that is otherwise expensive to know, is one statement:

```sql
SELECT r.slug, r.name, r.start_time, r.visibility, r.created_by, r.updated_at,
       (SELECT COUNT(*) FROM legs l
          WHERE l.slug = r.slug
            AND (l.start_time IS NOT NULL OR l.end_time IS NOT NULL)) AS worked
  FROM races r
 ORDER BY r.start_time DESC
```

`worked = 0` on a race whose start time has passed is the never-run test from
the section above, computed for every race at once rather than by fetching
every `data.json`. The same query is what a nightly job would read to decide
what drops out of the hub's default view, so the panel and the automatic part
share it rather than each growing their own idea of what "never run" means.

**Admins can unlist and cannot delete, and that is deliberate.** Unlisting is
reversible and destroys nothing, which is what makes it an admin's to do;
deleting destroys somebody's race and stays with the person whose race it is.
An admin panel is exactly where that distinction gets "fixed" by somebody who
finds it inconsistent, so it is written down here.

### The lever this needs — *built 2026-09-22*

Acting on any of the above means being able to change a race's visibility
after it was created, and until this nothing could. Visibility was set once, at
creation, and every write after that pinned it: `handleCommit` copies the
stored value over whatever was submitted. That is deliberate and stays the
default, because `visibility` is an ACL field and a file write must never move
one. So the lever is a path of its own: `POST /race/visibility`, which reads
the stored config and changes exactly that one field, and a "Who can find this
race" section on the settings page beside Delete.

Who may pull it: the race's creator, or a site admin. Admins are on it because
this is the moderation lever, and the person who set up a race and never ran it
is by definition the person who has stopped looking at it. Deleting stays
creator-only, because that destroys somebody's race and this does not.

Three things it had to get right, the third of which was nearly missed:

- the manifest entry comes out of `races/index.json` in the same operation
- the `course.gpx` moves to R2, which is the rule `handleCommit` already
  applies at creation: a GPX is the most revealing file a race has
- **the share page goes too.** `races/<slug>/index.html` and its `og.png` are
  static files on Pages. They answer without the worker seeing the request, so
  an "unlisted" race that still has one still opens by link and still renders
  the race name and the runner's name in any chat window the link is pasted
  into. Unlisting it in the manifest alone would have looked done and been a
  lie. `tools/make-og.py` now takes down stale pages from its side too.

What is still not built is everything above this line: nothing detects a race
that was never run, and nothing tells its creator. The lever exists; the hand
on it is still a person.

### Race names held for review — *built 2026-10-16*

A race's name is the one thing about it that goes in front of strangers
unasked: the hub, the share card, the Discord post. So it is checked when a
race is made and when it is renamed, against a word list in
`worker/src/moderation.js` read through the usual dodges (f*ck, sh!t, spaced
letters, stretched letters). A name that trips it is **held, not refused**:
the race is made and works for everybody on it, and stays off the hub, the
share card and Discord until an admin lets the name through from the admin
page, or it is renamed to one that passes. The admin is emailed. The hold is
enforced on every write of `races/index.json`, not trusted to the wizard,
because anybody signed in can write that file.

The list leans towards the clearly foul and leaves the merely salty alone:
Hellgate, Badass 50K and Dick Collins Firetrails are real races. A false alarm
costs a race a few hours off the hub; a miss puts a slur on the front page.
Runner names and the other free text on a race are not checked yet.

---

## Finding a race among many

Measured 2026-09-09, because the section above is what makes it necessary: if
every public race stays listed forever, the hub is the page that has to survive
the pile.

Today the hub loads `races/index.json`, renders **every** race in it, and on
every keystroke in the search box rebuilds every card's HTML from scratch. There
is no cap and no debounce. Synthetic manifests, measured in a real browser
(phone = 390x844 with a 4x CPU throttle, which is roughly a mid-range Android):

| races | first render | keystroke, desktop | keystroke, phone |
|---|---|---|---|
| 100 | 53 ms | 19 ms | 53 ms |
| 500 | 256 ms | 61 ms | 291 ms |
| 1,000 | 582 ms | 133 ms | 770 ms |
| 5,000 | 4.5 s | 713 ms | 3.7 s |

The manifest itself is 320 bytes per race: 294 kB at a thousand races, 1.5 MB at
five thousand, and gzip takes those to about 59 kB and 297 kB. The DOM is about
20 nodes per card, so five thousand races is a hundred thousand nodes.

**Search breaks first, somewhere around 300 to 500 races on a phone**, and it
breaks before either the manifest size or the node count is worth worrying
about. A keystroke that costs a third of a second does not read as slow, it
reads as broken: letters arrive out of order and the box feels stuck. That is
the whole finding. Everything else has headroom.

So the order is not the order it looks like:

1. **Debounce the search and cap what is rendered.** Filter the full list in
   memory, draw about 30 cards, and offer "show all N". This is the only item
   that is about performance, it is perhaps thirty lines, and it moves the wall
   from 500 races to somewhere past ten thousand. Everything below it is about
   finding a race, not about speed.
2. **Status as a filter, not only a sort.** Live, upcoming, finished. The one
   people reach for during a race weekend, and it is a chip row over a field the
   hub already computes.
3. **Mine and all.** Once the hub is a public directory of everyone's races, the
   default question a signed-in person has is "where is mine".
4. **Activity.** The field landed this week and every race carries one. A filter
   is nearly free, and it is the one that makes a mixed hub legible: a paddler
   does not want to scroll past trail hundreds.
5. **Year.** A single chip row, most recent first.

**Not a date range selector.** It was considered and it is the wrong shape here.
A range is two date pickers, which on a phone is two modals and four taps to
answer a question that is nearly always "this year" or "last year". Races are
annual and people remember them by year, not by span. A year chip is one tap and
it composes with the other filters. If somebody ever genuinely needs a span, it
is a power-user affordance on a wide screen, not the primary control.

One bug found while measuring, worth fixing whenever the hub is next opened:
`refineStatuses()` awaits config and data **sequentially** for each live race.
At twenty live races that is forty serial round trips before the statuses settle.
It should be a bounded `Promise.all`, and the bound matters more than the
parallelism because the proxy is the thing being asked.

Where this ends up: the single JSON manifest is a temporary shape. Once storage
steps 5 and 6 land and D1 is the source of truth, the hub should ask a query
endpoint for a page of races with the filters applied server-side, and the
manifest becomes a fallback for the signed-out published path rather than the
mechanism. That is not worth building before the D1 move, which is why none of
this is urgent and item 1 is the only piece that is genuinely cheap now.

Timing: after the race, alongside the archive. They want the same filter UI over
the same list, and building either one first without the other means building
the chips twice.

---

## The promise about what is free today

Four things ship free right now that the pricing draft prices into Pro:
**offline logging**, **private races**, **expiring share links**, and
**role-based permissions**. That was not a plan, it was the order the work
happened in. It still has to be dealt with honestly.

The commitment, in the words it should be published in:

> Offline logging, private races, share links and roles are free today.
> The pricing plan puts them in Pro, and when billing exists they will move
> there. We would rather tell you that now than surprise you later.
>
> **If you are using them before that happens, you keep them.** Accounts
> created while these are free keep them free, permanently, on the races
> they already have and on new ones.

Saying only the first half is honest and chilling: it puts a countdown clock
on the exact adoption the free tier exists to create. The second half turns
the same disclosure into a reason to sign up this season rather than next.
It also means nothing is ever taken away from anyone, which is the part that
would actually cost goodwill.

What it costs: an `earlyAccess` flag on the account, checked alongside the
plan wherever entitlements are. That is one more branch in the entitlement
code, forever. Worth it, but it is a real and permanent cost, not a
free gesture.

**Built, and only halfway.** The flag exists and is set on every account
created (`worker/src/worker.js`, `GRANDFATHERED`), but it restores two of the
four things named above: private races and share links. Offline logging and
role-based permissions are missing from it because neither is gated by plan at
all yet, so there is nothing for the flag to restore.

That is a trap with a delay on it. The day either one is put behind a plan, it
has to be added to `GRANDFATHERED` in the same change, or the promise silently
breaks for everyone who signed up while it was free, and breaks quietly enough
that nobody notices until somebody loses something. Whoever gates offline
logging or roles should treat updating that list as part of the work, not as a
follow-up.

Where this gets published: this file, once the repository is public, plus a
line on the pricing page and on the account screen. It should not be
findable only by people who read a roadmap.

**Still to decide:** whether the cutoff is a date, the launch of billing, or
a user count. A date is the most honest and the least flexible.

## Where the data lives

**Not built, and the largest single thing on this page.** Unnumbered because
it sits under the numbered sections rather than beside them.

Race data lives in a git repository, read through the GitHub Contents API and
served by GitHub Pages. That was the right call to get here: no database to
run, no bill, every split a signed commit, and the whole thing restorable from
any clone. It is also the cause of every latency and reliability problem the
app has, and they are not bugs. They are version control behaving correctly
while being asked to be a database.

Four symptoms, one mismatch:

| Symptom | Cause |
|---|---|
| A new race 404s on its second file | The Contents API is not read-after-write consistent |
| The map and profile lag a fresh race | Pages rebuilds per commit |
| A handful of dashboards saturate it | 5,000 GitHub API calls an hour, against 1,440 per open tab before the read cache |
| **A busy aid station throttles the site** | **Every press is a commit, every commit is a Pages build, and Pages soft-limits a branch-built site to 10 builds an hour** |

A split is a row that changes every few minutes for thirty hours. Git wants
immutable, reviewed, atomic history. Every press becoming a commit is absurd
on its face and works only because the volume is tiny.

The build limit is the one that arrives first and was the last to be noticed.
This repository has already had hours of 15, 15, 12 and 11 commits, from
development rather than a race, and Six-0 alone took 38 commits to `data.json`
for a single runner over a marathon. Four runners cycling through an aid
station inside ten minutes goes well past ten. Throttled builds do not fail
loudly: the Pages copy of the data simply stops updating, which is exactly what
a spectator without an account is reading.

### What the limits actually are, 2026-09-10

Recomputed after the day's changes, because most of the old numbers were about
a system that no longer exists.

**Spectators: about 1,600 watcher-hours a day.** The worker's free plan is
100,000 requests a day, and a spectator on a live socket polls at 60s rather
than 5s, so a watcher-hour costs about 60 requests instead of 720. Dropping the
poll entirely would be roughly 33,000 watchers, and is not worth it: that
interval is the only thing that makes a silently dead socket a slower page
instead of a wrong one.

**The build limit is gone.** It was the thing the "When" section below says
fires on race one, and it fired because every press was a commit. Presses are
not commits any more. Cloudflare Pages Direct Upload also publishes no
deployment quota at all, only file count and size.

**Roster size was the new ceiling. It is gone, same day.** D1's free plan
allows **50 queries per Worker invocation**, and a `data.json` write used to
issue one statement per leg across every runner, on every press. Three runners
on a sixteen-leg course was the edge and four was over, which is a limit on how
many people one crew can follow.

A press changes one leg, so the write now compares against the document already
stored and sends only what moved:

| | |
|---|---|
| five runners, sixteen legs each, one press | **3 statements** |
| the same press before | 82 |
| a press that changed nothing at all | 2 |

The previous document is the right thing to compare against because it is what
the legs table was written from, and both go into the same atomic batch, so
they cannot have drifted apart. If it will not parse, every leg is written,
which is what this did before: slower, and never wrong.

So there is no roster ceiling left to speak of. The limit that remains is the
worker's 100,000 requests a day, which is spectators rather than crew.

### Three shapes of load, and only one scales badly

Worth separating before choosing anything, because they have nothing in common
except the word traffic.

| | Volume | Grows with |
|---|---|---|
| Crew writes | About 128 for a hundred miler | Nothing. Ten thousand concurrent races is 1.3M writes a day, which one small database does without noticing |
| Crew reads | 2 to 10 tabs a race | Crew size, which physics bounds |
| **Spectator reads** | **Unbounded** | **Audience. At any real scale this is almost all of it** |

The saving grace is that every spectator of a race sees identical bytes. That
makes the expensive path a caching problem rather than a database problem,
which is the cheapest kind there is, but only if the app is arranged so the
cache can do the work.

### The shape

Split by how the data behaves, rather than moving everything at once.

| | Goes to | Why |
|---|---|---|
| Splits, the live file | **D1** | Written constantly, read constantly, needs consistency |
| `config.json` | **D1** | Written rarely, but must be readable the instant it is written |
| `course.gpx` | **R2** | Large, immutable per race, wants a URL |
| The app itself | **Pages, unchanged** | Static HTML that changes when you deploy, which is what Pages is for |

The worker stops being a proxy to GitHub and becomes the API. It is already
the gate for access, so the ACL work does not move.

Rows rather than a JSON blob is the point, not an implementation detail. A leg
becomes one insert, so the sha-conflict retry loop disappears, and a client can
ask for `?since=<timestamp>` and be sent only what changed. That last one is
impossible against a static file and is what actually removes the read ceiling:
the poll stops costing a whole race every ten seconds.

Sketch:

```
races(slug PK, name, location, start_time, config JSON, visibility, created_by, updated_at)
race_people(slug, email, role)          -- the ACL the worker already enforces
legs(slug, runner_id, idx, start_time, end_time, calories, fluid_oz, sodium_mg)
```

### Does it fit in free

Checked against Cloudflare's published limits on 2026-09-07, not from memory.

- **D1 free:** 5 million rows read/day, 100,000 rows written/day, 500MB per
  database, 5GB per account.
- **R2 free:** 10GB-month, 1M class A and 10M class B operations/month, and no
  egress charge.

A hundred miler with 16 segments and four runners is on the order of 128 leg
writes for the whole race. Against 100,000 a day that is not a constraint in
any believable future.

Reads are the side to watch, and only if the client keeps asking for
everything. A 64-leg race polled every ten seconds is about 23,000 rows an hour
per open tab, so roughly 215 tab-hours a day. Better than GitHub's seven
concurrent dashboards, but still finite. With `?since=` it stops being a
number worth tracking.

### What this costs, and it is not nothing

**The repository is currently the backup.** Not a backup strategy anyone
chose, but a real one: the data is in git, cloned wherever it has been cloned,
and restorable to any commit. D1 replaces that with Time Travel, which is
seven days on the free plan. Seven days is a rollback, not an archive, and a
race someone ran is worth keeping for longer than that.

The answer is to keep git as the archive rather than the store: write to D1
during the race, and commit a final `data.json` once when the race finishes.
The audit trail and the `git log` per race survive; the latency does not. That
also keeps the thing that is genuinely nice about today's design, which is that
a finished race is a plain file anyone can read without an account.

**Losing per-split authorship.** Every press today is a commit with an author
and a timestamp. The finish-time archive keeps the record but flattens who
pressed what. If that matters, an `actor` column on `legs` costs nothing and
keeps it.

**Region.** D1 has one primary. For a race in Colorado written from a worker at
a Denver PoP this is not worth thinking about; it is worth thinking about
before promising an event in another hemisphere.

### Doing it without a big bang

1. ~~Worker gains D1-backed endpoints beside the GitHub ones and **writes to
   both**. Nothing reads D1 yet, so a bug is invisible.~~ **Done 2026-09-07.**
2. ~~Reads move to D1. GitHub becomes a write-only mirror, still correct, still
   the fallback.~~ **Done 2026-09-07**, behind `READ_FROM_D1` in
   `worker/wrangler.toml`, which is on. A race the mirror has not seen still
   falls back to git, so setting it back to `"false"` is the whole rollback.
3. ~~New races stop writing to GitHub except the archive commit at finish.~~
   **Done 2026-09-30.** Both switches are gone: `WRITE_TO_GIT`, whose default
   committed every press to the public repository, and `READ_FROM_D1`, whose
   default read from git. Losing either line from `wrangler.toml` would have
   quietly published private races' splits or frozen every race page, and
   Sangre de Cristo ran its 36 hours on D1 alone, so the rollback they kept was
   no longer worth it. `worker/test/d1-writes.mjs` and `d1-reads.mjs` hold that
   no setting brings either back while a database is bound.

   Three things turned up doing it. A new race's creator and roster never
   reached D1, because the config was stored before the roster reached KV and
   roster changes touched only KV, so the D1 fallback for a KV outage would
   have found nobody; `writeAcl` now keeps D1 in step. A database error during
   a press was a 500 and is now a 503, which the phone holds and retries. And
   the admin backfill upserted git over D1, which could have put an older
   archive over a correction; it fills gaps only.

   The rest of this entry is the history of the half-done state, kept because
   the reasoning still holds.

   **Half done, 2026-09-10.** The write path exists and is off:
   `WRITE_TO_GIT="false"` in `worker/wrangler.toml` makes D1 the authority for
   `races/<slug>/config.json` and `data.json`. This is the one that makes the
   word private true again, because it is what stops the files existing.

   **What building it turned up.** Concurrency was git's, not ours. Two crew
   members cannot clobber each other today only because GitHub refuses a write
   whose blob sha has moved, and `config_sha`/`data_sha` were mirrors of that
   sha rather than a version of our own. Taking git out of the write path
   takes the guard with it, and the failure it prevents, two people at one aid
   station overwriting each other's splits, is silent.

   So those columns became the version token. A read hands one out, a write
   sends it back, and a guarded `UPDATE ... WHERE slug = ? AND data_sha IS ?`
   decides who wins. Same contract, different authority, and the client needed
   no change at all: `mutateJson` already re-reads and retries on a 409.
   `worker/test/d1-writes.mjs` holds the property directly, two writers off one
   version, first lands, second refused, first survives, loser retries and gets
   through.

   **The archive commit is in too.** Once a race is finished the worker
   commits its config and data to git, and again on any correction filed after
   the finish. Two things about it are deliberate:

   *Finished* means every runner through every leg **or** the clock past the
   cutoff. The second half carries more weight than it looks: a race somebody
   dropped out of never satisfies the first, and a DNF is exactly the race
   whose data you most want kept. `POST /archive` forces it for anything the
   rules miss.

   *Idempotent by comparing bytes*, not by a marker. A marker would have to be
   cleared for every correction filed after the finish, and forgetting to is
   how an archive quietly stops matching the race. Comparing means a correction
   makes one commit and a re-run with nothing changed makes none.

   So the flag is now flippable on its own terms. What is left before flipping
   it is a decision rather than code: after it, live race data has one home
   until the finish, and the next race is on 26 September.

   `course.gpx` and `races/index.json` keep going to git under either setting:
   one is written once at setup, the other is the public manifest the
   signed-out hub reads.

   Until it lands, the setting is called **unlisted** rather than private
   everywhere a person can read it: the setup picker, the hub card badge, the
   share panel, the admin list, the intro, the landing page and both legal
   pages. Changed 2026-09-09, after a review pointed out that calling a
   guessable public file "private" is the kind of claim the Texas DTPA is
   about. Nothing under the hood moved: the stored value is still
   `visibility: "private"` and every comparison against it is untouched, so
   this is a text change and reverting it is another one. When step 3 lands
   and the files stop existing, the honest word becomes private again: change
   the labels back, and update the box in `privacy.html` that explains what
   unlisted means, which is the only place that also needs its argument
   rewritten rather than its noun swapped.
4. ~~Backfill the existing races~~ **done 2026-09-08**, ~~and delete the
   dual-write~~ **done 2026-09-30**, with step 3.

Stopping after step 1 leaves the app exactly as it is today, which is the
property that made it safe to start.

~~What is left: stop writing race data to git, then purge `races/**` from
history.~~ **Both done 2026-09-30.** The purge was pushed by the repository's
owner from their own machine, because a force push to a public repository is
not something an automated session should do on its own. Checked on GitHub
afterwards: `main` has the same tree as before (`01908fd`), 357 commits where
there were 696, only the four public races anywhere in history (all in the
one restore commit), no personal address in any commit message, and the old
head is no longer an ancestor of any branch.

Still outside what a push can reach, and worth doing: ask GitHub Support to
drop cached views and the pull request refs that pin the old commits, and
delete old Cloudflare Pages deployments, each of which still serves the files
it was built with.

**The client's fallback to the published copy stays**, which reverses what
this entry used to say. Once the history is purged, the published copy can
only be a file that is meant to be public: a public race's course, its share
page, and the archive of a finished public race. That fallback is what shows
a finished race when the worker cannot be reached, and what a spectator's
phone has cached for no signal. Removing it would cost that and protect
nothing.

**The purge, as measured before it ran.** Fourteen race directories are in the
history of `main`; four are in the tree today, all public (Sangre de Cristo,
Hennepin, Highball to Thurmond, Six-0). The other ten are test races, the
private dry run, the hosting test, and races deleted since. Commit messages
hold four personal addresses: 149, 23, 18 and 2 messages. Nothing outside
`races/` has ever held one, and commit author and committer fields are
GitHub no-reply addresses and bot identities only.

The shape of it: drop `races/` from every commit, put today's public race
files back in one commit, and redact personal addresses from messages
(keeping the Claude attribution line, `@sendoff.run` and `@example.com`). It
rewrites `main` and every branch and needs a force push, which an automated
session is not allowed to do on its own, and should not be: it cannot be
undone. Three things it cannot reach on its own: GitHub keeps pull request
refs (26 of them) and cached views, which GitHub Support removes on request;
forks and existing clones keep the old history; and old Cloudflare Pages
deployments keep serving the files they were built with until deleted. Privacy lands at the second of those, not the first: a
file deleted from `main` is still readable in the history of a public
repository.

The purge has to take the commit **messages** with it, not just the file
contents. Until 2026-09-09 every message carried the address of whoever made
the change, and four people's addresses are in 191 of them. Dropping the
`races/**` paths leaves those commits empty and they go with it, which is the
right outcome, but a purge written to preserve history while rewriting only the
blobs would keep the exact thing worth removing.

### Is a private race private yet? Not quite — *two gaps*

Checked 2026-09-11, after the write path moved off git. Most of the way, and
worth being exact about the rest rather than rounding up.

**What a new private race now keeps to itself.** `config.json` and `data.json`
go to D1 and never reach git, because `handleCommit` routes any race path
through `commitToD1` while `WRITE_TO_GIT` is false. The hub manifest skips it
(`setup.html`: "Unlisted race: skipping public manifest"). No share page and no
`og.png` are generated for it, which `test/share-pages.mjs` holds. The roster
and the addresses on it live in KV, never in a file. The archive no longer
publishes it at the finish, fixed the same day.

**Gap one: `course.gpx` went to the public repository — closed 2026-09-13.**
`commitToD1` guarded the two files with a version column and passed everything
else through to git, so an unlisted race's route file, and the path naming its
slug, were readable by anybody. Splits, names, notes and the roster were not,
but the race's *existence* was, which is the thing an unlisted race is trying
to keep. A GPX is also the most revealing file a race has, because it is a list
of coordinates.

This entry said the fix was a column on `races` and a branch in `readFromD1`.
It was not, in the end: R2 arrived for the photographs and the GPX is exactly
what the storage table at the top of this section always said belonged there,
being large, immutable per race and wanting a URL. An unlisted race's course
goes to the bucket and comes back through `/get`, which already checks the
access list, so the client needed no change at all: `readRaceText` has read
through the worker since the published-copy work. A public race still commits,
because it is public and a spectator with no account gets the map off the
static path with no round trip.

The rule hangs on visibility and deliberately not on `WRITE_TO_GIT`. Where a
race's JSON is written is a migration question with a rollback behind it;
whether an unlisted race's coordinates are published is not, and the first
version of the fix sat inside that flag's block, where a rollback would have
quietly started publishing them again. `worker/test/course-privacy.mjs` holds
it with git left as the write path, so it fails if anybody hangs it back on
the flag.

Nothing needed cleaning up behind it: every race directory in the tree at the
time was public. What was already in the history is gap two, below, and always
was.

**Gap three: the rule was a list of filenames — closed 2026-09-23.** Placed
here rather than after gap two because it is gap one, finished. The September
fix diverted `course.gpx` and left the sentence it was written under intact:
`commitToD1` guarded config and data with a version column and *passed
everything else through to git*. Diverting one more name did not change that.
Anything under `races/<slug>/` with a fourth name still fell through the
database, past the bucket, and into the public repository with its bytes
unchanged, unlisted race or not.

Asked directly ("would it actually be private if created as so?") and measured
rather than read: `POST /commit` with `races/<unlisted-slug>/notes.txt`
answered 200 and the sentence was in the repo. Nothing in the app writes a
fourth name, so nothing had ever exercised it; what a person had was "these
three filenames are handled", not "an unlisted race is not published".

`isRacePath` is a whitelist of the three files a race is made of now, so a
fourth name is refused at the door for every race, public ones included, where
it was only ever junk in the repository. A whitelist and deliberately not
another rule about visibility: hanging it on visibility would mean an unlisted
race could not be written at all with `WRITE_TO_GIT` back on, and that flag has
a rollback behind it.

**Gap two: history.** Every private race that has ever existed is still in this
public repository's history — 45 commits for the dry run alone, and it was
deleted from the working tree today. Deleting a file from `main` does nothing
about that. This is what the purge is for, and it is why the purge, not the
write path, is where privacy actually lands.

**So the honest statement today** (2026-09-23) is that a race created unlisted
is not published anywhere, and an old one is still fully readable to anybody
who clones. `worker/test/private-race.mjs` creates one the way the wizard does,
under production's flags, and asks every surface in turn: the repository, the
manifest, the share page, the bucket, the stored config's own contents,
`/get` for a stranger and for nobody, `/public`, `/my-races`, the Discord
webhook, the live push, and a fourth filename. That test is the answer to this
question from here on; reading the code to answer it is how gap three survived
gap one.

The labels say **private** again as of 2026-09-23, because for a race made from
here on the app keeps that promise. `privacy.html` and `terms.html` carry the
carve-out, and it is a real one:

**A public race can be unlisted and cannot be made private.** While a race is
public its hub entry, its share page, its preview card and its `course.gpx` are
committed to this repository, and those carry the name, the place, the date, the
distance, the racers' names and the route. The visibility control takes them out
of the working tree and starts checking who is asking, which is worth doing; it
cannot take them out of the history. Splits, notes, photographs and the roster
were never committed and are not affected. So the wizard is the only place the
choice is fully available, and it says so.

The first version of that warning was drawn only while a race was still public,
which meant it vanished at the moment it stopped being a prediction and became
a statement of fact: flip the race and it read as plainly private everywhere.
So the transition sets `everPublic` on the config, pinned in `handleCommit` the
way `visibility` is so an ordinary save cannot drop it, and the two words are
kept apart everywhere a person reads them. **Private** is a race that was never
on the hub. **Unlisted** is one that was, and it keeps that word for as long as
it exists: on its hub card, in Manage access, in the visibility control and in
`privacy.html`.

The write side is done. The archive is what is left.

**Decided 2026-09-11: all of this waits until after Sangre de Cristo**, which
is on the 26th and is public, so none of it touches that race.

That decision came with a caveat which has since been overtaken and is kept
here so nobody acts on the old version of it: making a private race before the
fix landed would have published its route file and its slug. Both gaps on the
write side closed before the race rather than after, on the 13th and the 23rd,
so a race created unlisted today is safe to create. What still waits is the
purge, and the purge is about races that already exist.

### Deleting a race should be one commit — *not built*

`handleRaceDelete` walks the repository tree and issues a separate Contents API
DELETE per file, so removing one race made **ten commits**: the manifest, then
config, data, course.gpx, index.html and og.png for each of two races. Each one
is a push, and each push starts a site deploy.

The concurrency group in the workflow does its job — nine of the ten runs were
cancelled and only the last one published — so the cost today is close to
nothing. This is on the list for two other reasons.

**It made verifying a delete confusing.** Ten deploys racing meant the share
address answered 200 from some edge nodes and 404 from others for several
minutes, which is indistinguishable from a delete that half-worked. The thing
that tells you a race is really gone should not look like a bug.

**And ten commits for one intent is a bad shape in the history**, which matters
more once `races/**` is purged and the repository becomes an archive that
somebody might actually read.

The fix is the Git Data API rather than the Contents API: read the current
tree, post a new tree with those paths removed, create one commit pointing at
it, and move the branch. One commit, one deploy, and the delete is atomic
rather than a sequence that can stop halfway. `mutateJsonAt` on the manifest
can go into the same commit.

Worth doing before the purge, not before the next race.

### The published copy — *shipped 2026-09-10*

`GET /public?path=races/<slug>/<file>` on the worker. What it does and why it
is shaped the way it is:

- **A separate route, not a flag on `/get`.** `/get` personalises a config with
  the caller's role, so its answer can never be shared between two callers and
  nothing in front of the worker can cache it. `/public` is byte-identical for
  everyone reading the same race. "The same answer for everyone" has to be a
  property of the address, because the address is what a shared cache keys on;
  a parameter that quietly changed the body for a signed-in caller would be a
  cache poisoning bug rather than a feature. `worker/test/published-copy.mjs`
  holds that line: the same request carrying a valid owner session still comes
  back with `myRole: null`.
- **Not public is answered as not found.** An unlisted race's only protection
  is that its address is not known, and "forbidden" confirms a guess.
- **An ETag from the git blob sha**, so a poll that finds nothing new is a 304
  with no body. The client asks with `cache: 'no-cache'` and no cache-buster:
  the browser adds `If-None-Match` itself, which is why this does not become a
  preflighted request on every poll.
- **Two CORS details that would have broken it silently.** `ETag` is not a
  safelisted response header, so it reads as null cross-origin without
  `Access-Control-Expose-Headers`. And `If-None-Match` had to join
  `Access-Control-Allow-Headers` for any caller doing its own revalidation.

**What it costs, and the correction that goes with it.** Every spectator read
is now a worker request, where reading the published file cost nothing. This
entry used to say the fix was an edge cache in front of the worker, folded into
the Cloudflare move. That was wrong, and Cloudflare's own docs say so plainly:

> When you enable Workers Cache, all requests to your Worker are billed at the
> standard Workers request rate, the same per-request rate as any other request
> to your Worker, whether the response comes from cache or from your Worker.

A cache hit does skip running the worker, which saves CPU and latency and keeps
D1 out of the path. It does not save the **request**, and requests are the free
plan's binding limit at 100,000 a day. So an edge cache is a latency and CPU
win, not a headroom win, and no amount of it raises the ceiling.

**What actually raises it is the push, which is why the shape argument matters
more than the size.** Polling costs time watched; a socket costs people. With
the race page dropping to a 60s poll once connected, a watcher-hour costs about
60 requests instead of 720:

| | |
|---|---|
| 5s poll, no socket | ~139 watcher-hours a day |
| 60s poll under a live socket | **~1,600 watcher-hours a day** |
| no poll under a socket, 3 reconnects a watcher | ~33,000 watchers a day |

The 60s is deliberate and worth keeping: a socket can die without saying so,
and that interval is what makes a dead one a slower page rather than a wrong
one. The row below it is what the ceiling would be if that safety net were
given up, and it is not obviously worth 20x on a free plan that costs $5 to
leave.

**The honest summary:** spectator scaling was fixed by turning the push on, not
by the published copy and not by any hosting decision. The published copy fixed
*latency* for signed-out readers, which is a different problem that was also
real.

**The share-link gap, closed 2026-09-10.** `/public` serves public races only,
so a signed-out visitor holding a link to an *unlisted* race was still reading
the file the site publishes. The worker had always been ready for them:
`handleGet` accepts `?t=` and checks it against KV with no session needed. The
client simply never sent it, because the token sat in `sessionStorage` and
`getFile` built `/get?path=…` without it.

So the fix was two small things: send the token on every proxy read, and let a
signed-out reader use the worker when they hold one. Signed out, the order is
now token first (it covers unlisted and public alike), then `/public`, then the
published file.

Sending it alongside a session is additive rather than a second opinion. The
worker ORs the token into `allowed` and still takes the role from the session,
so a token grants reading and never a role. `worker/test/share-token-read.mjs`
pins the refusals, which are the interesting half: a token for one race is
refused by another, an expired one is refused, a revoked one is refused, and
`/public` ignores tokens entirely because a body that varied by credential is
exactly what must never be cached.

**Which clears the gate on storage steps 5 and 6.** Every way of reading a race
now has a path that does not go through the published file: a session, a share
token, or the race being public. `races/**` can stop being written to git
without breaking a reader.

### Why it was a separate job

Moving writes to a database fixes correctness and the build limit. It does not
by itself fix spectators, because a thousand people watching would then be a
thousand database reads every ten seconds for bytes that are all the same.

So a race also has a **published copy**: one object per race, rewritten
whenever something changes, served from the edge. KV or R2. The cost of one
more viewer approaches nothing, and the database is never in the path of a
spectator at all.

Two things belong with it:

- **Conditional requests.** An ETag and a 304 mean a poll that finds nothing
  new does no origin work. This is most of the win for the least effort, and it
  is worth doing even before the storage move.
- **Push rather than poll**, eventually, over SSE or Durable Objects. Polling
  is what makes an audience expensive.

Rough cost at a scale that would count as working: a thousand simultaneous
viewers polling every ten seconds is about 8.6M requests a day, which on
Cloudflare's paid Workers plan is $5 a month plus $0.30 a million, so under a
hundred dollars, and most of those never reach the worker once the published
copy is cached. The infrastructure is not what makes this hard.

### The fork worth picking deliberately

The two halves of the pricing plan have opposite load shapes, and the answer
above is only mandatory for one of them.

- **Crew product:** many races, tiny audiences, spread across a calendar. Load
  is diffuse and almost any design survives it.
- **Organizer product:** one race, thousands of spectators, all of it inside a
  single day. Load is spiky and concentrated, and this is the half the pricing
  plan says the revenue is in.

If organizer is real, the published copy is not an optimisation to reach for
later. Retrofitting it underneath live spectator traffic is the worst available
time to do it.

### When

An earlier draft of this section said there was no emergency and named two
concurrent races as the trigger. That was wrong about which limit fires first.

The read optimisations have shipped, and a tab now costs 420 worker requests an
hour rather than 720, with GitHub asked at most once per path per three seconds
however many people are watching. Measured, that is roughly ten dashboards open
continuously, or fifteen across a race that straddles two days, and GitHub is no
longer what runs out first.

The build limit is, and it fires on race one. A crew working a busy aid station
will exceed ten commits in an hour, and the failure is silent: builds queue, and
the copy of the data that spectators without accounts are reading stops moving.
Nothing shipped so far touches that, because the cause is the commit itself.

So the honest ordering was:

1. **Now.** Anything that stops a press from being a commit. This is step 1 of
   the plan above, dual-writing, and the moment reads come off the database the
   commits can be batched to one at the end of the race.
2. **Before any race with an audience.** The published copy, or at minimum
   conditional requests, so spectators are not paying database reads for bytes
   they share with everyone else.
3. **Whenever.** The rest: backfill, deleting the dual-write, the archive
   commit at finish.

**What happened, 2026-09-08.** The build limit turned out to have a second
answer that was cheaper than any of this: a Pages site published by a GitHub
Actions workflow is not subject to the ten-an-hour branch-build limit at all.
`.github/workflows/deploy-pages.yml` does that, so a press is still a commit
and no longer throttles anything. The storage move went ahead regardless,
because the build limit was never its only reason: read-after-write was, and a
poll of a race now costs GitHub nothing rather than four API calls.

That leaves item 2 as the only part of this section still ahead, and it is
still only mandatory for the organizer half. See the fork above.

## 0. The thing the pricing plan assumes and nobody has built

**Billing and plan enforcement.** *Built 2026-11-23 with Stripe, and switched
off.* Plans and the worker's entitlement checks existed already
(`PLANS`, `entitlementsFor`); what was added is the payment path:
`worker/src/billing.js` and the `/billing`, `/billing/checkout`,
`/billing/portal` and `/stripe/webhook` routes, a Plan section in Account that
appears only when billing applies, and `privacy.html#payments`. A paid
subscription sets `paidPlan` on the account, which wins over the plan an admin
set and stops counting when the subscription does. Tests:
`worker/test/billing.mjs`, `test/account-box.mjs`.

Turning it on, in order:

1. **Stripe account.** Create it, and stay in test mode for steps 2 to 6.
2. **The product.** In Stripe, a product "SendOff Pro" with a monthly price and,
   if wanted, a yearly one. Copy each price id (`price_...`).
3. **The customer portal.** Settings, Billing, Customer portal: allow
   cancelling and switching between the monthly and yearly prices, and set the
   return address to `https://sendoff.run/profile`.
4. **The webhook.** Developers, Webhooks, add an endpoint at
   `https://race-dashboard-proxy.thebillyman.workers.dev/stripe/webhook` for
   `checkout.session.completed` and `customer.subscription.created`,
   `.updated`, `.deleted`, `.paused` and `.resumed`. Copy its signing secret
   (`whsec_...`).
5. **The worker.** `wrangler secret put STRIPE_SECRET_KEY` (the `sk_test_...`
   key) and `wrangler secret put STRIPE_WEBHOOK_SECRET`; in `wrangler.toml`,
   `STRIPE_PRICE_MONTHLY`, `STRIPE_PRICE_YEARLY` and `BILLING = "admins"`.
   Admins now see the Plan section; nobody else does.
6. **Try it.** Pay with Stripe's test card (4242 4242 4242 4242), check the
   account shows Pro, cancel from Manage billing, check it goes back. Then
   the trial (below): start one with no card, check the account says
   "Pro trial", and use a Stripe test clock to run it past day 30 both with
   and without a card added.
7. **Before anybody is charged:** decide the grandfathering date (below),
   switch `DEFAULT_PLAN` from `pro` so new accounts start on free, decide on
   tax (`STRIPE_TAX = "true"` once Stripe Tax is set up, or use a merchant of
   record instead), and put subscription terms in `terms.html`.
8. **Live.** Repeat 2 to 5 in live mode with the `sk_live_...` key and the live
   webhook secret, then `BILLING = "on"`.

**The free trial** (asked for 2026-12-05): a first subscription starts with
30 days of Pro free, so somebody can plan and run their first race on it.
`TRIAL_DAYS` in `wrangler.toml` sets the length (`"0"` turns it off). **It
never asks for a card**, by decision: a trial that charges people who forgot
to cancel is not something SendOff does. With no card added by the end,
Stripe cancels, nothing is charged and the account goes back to Free. One per
person: anybody who has had a subscription goes straight to paying, and so
does an address that had a trial on an account since deleted, recognised by
a keyed one-way fingerprint of the address kept under `trialused:` (see
`billing.trialFingerprint`; `privacy.html#trial` says so). Keyed with
`TRIAL_KEY` if set, else `JWT_SECRET`: set `TRIAL_KEY` before launch, or
rotating `JWT_SECRET` would forget every trial. In Stripe, turn on Settings,
Billing, Subscriptions, "send a reminder email 7 days before a free trial
ends", which gives a trialist a link to add a card if they want to stay.

Still the same decision as before on scale: the free tier's caps are
"1 runner per race" and "2 crew editors", both enforced in the worker today.

One decision to make before writing any of it: the free tier's caps are
"1 runner per race" and "2 crew editors". Both are enforceable in the worker
today. Everything else in the free column is capability rather than scale.

---

## 1. Race day

### Goal-time planner + ahead/behind delta — *partly built 2026-10-15*
Target finish time in, per-aid target times out, with a live delta against
them. The racer screen already computes a cutoff margin, which is the same
shape of arithmetic against a different number, so this is closer than it
looks.

**Built: a goal per racer** (`runner.goal`, `Race.goal`), typed beside their
name in the setup wizard and in settings: a finish time in a race to a finish
(`{ hours }`), a distance or a number of laps in a timed race (`{ distanceMi }`
or `{ laps }`). `compute.runner` holds the projection against it the way it
holds it against the cutoff (on pace, tight inside the last 2.5%, off pace
beyond); in a race to a finish the badge is the worse of the two, so a goal
never hides the cutoff, and in a timed race it is what gives "Racing" a pace
to be on. The race page's Projected tile and the racer screen say by how
much, and whether it was made at the end; the AI crew is told it.
`test/goal-pace.mjs`, `test/goal-pages.mjs`.

**Left:** the per-aid target times from the goal, and the delta at each.

### Printable crew sheet — *not built*
Raised 2026-09-09. A sheet you print the night before and hand to each crew
member: the checkpoints in order with their distances, the cutoff at each one,
the racer's details, and room to write.

Not the same thing as `print-report.html`, which already exists and is its
mirror image. That one is printed **after** and says what happened. This one is
printed **before** and says what is about to, which means most of its value is
in the blank space rather than the printed data.

What goes on it, in the order a crew member needs it:

- **The racer**, per sheet: name and bib, which exist today. Phone numbers for
  the racer and the crew, so a pacer who just showed up can reach somebody, and
  allergies or medication if the racer chose to record them. **Those last are
  the one part of this that is not already stored**, so the sheet either waits
  on new optional profile fields or ships with blanks to fill in by hand.
  Blanks are the better first version: it is a piece of paper, and a phone
  number written on it is worth the same as a printed one.
- **The checkpoints in order**, with cumulative distance, the cutoff time, and
  the target time if the goal-time planner has landed. Cutoff wants to be a
  clock time and not an elapsed one: nobody at 2am subtracts.
- **Blank columns**: in, out, and a note line. Wide enough to write in with a
  cold hand and a bad pen.
- **Fueling targets** per hour or per leg, from the profile that already exists.
- **The race page address**, printed as a URL and as a QR code, so a family
  member who is handed the sheet can follow along without being told how.

Why it is worth building even though the app works offline: paper does not have
a battery, does not need a passcode, and can be handed to a stranger. The pit
board keeps working with no signal, but it stops working at 4% and it cannot be
given to the pacer who just showed up. The sheet is the layer under the offline
layer, and a crew that has it is never fully in the dark.

Cheap, too, if it ships with those blanks. Everything else on it already exists
in `config.json`: legs, cumulative distance, cutoffs, racer names and bib
numbers, fueling targets. No worker change, no schema change, and
`print-report.html` already proves the print CSS. Mostly this is a second print
template and a page that offers it.

**One sheet per crew member, decided 2026-09-09**, holding two or three racers
where there are that many. That choice is what sets the layout, because it makes
the course shared and only the blanks multiply: racers in the same race run the
same checkpoints at the same distances against the same cutoffs, so those three
columns are printed once and each racer gets a column group of their own beside
them.

So the sheet is a header strip per racer (name, bib, phone, anything the crew
needs at a glance) over one table:

    | checkpoint | mi | crew? | cutoff | racer A: in / out / note | racer B: ... |

The crew's own contact block appears once, at the top, which is the saving that
one-per-crew buys over one-per-racer.

**The `crew?` column is the one that was missed first time round**, and it may be
the most useful thing on the page. Segment courses already store `crewAccess`,
`crewNote`, `dropBag` and `pacerEligible` per segment, and a crew member's first
question is not what the cutoff is, it is *which aid stations am I allowed to be
at*. That belongs on paper more than anything else here, because getting it wrong
means driving to the wrong place. Same for drop bags and where a pacer can join.

Two things checked in the config rather than assumed, both of which shape it:

- **Per-aid cutoffs exist, but only on segment courses.** They are stored as
  `arriveCutoffHours`, elapsed, so the clock time the sheet wants is computed
  from `startTime` rather than read. Loop courses (`courseType: "loops"`) carry
  only `cutoffs.totalHours`, so on those the cutoff column is one number at the
  bottom and the checkpoint rows repeat per lap. Two layouts, not one.
- **Per-racer fueling targets already exist** as `targets` and `phaseTargets` on
  each runner, along with `crewNotes`. That is the header strip, already stored,
  no new fields.

**How many fit is a question about handwriting, not about data.** Rough
arithmetic on US Letter landscape: about 255mm of usable width, of which the
shared columns want 85mm, leaving 170mm to divide. Two racers get a comfortable
85mm each. Three get 56mm, which is 15mm for in, 15mm for out and 26mm for a
note. A note column much under 25mm cannot be written in with a cold hand, so
three is the ceiling and four is a second sheet. None of that is measured, it is
arithmetic, and the real test is printing one and filling it in with gloves on.

Two consequences worth deciding before the template is written:

1. **Portrait for one racer, landscape for two or three.** One racer does not
   need the width and reads better tall, in a pocket.
2. **Target times do not fit in the grid** once the goal-time planner lands,
   because they are per racer rather than shared, and three more columns is
   what breaks it. They belong in each racer's header strip as a single goal
   finish, with the per-aid targets on the one-racer portrait version where
   there is room.

The rule for what gets dropped when a course with twenty aid stations still will
not fit: fueling targets first, then the elevation column, then the header strip
narrows. Blank writing space is the last thing to go, because a sheet nobody can
write on is a worse version of the phone they already have.

Best built after the goal-time planner, since target times are the one column
that is not already computable, and before the race archive, since a crew sheet
is useful the first time somebody sets up a race and an archive needs a history
to be worth opening.

### How often the pages ask — *done 2026-09-10*
Every watching page ran `setInterval(load, 10000)` forever, whatever was
happening. Three costs, in order of size:

- **A hidden tab polled as hard as one somebody was looking at.** A phone in a
  vest pocket with the race page open asked twice every ten seconds all night.
  Spectator reads are the one axis that grows without bound, and most of them
  were nobody watching.
- **A finished race was polled at the same rate, forever**, with nothing left
  to say.
- **`setInterval` stacks.** A load slower than the interval, which is what a bad
  signal produces, starts the next before the last has finished.

Now `Race.poll` chains a timeout off the end of each run, stops entirely while
`document.hidden`, and refreshes at once on return. The interval comes from
`Race.raceState`: **5s live, 30s upcoming, 120s finished**. Live is faster than
the ten seconds it replaces; the hidden-tab saving is what pays for that.

Measured in a real browser, counting requests that leave the page
(`test/polling.mjs`), against Six-0 with its clock pinned mid-race and its legs
truncated to match:

| | data reads in 16s |
|---|---|
| live, tab visible | 3 |
| live, tab hidden | 0 |
| finished | 0 |
| returning to the tab | immediate |

Against the 100,000 requests/day free plan, at two requests a poll: 10s polling
bought about 139 tab-hours a day, and a 30 hour hundred miler with twenty
watchers is 300 tab-hours. The interval alone never fixed that. Not asking when
nobody is looking does.

### Move the site to Cloudflare Pages — *done 2026-09-10*
`HOSTING.md` has the runbook. Staged and inert: a second deploy workflow and a
`_headers` file that GitHub Pages ignores, so pushing it changes nothing until
a Pages project exists and DNS is pointed at it.

**Why it turned out to matter more than the push prototype.** A signed-out
spectator polls the static host directly, not the worker: `readRaceFile` only
uses the proxy when there is a session. So the one unbounded axis lands on
GitHub Pages, whose bandwidth limits are soft and whose terms discourage
high-traffic use. Cloudflare Pages documents no free-plan bandwidth limit; its
constraints are 500 builds a month, 20,000 files and 25 MiB an asset, against
this site's 134 files and 1.2 MB largest.

It also unlocks conditional requests, which this document has called "most of
the win for the least effort" since it was written and which have never been
possible on GitHub Pages.

**Both hosts run at once during the trial, and DNS is the switch.** GitHub
Pages keeps deploying, so a revert is a DNS change against a copy that is
current rather than stale.

**One thing found while writing it, worth doing separately:** every published
read appends `?_=` + `Date.now()`, which makes each poll a unique URL and
defeats ETag revalidation completely. Dropping that in favour of `no-cache`
plus an ETag is where the 304s actually come from. Kept out of the move so the
move stays like-for-like and a regression has one possible cause.

### Where the delay actually comes from today

Measured 2026-09-10, against a live test race, because "it feels slow" and "it
is slow for this reason" are different claims and only one of them can be
fixed.

A crew press reaching another **signed-in** page adds up like this:

| | |
|---|---|
| the write: worker to the GitHub contents API | roughly half a second to a second |
| the worker's shared read cache, `CACHE_TTL_S` | 0 to 3s, but only when the D1 mirror misses: `handleGet` goes to the mirror first and the cache sits on the git path behind it, so for a mirrored race this term is zero |
| the other page's next poll | 0 to 5s while the race is live |

which lands around three seconds on average, and that is what a crew board, a
racer page and a race page see of each other. Confirmed on the live site
2026-09-10: with the mirror answering, it is the commit round trip plus half a
poll interval and nothing else. It is the poll interval that dominates, which
is what the live push is for.

A **signed-out** page used to be a different chain and a much longer one. It
has no worker session, so it read the published file from the site, and that
file only changes when the site rebuilds. The deploys for this repo take **20
to 30 seconds** on GitHub Pages and 30 to 50 on Cloudflare Pages, on their own
timings. So a spectator on a share link was half a minute behind at best, and
no poll interval touched it. **Fixed 2026-09-10** by `/public`, below: a
spectator now reads the same mirror a signed-in reader does, written during the
commit. A share link and a crew board are on the same footing.

**The push does not make the first chain sub-second on its own.** It fires from
`publishChange` only after the commit comes back `ok`, so it removes the poll
wait and leaves the commit round trip. Genuinely under a second needs the write
to stop being a git commit, which is the storage move, not this.

### Live push over a websocket — *on 2026-09-10*
Written 2026-09-10. Code is in the repo and nothing is running it: the Durable
Object binding is commented out in `worker/wrangler.toml` and `hub.json` says
`live: false`. Two switches away from doing anything.

**The shape.** A Worker is stateless, so forty people watching one race hold
forty sockets on forty machines and the Worker handling the crew's press cannot
reach any of them. A Durable Object is the exception: one named instance,
unique worldwide. Named after the race, so every socket for that race meets in
the same place. `worker/src/race-hub.js`.

**Why it is nearly free**, from Cloudflare's own billing rules rather than a
guess: outgoing websocket messages are not charged, so the fan-out, which is
the entire point, costs nothing. Incoming are charged at 20:1 and a watcher
sends nothing at all. Hibernation lets the object be evicted while its sockets
stay open, and a race is quiet for forty minutes between aid stations. What is
billed is one request per connection and one per crew press.

**What it affords, on the free plan** (100,000 Worker requests/day, 100,000
Durable Object requests/day):

| | |
|---|---|
| polling today, 5s, paused when hidden | 69 watcher-hours a day. **Five people** through a 12 hour race, **two** through a hundred miler |
| push, at 3 reconnects per watcher per day | **~33,000 watchers a day**, whatever length they watch |

The number to notice is not the size, it is the shape: polling costs time
watched, push costs people. A hundred miler is thirty hours long, which is
what makes the first one hopeless.

An individual object has a soft limit of 1,000 requests per second, and the
docs put no cap on sockets per object. Instances per account are unlimited.

**What is still to do before it could ship:**

- **Private races.** The prototype is public only. A private race's watchers
  are its access list and checking that on a socket upgrade is its own piece
  of work. Until then unlisted races poll, which works.
- **A test against the real thing.** `worker/test/race-hub.mjs` drives the
  class with stand-ins for `WebSocketPair` and the hibernation API, which
  holds the fan-out properties but proves nothing about Cloudflare.
- **Whether the reconnect estimate survives a real race.** Three per watcher
  per day is a guess, and it is the only number the affordance above rests on.

**The poll stays underneath, always.** A socket can be killed by a captive
portal or a sleeping phone without saying so, and a spectator receiving nothing
cannot tell. Connected, the race page drops to a 60s poll rather than none.

### Spectator push / SMS alerts — *not built*
Notify on each aid arrival. Needs a delivery path (web push, or a provider
for SMS) and a subscription model for people without accounts.

### Weather at each aid, by ETA — *not built*
Forecast at each aid station for the time the runner is predicted to reach
it. Predicted mileage and ETA already exist; this is a forecast API plus
caching, and the honest failure mode is showing nothing rather than stale
weather.

### Multi-runner comparison view — *partly built*
The charts already draw every runner on shared axes and the dashboard
already stacks runner cards. What is missing is a view built for comparing
rather than one that happens to overlay.

### Racing without a crew — *evaluated 2026-09-28*

The Sangre de Cristo 100 was run self-crewed, logged from the racer page by
the runner and nobody else, and the race archived itself when it finished, so
what follows is read out of `races/000001-sangre-de-cristo-100/data.json`
rather than remembered. 35:41:15 from the first press, 16 legs.

**What held up, all the way to the finish:**

| | |
|---|---|
| Check in, check out | 32 presses of 32. Not one leg missed, including the last five, at 30+ hours. |
| One-tap items | 46 presses across 11 legs: salt pills, gels, the LMNT flask, ibuprofen, broth. |
| Photos | Used, and said to be one of the good parts. |

**What did not:** everything that had to be typed. Intake stopped entirely
after leg 11, 22:46 into the race, with 12:55 and five legs still to go. Not
just the typed part: the one-tap items stopped too, although they had been
pressed on every leg before it. Once the expensive half of logging was
abandoned, opening that part of the page at all went with it.

Fluid is where it broke first. Seven legs carry a fluid figure, and four of
those are exactly 17 oz, which is the LMNT flask's one-tap. What came out of
the bladder was typed in on three legs of eleven (35, 67 and a 75 folded into
leg 8's 92). The reason given is the right one: a bladder cannot be read
without taking it out of the pack, and nobody does that to fill in a form.
Aid-station food was the other half: a quarter of a quesadilla, three strips
of bacon, a slice of pizza have no preset and no numbers, so each one meant
estimating calories and sodium on a phone while eating it.

And the decision that ended it was a good one. With a stomach going wrong,
getting the right food in mattered more than recording it. The app should
never be the thing a runner has to choose against their own race, and here
it was.

**A problem the numbers hide.** From leg 12 on, the racer page's "per hour
so far" went on dividing a fixed intake by a growing clock, so for thirteen
hours it said the runner was falling further behind on everything. It cannot
tell not eating from not logging, and it says the first when the truth is the
second.

**What came of it, decided 2026-09-28.** Two of the five turned out to be
setup rather than code, two were built the same day, and one is the AI crew.

1. **Log the refill, not the drinking.** *Setup, nothing to build.* What a
   bladder gave up on a leg is what it takes to top it up at the next station,
   and the refill is the one moment the runner is looking at it anyway: that is
   how the Colony Creek figure was arrived at, "checked my bladder and had drank
   35oz". A few one-tap items do it with what exists, set up once by the runner
   or their crew: "Bladder refill, ¼" at a quarter of its capacity, "½", "¾",
   "full". A tap lands on the leg the runner is on, or the one just finished
   while standing in its aid station. So a skipped refill lumps two legs of
   drinking into the second one: the race total and the per-hour rate are
   right, and that one leg reads high while the one before reads dry.
2. **Aid-station food as items, with portions.** *Setup, nothing to build.*
   Nobody can know for sure what a station will have, and something unexpected
   gets eaten every time, so a shipped list would always be wrong somewhere.
   The runner makes items for what they expect, and the write-in below takes
   everything else.
3. **Say it now, sort it later.** *Built 2026-09-28.* A write-in box under the
   one-tap items with a Log button beside it, for anything without a chip:
   unexpected food, gear changes, a blister. Each entry is a line in the leg's
   notes with the time it was written, which the pit board, the race page and
   the printout already show. It goes through the same queue as a tap, so with
   no signal it is held on the phone and sent when there is some, and what is
   typed survives the page redrawing on a poll. Free, with no AI connected,
   which is who it is for.
4. **The AI as crew,** below. It reads those write-ins as they arrive, or when
   asked ("check my notes"), and turns them into numbers. Two jobs rather than
   one: answer live when there is signal, and turn the held lines into numbers
   when signal comes back.
5. **Say what was logged, not what was eaten.** *Built 2026-09-28.* Once a
   finished leg goes by with nothing on it after the last one that had
   something, the per-hour rate is taken over the legs up to that one and the
   racer page says "Logged through leg 11 (Venable 2). Nothing since, so the
   rate stops there." Logging anything again puts it back to the whole race.

Two changes to the racer page came out of the same review, also built that
day:

- **The one-tap items can be put in order,** by a handle on the left of each
  row on the settings page (drag it, or use the arrow keys on it), so the ones
  pressed most sit at the top of the racer page and the pit board. The order is
  kept beside the list, in `presetOrder`, and the list itself never moves: a
  leg counts an item under its position, so reordering the list would have
  handed every count already logged to whichever item took its place.
- **Photos moved above the items, and the check-in button stays at the bottom
  of the screen.** The list of items had grown long enough that reaching the
  photos meant scrolling through all of it, and the button only stayed put
  until its own place in the page scrolled by. It is now the last thing on the
  page, so it is pinned however far down the page has been scrolled or opened.

The race also found the racer-page clock bug, fixed the same day: the
screenshot sent from the finish reads 51:27:47, which is the time since the
start at the moment it was taken, not the 35:41:15 the runner actually ran.

### Your AI as crew — *shipped after the Hennepin 100, Pro (everyone during the beta)*

**Built 2026-10-03** on the working branch, alongside the race time zone, and
merged with it once the Hennepin 100 was over. Since 2026-10-07 it logs the
racer's unread write-ins before it answers anything. What was built, against the plan
below:

- **The credential** is a KV record, `aicrew:<token>`, naming one race and one
  racer, made from a new "AI as crew" section of Manage access by whoever can
  hand out access, and removed there. It lasts a week past the race's cutoff or
  a month, whichever is later. Crew see that an AI is on the race and for whom;
  only those who can hand out access see its link. It is on the roster, tagged
  AI.
- **The MCP server is the worker itself**, at `/mcp/<token>`: JSON-RPC over
  MCP's streamable HTTP, answered as plain JSON. The token in the path is the
  key, because a connector is set up by pasting one address. The logic is in
  `worker/src/ai-crew.js`, pure functions of config and data.
- **Tools:** `race_status` (where the racer is, the next station by name, its
  distance and cutoff on the race clock, intake against the plan, the one-tap
  items, unread notes), `log_intake`, `log_item`, `add_note`, `read_notes` and
  `mark_notes_read`. Intake, items and notes only, for that racer only. No
  splits.
- **Estimates** are kept per leg in `aiEst`, shown as "~480cal" on the race
  page and the report and as "~ estimate" on the pit board, and a number a
  person types there replaces the guess. A save that only adds a tapped item
  keeps it.
- **Notes** the racer typed with no signal ride along in `race_status` (the
  latest 20, as `notesToHandleFirst` with a `doFirst` hint), and the
  connector's instructions say to call it first on every message and log them
  before answering. So whatever the racer next says to their own AI, "how am I
  doing?" included, the write-ins get turned into numbers. SendOff never sends
  a note anywhere itself: the AI only sees them when the racer talks to it.
  Older ones come back through `read_notes`, and the ones handled are
  remembered per leg in `aiNoted`. Every line the AI writes says "AI crew:".
- **Pro** as planned: `aiCrew` in `PLANS`, checked against the race owner when
  a link is made and on every call.
- **The privacy page** has its own section, and the panel says what is shared
  beside the button and again in the confirmation.
- Not done: a cap on calls. Each call is a few reads and, for a write, one D1
  write; if an assistant turns out to poll, a per-link daily count is the next
  step.
- Tests: `worker/test/ai-crew.mjs`, `test/ai-crew-page.mjs`.

The plan, as written on 2026-09-28:

Raised 2026-09-28, after the Sangre de Cristo 100, from how the race was
actually logged. Racing it alone, the founder dictated each aid station to an
assistant in plain words ("Colony Creek, half a ham and cheese quesadilla,
drank 35 oz from the bladder") and got calories and sodium back. The assistant
could not put any of it into the race: it had no login and should not have
had one. So the numbers lived in a chat, the stops were labelled "Stop 2
(name?)" because the assistant could not see where the runner was, and the
logging stopped partway through. With a stomach going wrong, eating the right
thing mattered more than recording it, and the recording was the part a crew
is supposed to take off a runner's hands.

A racer with no crew is exactly who the app serves worst today, and a voice
they already carry is the crew member they have. So the AI is invited the way
a person is: from Manage access, as crew on one race, and taken off the same
way.

**What it needs, and what it should not get:**

- **A credential of its own, per race, revocable.** Never the runner's
  password. The share tokens are the pattern (a KV record naming one slug,
  checked on every call), but for writing rather than reading. It shows in
  the roster as what it is, so nobody mistakes it for a person.
- **Intake on legs first, and nothing else.** Fuel, fluid, notes and one-tap
  items onto the leg the runner is on. Not the course, not the roster, not
  visibility. Splits ("leaving Colony Creek now") are the obvious second step,
  and they want their own decision: a mistaken split moves every ETA a crew
  is driving to, and a mistaken 280 calories moves nothing.
- **The race's state, read back to it.** Which leg the runner is on, what the
  next station is called, what the plan says per hour and how far off it they
  are. That is what turns "Stop 2 (name?)" into the aid station's real name,
  and it is what lets it answer "am I behind on sodium", which is the
  question worth asking at mile sixty.
- **Estimates marked as estimates.** Half a quesadilla is roughly 280
  calories, not exactly. Store them flagged, show them with a "~", and let a
  number typed by a person win, the same rule the climb figures follow.

**The shape of it.** An MCP server in front of the worker, since that is how
an assistant is given tools now, speaking to the same /get and /commit paths
with the scoped credential. The worker changes are the credential and a
narrower write path for intake; the rest is already there.

**Before it ships, the privacy page.** Inviting an AI sends that race's data
to whoever runs the AI. That has to be said at the point of inviting it, not
only on a page nobody reads mid-race.

**Pro.** An `aiCrew` entitlement beside `privateRaces` in `PLANS`, checked
against the race owner the way the crew cap is. It also carries the cost:
every call is a worker request against the same daily allowance a race's
spectators draw on, and an assistant asked "how am I doing" every five
minutes for thirty hours is a lot of them.

**What it does not fix:** signal. The assistant needs a connection, just as
the pit board does, and a mountain course has long stretches without one.
The offline queue holds a press on the phone; nothing yet holds a sentence.
Item 3 of "Racing without a crew" above now does: the write-in holds a line
on the phone like a press, and this reads it when the signal comes back.

### Time-based races — *partly built 2026-10-14*

**Built.** A loop race can be scored by time (`cfg.format: 'timed'`): the
finish cutoff is when it ends, and there is no lap count. A loop course can
also be more than one loop (`course.loops`: name, distance, climb, laps in a
row), run in order and repeating, which is how "a 15-mile out-and-back six
times, then a 10-mile one once, so lap 7 lands on 100" is entered once.

- `Race.course.legCountFor(cfg, runner)` is the runner's own count in a timed
  race: what they have run plus the next lap, or what they ran once done.
  `legCount(cfg)` is only a ceiling there (999 laps).
- Done is `runner.stoppedAt` (the pit board's "Stopped" button, or the racer's
  own "Done for the race"; Undo last takes it back), or the race over with no
  lap under way. A lap under way at the horn counts once it is checked in.
- The race page shows laps and distance with no total, "Racing" rather than a
  pace, each lap cell saying which loop, and "At the end": the distance and
  whole laps the pace so far reaches by the horn. The racer screen says the
  time left in the race.
- The worker reads it through `worker/src/ai-crew.js`, held to the page's
  model by `worker/test/timed-race.mjs`. A timed finish posts the distance and
  laps, and its finish card shows them. Finishes are only announced within
  six hours of happening, which also let plain loop races be announced: they
  had counted as zero legs and never finished.

**Added the same day:** each loop can have aid stations and checkpoints of its
own (`course.loops[i].segments`), so laps of different loops can have
different numbers of legs; legs are numbered by walking the pattern
(`legsThroughLap`, `lapOfLeg`) rather than dividing by a fixed count, and a
leg says whether it ends a lap (`lapEnd`). Settings has a Loops section for
loop races: scored by laps or timed, the lap count, and each loop with its
distance, climb, laps in a row and stations. In a timed race a runner out of
time at an aid station partway round is not done until the lap ends, and one
who never started is not finished.

**Added 2026-10-14, later:** the setup wizard takes stations per loop as well,
in a card per loop once there is more than one; and each loop can have a
course file of its own (`loops[i].gpx`: Loop A's is the race's `course.gpx`,
the others `course-<id>.gpx`, the only other names the worker accepts). An
unlisted race keeps them all in private storage, they move with visibility and
go when the race is deleted. A loop removed takes its file with it: the worker
drops any loop course file a saved config stops naming (never course.gpx). The map draws every loop, the one a racer is on
(or about to start from the pit) lit and the rest dim, with each racer's dot on
their own loop and a chip per loop to pick the profile shown.

**Backyard rules, built 2026-11-13:** format `backyard`, with `backyard.intervalMin`
(60 unless set) and `backyard.autoStart` (on unless set). Lap n goes on bell
n - 1 and is due back by bell n; with automatic send-off a runner back in time
leaves on the bell without a press (worked out by `Race.backyard.view`, written
down by any open crew page or racer screen and by the worker's scheduled run).
A bell with no check-in splits the big button into back in time (the lap ends
on the bell, marked `noTime`, and the next goes on it) or out (`stoppedAt` is
the bell). With automatic send-off off, a bell nobody sent them off on splits
it into off on that bell or did not start. The winner is marked by hand
(`won`), because SendOff's roster is rarely the whole field. No send-off
reminder in a backyard. `test/backyard.mjs`, `worker/test/backyard.mjs`.

**Still to do:** a setting for whether the lap at the horn
counts; laps per hour as the pace.

#### As first written

Raised 2026-09-28, the day Obstacle course went on the discipline list. Every
race SendOff can hold today is a fixed distance: a set of aid stations, or a
loop run a known number of times. Some of the races most in need of a crew are
the other kind, where the clock is fixed and the distance is the result:

- **24-hour obstacle races,** World's Toughest Mudder being the one named: a
  lap of a few miles with obstacles, as many laps as you can in 24 hours, a
  pit at the end of every lap and a crew working it all night.
- **Backyard ultras:** 4.167 miles, started on the hour, every hour, until one
  runner is left. Whatever of the hour the lap did not use is time in the pit,
  and the crew's whole job is that gap.
- **Fixed-time track and loop races,** 6, 12, 24 hours, which are the same
  shape without the obstacles.

**Why it does not fit now.** A loop race has a `loopCount`, and everything
counts off it: `course.legCount` is laps times legs per lap, the racer page
decides "finished" by every leg being logged, and the ETAs project towards a
last lap that is known in advance. In a timed race the last lap is not known
until it happens. Setting a loop count of 99 would get it through the wizard
and then say "finished" never, or "on course" after the runner has stopped.

**What a time mode needs:**

- **A course with no end.** A lap, or a lap made of segments for a race with
  aid inside it, and a duration instead of a count. The number of laps is what
  the race produces, like a finish time is for a distance race.
- **Its own idea of finished.** A runner is done when they say they are
  stopping, when the clock runs out, or, for a backyard, when they fail to
  start a lap on the hour or finish it inside the hour. Each wants a button or
  a rule, not an inferred state: a crew member tapping "stopped" is the fact.
- **The clock that matters.** The racer page's big number is time elapsed.
  Here it wants time *left*: until the race ends, or for a backyard until the
  next bell, which is the number a runner sitting in a chair actually needs.
  The per-lap split and the lap count go beside it.
- **Backyard rules as their own shape,** not options on the 24-hour one:
  laps start on the hour whatever the runner is doing, a lap over the hour is
  out, and the leaderboard is laps completed with the last one standing
  marked as the winner, which may mean the one who completed one lap alone.
- **Whether the lap in progress counts at the horn.** Rules differ between
  events, so it is a setting rather than an assumption.
- **Pace in laps, not miles.** Laps per hour and the recent lap times, since
  nobody running a 5-mile loop all night thinks in minutes per mile. The fuel
  goals already work per hour, so those carry over as they are.

**It sits with the discipline, not in place of it.** Obstacle course, trail
run and track are what a race is; distance or time is how it is scored. A
24-hour obstacle race and a 24-hour track race are both time mode.

The pit board is the part that already fits: check in at the end of a lap,
check out at the start of the next, one-tap items, notes and photos, all
unchanged. What changes is everything that counts the race.

---

### Smaller race-day things — *built 2026-10-05 to 2026-10-14*
Each is in `FEATURES.md`, with its test.
- The course map and elevation profile at the foot of the pit board
  (2026-10-05), and a corrected time there taken as a day and a 12-hour time.
- How are you feeling: three faces in the racer's Undo bar after a press,
  kept on the leg and shown beside it (2026-10-07).
- Talk instead of type: a mic in the racer's write-in box, the browser's own
  speech-to-text, text scrolling along as it comes (2026-10-07).
- The projected finish as a clock time on the race's clock, with the margin
  under or over the cutoff (2026-10-07).
- The demo race at `/try`: the real racer, crew and race pages on a race that
  lives in the visitor's browser (2026-10-13).
- A name with each account invite, and an admin's own name for each account
  (2026-10-14).
- Install app in the menu (2026-10-14).

### A station gone by with no check-in — *built 2026-10-14*
A racer who leaves the phone at the pit for an out-and-back comes back to a
screen asking for the turnaround. Pressed, that was a leg out of an hour and
a half and a leg back of one second, and the race page said so. Now the Undo
bar after an arrival has "Skipped · check-in missed": the press becomes the
arrival at the next station, the one in between is marked missed, and the
stretch shows as one time. The split between the legs is an estimate from
distance and climb, so per-leg charts stay sane; the crew can replace it with
a real time from the pit board. The pit board has the same button for the
seconds after a check-in made from it, for a crew whose board was still
waiting on a station the runner had gone by.

## 2. Planning & history

### Load a course after the race is created — *built 2026-09-24*

Asked 2026-09-23 and checked the same day: there was no way to. The only file
input in the app was the wizard's (`setup.html:647`); `settings.html` did not
mention GPX at all. A race set up without a course, or one whose course turned
out to be the wrong file or last year's route, could not be given a new one
without being recreated, which for a race that has already been worked is not
an option.

Built as specified below, as **Course file** on the settings page. Two things
came out in the building that the spec had not asked about:

- **A megabyte is the limit, checked before the upload.** GitHub's contents
  API stops inlining a blob over that, and that is where a course lives for a
  public race. Past it the worker can write the file and can never read it
  back, and taking the race off the hub later cannot copy it out; both fail
  silently, so a size that would fail is refused at the file picker with the
  number and the usual cause, which is a timestamp on every point.
- **The line saying what the race has now is not re-read after a save.**
  course.gpx for a public race goes to git, which is not read-after-write
  consistent, so reading it back is how "Saved" gets followed by the old
  file's numbers. It says what was written instead.

The `finished` edge below was settled the way the note predicted: the lock
reads a new `Race.everyRunnerDone`, not `raceState`, so a race that blew its
cutoff with somebody still walking it in stays locked. `raceState` now calls
that same helper, which is where its runner test used to be inline.

Everything it needs is already here, which is what makes this small rather
than a feature:

| | |
|---|---|
| Reading the trace | `Race.gpx.parse`, `totalDistanceMi`, `totalElevation` |
| Per-segment climb | `Race.course.fillSegmentElevation` |
| Replacing a file | `gh.getFile` returns `{sha, content}`, `gh.putFile` takes that sha |
| Where it goes | `handleCommit` already routes it: git for a public race, R2 for a private one |

So it is a collapsed section on the settings page beside the others: a file
input, the wizard's own status line, and a Save. No worker change, which
means it ships with a Pages deploy.

**Both open questions were settled on 2026-09-23, and built to.**

*The climb comes across as a checkbox, ticked by the person uploading.* Not
automatic and not absent. The wizard re-derives at creation because there is
nothing to lose then; on a race that already exists those numbers may have
been typed in from the race's own website, and a published figure beats
arithmetic over a trace. `fillSegmentElevation` already refuses to overwrite
a number that is there, so the checkbox has to mean *recalculate*, clearing
what is stored first, rather than *fill in the gaps*. Say which it is on the
label, next to the box, and default it off: an upload that silently rewrote a
race director's published climbs would be the worse failure of the two.

*It locks while the race is being run, and only then.* The course drives the
map and the elevation profile a crew is reading at an aid station, and a
runner is somewhere on it. Refused outright rather than guarded by a
confirmation: there is no version of "are you sure" that makes swapping the
route under a runner a good idea, and a confirmation is a thing people press.

`raceState` already answers it, and the answer is one state and not two:

| `raceState` | upload |
|---|---|
| `upcoming` | yes, nobody is out there yet |
| `live` | **no** |
| `finished` | yes, for fixing the record afterwards |

`finished` is deliberate and was asked about on its own: nobody is on the
course, and a race whose route was recorded wrong is exactly the one somebody
wants to correct once they are home. Note that `raceState` calls a race
`finished` when every runner is done *or* the cutoff has passed, so a race
that blew its cutoff with somebody still out unlocks. That is the one edge
worth a second look when this is built, and the answer is probably to lean on
the runners rather than the clock. *(Built that way: the lock reads
`Race.everyRunnerDone`, which is the runner half on its own.)*

The section draws disabled with the reason rather than hidden, so somebody
looking for it at mile forty finds out why instead of wondering where it
went.

Related: **Race-to-race transfer** below lists `course.gpx` as same-race-only
material, and would want this same upload path rather than a second one.

### Race-to-race transfer — *not built*
Raised while building. Copy a setup from one race into another with options
on what comes across.

This is two jobs wearing one name, and they want different defaults:

- **Same race, next year.** The course is the point: segments, aid stations,
  drop bags, crew notes, the GPX. Nearly a clone, with splits and start time
  reset.
- **Different race, same runner.** The course is exactly what you do not
  want. Fueling metrics, shorthand, roster, units, cutoff shape.

Probably two starting points in the wizard, each with an override list,
rather than one flat checklist.

What can travel:

| | |
|---|---|
| Usually yes | `fuelMetrics`, `fuelPresets`, `units`, the roster, and each runner's `targets` / `phaseTargets` / `crewNotes` |
| Same race only | `course.segments`, `startAid`, `course.gpx`, per-aid cutoffs |
| **Never** | `createdBy`, `people`, `editors`, `viewers`, `teamCanInvite`, `visibility` |
| Obviously never | the splits, `startTime`, the name, the slug |

The never row is not a style note. Copying a roster of *people* would grant
access to a race they were never invited to. The worker already strips those
fields on a config write, so a careless implementation would be silently
stripped rather than leak, but the UI should not offer them at all.

**Decide before building:** half of this already has a mechanism. A runner's
goals, bands and notes live on their profile, and "Load their goals" already
pulls them into any race. For "same runner, new race" the fueling plan is
arguably solved. The new value is the race-level material: metrics,
shorthand, course, units, cutoffs. Worth not ending up with two paths to the
same outcome.

### Nutrition & gear playbooks — *partly built*
Per-runner goals, hour bands and crew notes exist and travel via profiles.
A named, reusable playbook that is not tied to one person does not.

### Racer profile page: stats and post-race results — *built 2026-09-30, private*

**Shipped.** `profile.html`, reached from Profile in the account menu, with the
name, crew notes and goals modal one button inside it. It shows totals (races,
finishes, miles, climb, time on course), personal bests per discipline family,
and a card per race with time, climb, time in aid stations and intake per hour
(saying so when the log stopped early). After a race the racer adds an official
time, which wins over the logged one everywhere including records, place
overall, by gender and by age group, a results link, a report and what they
would change; a DNF records where. Races from before SendOff are entered by
hand and count like any other. Races the account made or races on, with a racer
linked to nobody, are offered with an "I'm <name>" button, which is the same
config save the settings page makes.

A long list (9 races or more) gets a search box over name, place and
discipline, chips for discipline and outcome, and a year picker. Only choices
that narrow something are offered, the filter is kept in the address, and the
list draws 10 cards at a time behind a "Show 10 more" button. Totals and bests
always count every race (`test/profile-filters.mjs`).

The worker side is `GET /my-results` and `POST /my-results/save` and
`/delete`. Results live in KV under `results:<email>`, one document per
account. The page is sent only the account's own runner from each race: no
other racer, no address, no crew notes (`worker/test/my-results.mjs`).
`test/profile-page.mjs` drives it on the Sangre data. `privacy.html` says what
is kept.

**Not yet:** the public profile (the opt-in decided below), cross-race fuel
analysis beyond the per-race line, the hub filters it was meant to share chips
with, and a link from each card to that race's finish card.

---

*The plan, as written 2026-09-29:*
Asked for on 2026-09-29, after the Sangre de Cristo 100. This is the race
archive with a person at the top of it: one page per racer, their races
newest first, what they add up to, and the result of each one written down
properly once it is over.

Today a profile is a modal off the account menu holding a name, crew notes
and fuel targets, and nobody but the racer and their crew ever sees it. A
racer is a name on one race at a time. Nothing adds a season up.

**What the page shows**

- **Totals.** Races started, races finished, miles, climb, time on course.
  All of it from races already logged here, nothing typed twice.
- **Personal bests** by distance (50K, 50 mile, 100K, 100 mile), plus
  furthest, most climb and longest day. Finished races only: a DNF is a day
  worth keeping, not a record.
- **Every race**, as a card: name, date, distance, climb, finish time or how
  far they got, a link to the race page and the finish card.
- **What SendOff alone knows**, which is the reason to keep a history here
  rather than on a results site: calories and sodium per hour from the fuel
  log, time spent in aid stations, and how the second half compared with the
  first. Sangre came in at 35:41:15 with the intake log going quiet in the
  back half, and that is the kind of pattern a profile should make visible
  across races.

**Post-race results**

SendOff's clock is the racer's clock, which is not the official one. After a
race the racer can add:

- the **official finish time**, and it wins over the logged one wherever the
  two disagree,
- **place**: overall, gender, age group, and out of how many,
- a **link to the official results**,
- a **short race report** in their own words, and a line for what they would
  change next time, which feeds straight into the next race's setup,
- **DNF, and where**, stated plainly rather than left as a race that stops
  partway.

Also worth allowing: **a result for a race that was never tracked on
SendOff.** Name, date, distance, time, place. Without it a profile starts
empty for anybody who raced before they found this, and a history with the
best races missing is not a history. These count toward totals and records
but are marked as entered by hand.

**Already built**

`Race.archive` in `lib/race-core.js` does the arithmetic: `bucketFor`,
`resultFor`, `records` and `sort`. No page calls any of it.
`compute.loggedIntake` gives the fuel numbers. What is missing is the page,
the post-race form, the hand-entered result, and a link from the hub and the
account menu.

### Public racer profile — *built 2026-10-02*

**As built,** all eight decisions below as written. `/@name` and `/u/name`
are rewrites in `_redirects` to `profile.html`, which draws a read-only view
from the unauthenticated `GET /public-profile?u=` when it finds a username in
its path (or `?u=`). Settings live under `pub:<email>` and are changed with
`POST /public-profile-settings`; the profile page has the switch, the
address and search engine box, and on each race card Shown/Hidden, Report
and Fueling. The public answer is cached for 60 seconds and dropped from the
cache when the settings change. The private `/profile` sends `X-Robots-Tag:
noindex`; the public addresses carry a `noindex` the page removes only when
the racer ticked search engines. Tests: `worker/test/public-profile.mjs`,
`test/public-profile-page.mjs`. Left for later, as decided: a share image,
the Follow button, links from race pages to a racer's profile.

*The plan, as prepared:*

The private page above, made public by the racer's choice. It is what
"Follow a runner" in section 3 is waiting on, and usernames give it an
address. Nothing about the private page changes; the public one is a second,
narrower answer from the worker, built from the same data.

**The proposal, to settle before building:**

1. **Address:** `sendoff.run/@jason`, served as a rewrite to one page that
   asks the worker for that username. If Pages will not route a path that
   starts with `@`, `sendoff.run/u/jason` instead. Needs a username; without
   one there is nothing to put in the address.
2. **Off until switched on**, by one switch on the profile page, with a "See
   it as others do" preview beside it. Switching it off takes it down at once.
3. **What shows:** name, @username, totals, personal bests by discipline, and
   one card per race with date, distance, climb, finish time or how far they
   got, place, and the official results link.
4. **What does not, unless the racer says so per race:** the race report and
   "what I'd change", and the fuel numbers (calories, sodium, fluid per hour),
   which are close enough to health information to be opt-in.
5. **Which races:** listed public races and races entered by hand. Never a
   private race, not even as a count, and not an unlisted one: totals on the
   public page are worked out from what it shows, so they can be smaller than
   the private page's, and the private page says so. Any race can be hidden
   from the public page one at a time.
6. **Search engines:** kept out (`noindex`) unless the racer ticks "Let search
   engines show my profile".
7. **Served by** an unauthenticated `GET /public-profile/<username>` that
   returns only the public fields above, cached briefly, and a 404 that reads
   the same for "no such username" and "not public" so the address cannot be
   used to test whether an account exists.
8. **Later, not in the first version:** a share card image for the profile,
   the Follow button, and a link from each race page's racer to their
   profile.

`privacy.html` changes with it: what a public profile shows, that it is off
by default, and how to take it down.

**Decided 2026-09-29**, all four as written:

- **Public or not.** The profile becomes a public identity for a racer, which
  "Follow a runner" in section 3 is waiting on. The default should be
  private, with the racer choosing to make it public, and a private race
  never shows on a public profile even as a count.
- **Records by discipline.** The buckets are running distances. A 100 mile
  paddle next to a 100 mile run is a meaningless personal best. Each activity
  already has a `family` for exactly this (foot, obstacle, bike, paddle, and
  so on) and nothing reads it yet. Records group by family first.
- **Whose race it is.** `resultFor` finds the racer by the email on the
  runner record. A race whose runner was never linked to an account shows up
  nowhere. Existing races, Sangre included, need checking for that link
  before the first profile has anything in it.
- **Free or paid.** Per "Every race, forever", the page, the race list and
  the results are free and stay free. If anything here is ever sold it is
  the deeper analysis, comparison across races and trends, never the history
  itself.

The pricing draft capped the free tier at the last three races. **That is
withdrawn**; see "Every race, forever" above.

### Data export, CSV / JSON / GPX — *not built*
No export UI. The underlying files are JSON in a repo, which is not the same
as a feature.

---

## 3. Social & spectator

Not in the pricing draft at all. Raised as a question, and worth its own
section because the answer changes where it sits: **social is a growth
feature, not a revenue one.** Paywalling it defeats the point of it. It
belongs in free, funded by the tiers above.

One reframe shapes most of it. **The runner is running.** They are not
reading a comment wall at mile 80, and a phone that buzzes on a ridge is a
liability. So the destination for anything a spectator sends is the *crew*,
at an aid station, to be read out loud. That is a better product than a
comment feed, and it is also the cheaper one to moderate.

### Cheer button — *not built*
One tap, no typing, no moderation surface. The pit board shows a count the
crew can hand over as a sentence: "forty people cheered while you were on
that climb." The smallest possible version of this whole section, and
probably the one with the best ratio of warmth to work.

### Messages for the next aid station — *not built*
A spectator writes a line; it queues; the pit board shows it when the runner
is in the aid station, and a crew member reads it out. Never pushed to the
runner's own screen. The racer screen stays one button.

### Usernames — *built 2026-10-02*
A unique handle on each account's profile, like `@jason`. It is not a way to
sign in, which stays email and password, Google or Facebook. It is a way to
name a person who is not in the room: to find them, to add them to a race,
and, next, to follow them.

**As built.** 3 to 20 letters, numbers, underscores and full stops, unique
whatever the capitals and shown as typed. Optional: the profile page offers
it once, and "Not now" folds the offer to a line. The first pick can be
changed straight away; after that, one change per 30 days. A name given up,
or left behind by a deleted account, is held back from everyone else for 30
days. Names like admin, support and sendoff are kept back for good.

**Finding people.** Signed in only, by the start of a username, up to ten
results, 120 searches an hour per account. A result is a username and a
display name and never an address. "Let people find me by username" is on
unless turned off; off, nobody finds or adds you by it.

**Adding by username.** The access panel's add box takes an email or an
@username, offers matches as you type, and adds a findable account only, 20
a day per account. **The roster still shows email addresses** to the people
who run a race, as it always has for everyone on it, so adding somebody by
username lets the race's runners see their address. `privacy.html` says so.
Showing usernames in place of addresses in rosters is the follow-up that
closes it: it touches every place a roster travels (the access list, the
config handed to crew, the runner picker), which is why it was not folded in.

KV keys: `handle:<email>` for the account's own record, `uname:<lower>` for
the index, a held name being `{ held, by }` with a 30-day expiry. Tests:
`worker/test/usernames.mjs`, `test/username-page.mjs`.

### Follow a runner — *not built*
Person-level rather than race-level: their next race appears in your feed,
and you are told when it starts. Needs something that does not exist yet, a
public identity for a runner, since a runner today is a name on one race.
Pairs with the account link already built for racer mode, and with the racer
profile page in section 2, which is that public identity.

### Follow a race — *not built*
The same, for an event rather than a person. Cheap once following exists.

### Crew updates from the aid station — *built, as photos on a leg*
Shipped inverted from how this was written. It said a line of text and
optionally a photo; what exists is a photo and optionally a line of text,
attached to a leg of the course rather than posted to a timeline.

Attaching to the leg is the part worth keeping. The leg is already the spine
of the charts, the print report and the finish card, so a photo on leg 7 sits
next to that leg's split, pace and climb for nothing, and the timeline this
entry wanted comes out of it derived rather than stored: "view all" walks the
legs in order, which is the order the race happened in.

The leg of the course, not one runner's leg. An aid station, or two of your
runners standing together, is not any one person's; `runner_id` is an optional
tag for when a photo really is of somebody. A single-runner race hides that
difference until the first time somebody crews two people.

Three things that decided the shape:

- **R2, served off a bucket hostname, not through the worker.** R2 bills no
  egress and a photo never changes once written, so it caches at the edge
  forever. Two hundred spectators opening a race with twenty photos is four
  thousand requests, against a hundred thousand a day for everything, if those
  reads go through the worker. `MEDIA_BASE_URL` is the difference; without it
  reads fall back through `/media-file`, which works and is the thing to move
  off.
- **Resized on the phone before it leaves.** 1600px long edge, which is a
  tenth of the original. That is a tenth of the spectator's mobile data, and it
  is also what makes the queue below tractable.
- **The re-encode is the EXIF stripping.** A photo of a runner at an aid
  station carries that person's exact coordinates until something takes them
  off. A canvas knows nothing about the metadata of the image drawn onto it,
  so the resize removes it. That is a privacy property living inside an
  optimisation, which is a fragile place for one, so `test/media.mjs` asserts
  it directly against a file that really has a GPS tag in it.

The queue is IndexedDB rather than the localStorage one everything else uses.
That one holds about five megabytes of string, a phone photo is three to five
on its own, base64 adds a third, and `queue.save` swallows its quota error: a
photo pushed through it would fail silently and a crew member would believe it
was saved. The person taking the photograph is standing at an aid station with
no signal, so this is the normal path and not the edge case.

Still open: only the crew can upload, which is what keeps this out of the
moderation problem named below. Nothing resizes server-side, so an upload
larger than 3MB is refused rather than shrunk. And the photos of an unlisted
race are exactly as unsealed as the rest of it, which is the same bargain
already made for splits and worth deciding separately for pictures of people.

### Finish card — *built*
Shipped. Drawn on the finisher's own device in four shapes (4:5, 1:1, 4:3,
16:9), with the course profile as the hero and the splits marked on it, and a
toggle for each part so a finisher chooses what goes on it. Nothing is
uploaded, so it works at a finish line with no signal. See `FEATURES.md`.

One thing deliberately left: the image is not used as the race page's own
preview when a link is shared, which would need something to render it
server-side.

### What this costs, honestly
Three costs the rest of the roadmap does not have:

- **Moderation.** The moment a stranger can send words that reach a runner,
  you own that problem. Mitigations are in the design above: messages go to
  the crew rather than the runner, the crew can hide a sender, and cheers
  carry no text at all. Approved-followers-only should be the default.
- **Privacy.** Following implies people are findable. Races are public by
  URL today, but *people* are not indexed. Being discoverable has to be
  opt-in, and a runner who does not want it must not be listed anywhere.
- **Running cost.** Social is the classic thing that sounds free and is the
  most expensive to operate: storage, spam, abuse reports, notification
  volume. It is also the one part of this roadmap that cannot be a static
  file in a repository.

### Where it goes in the order
Moved to the front on 2026-10-02 (cheers and messages; following comes after
usernames). This used to say after billing, because it needed two things that
did not exist: an identity for people without accounts, and a delivery path.
The delivery path exists now: the live connection that pushes photos and
splits to every open page. A cheer needs no identity at all. A message needs
only a name typed with it, and the crew, who read it before anyone hears it,
are the moderation. The finish card is done and needed neither.

## 4. Access & branding

### Custom accent + logo — *not built*
The theme is already token-driven (`lib/race-theme.css`), so the mechanism
exists; per-race overrides and an editor do not.

### Custom domain — *not built*
Organizer tier. Interacts with GitHub Pages hosting, so worth a hard look at
feasibility before promising it.

### Role-based permissions — *built, and mispriced*
Crew / racer / pacer / viewer ship to everyone today. The matrix puts this at
Club and above. Either the matrix moves or the feature gets gated, and gating
something already shipped is the worse of the two.

---

## 5. Organizer tooling

None of this is built. It is also where the pricing plan says the revenue is,
which is worth sitting with: the whole tier is greenfield.

- Bulk roster import (UltraSignup, RunSignup, RaceRoster)
- Chip / RFID timing integration
- Volunteer aid-station app
- Live leaderboard + public results
- Cutoff enforcement + DNF workflow
- Subscribe-by-bib for spectators
- Sponsor placements + embeddable widgets
- Field pacing & throughput analytics
- Official event page

---

## 6. Enterprise

Custom-priced, and every item is unbuilt. Not worth detailing until one real
customer asks.

REST API + webhooks · white-label · SSO / SAML · audit logs · data retention
and residency · SLA and onboarding · multi-event season licensing · priority
support · custom integrations

---

## Build order

The graphic and the reasoning behind the sequence:
<https://claude.ai/code/artifact/17f16a84-4c49-4299-b5fd-fe31d2a7651b>

In short:

0. **Where the data lives** goes first, and not for tidiness. Every press is a
   commit and every commit is a Pages build, against a soft limit of ten an
   hour, so a crew working a busy aid station throttles the site and the copy
   spectators read stops moving. That is not a ceiling somewhere out in the
   future, it is race one. Only the part that stops a press being a commit is
   urgent; the rest of the move can follow at its own pace. Everything below is
   also a week of porting later for every week it is built on the current
   design.
1. **Ship the season you are in.** Race-to-race transfer and the goal-time
   planner are the two things that make a second race easier than the first.
   Both are small, both are self-contained, and neither needs billing.
2. **Then billing**, because everything else in the matrix is behind it, and
   because the free-tier caps need to exist before they can be enforced.
3. **Then the Pro features that justify the price**: alerts, export, weather,
   archive.
4. **Social alongside the alerts**, since they need the same two missing
   pieces. It sits in free on purpose: it is what brings people in, not what
   they pay for. The cheer button and the finish card need none of that
   plumbing and can come whenever.
5. **Then Club**, which is mostly a data-model change (an org above a race).
6. **Organizer last and deliberately**, as its own project rather than a
   drip. It is the largest surface in the plan and the one with a real
   external dependency in timing hardware.

The one ordering trap is the four features already shipped free. See the
promise at the top: the answer is to say so plainly and to let everyone
using them now keep them.

**Amended 2026-09-08.** Item 0 is done as far as it needs to be before the
race, and the reason it was urgent turned out to be answered more cheaply
elsewhere: see "What happened" above. The near-term order now lives in
**Next: the order to build in** at the top of this file, which is the one to
read first. This section is the shape of the year; that one is the shape of
the next month.
