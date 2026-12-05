# Marketing images

What the landing page at the site root shows. Nothing here is used by the app.

## The screenshots

`shot-pit.png` and `shot-race.png` are captured from the real app, not drawn.
Regenerate them with:

    npm run shots

That starts `test/harness.mjs`, drives a real Chromium at phone size, and
writes both files. Two things about how it does it are deliberate:

- **The race is `six-0-trail-marathon`.** Real, finished, public, and the
  founder's own, so no other person's name ends up on a marketing page.
- **The crew shot is replayed mid-race.** The pit board's whole point is the
  one big button you press with your hands full, and a finished race does not
  show it, so the clock is pinned to 14:15Z and that race's own logged legs are
  truncated to the ones that had happened by then. Nothing is invented: it is
  this race's data, shown at the moment it was true.

Both are quantised to a 256 colour palette afterwards, which costs nothing
visible on a flat dark interface and saves about two thirds of the bytes.
Resizing them instead makes them *larger*, because resampling adds noise.

## `founder.jpg`

Jason on a trail, 751 x 751. Re-encoded on the way in, which strips every
metadata block: a trail selfie is exactly the kind of photograph that carries
GPS, and this one is in a public repository. The source had no GPS block and
the committed file has no EXIF at all. Check that again for any replacement.

It renders at 300px, capped to 72vw so it never outgrows a narrow phone, which
is about 2.5x density on this file. Square is the shape to use: it fills the
circle exactly and only the corners are clipped, so anything near the centre is
safe, and a photograph with a scene in it survives at that size in a way a
headshot does not need to.

If a replacement is not square, `object-position: center 38%` biases the crop
upward, toward a face rather than a chest.

If the file is ever missing, the page falls back to a monogram rather than a
broken image, so it degrades to something that looks intentional.

## `phone-pit.jpg` and `phone-race.jpg`

What the landing page shows beside its two features: Jason's own phone at the
Sangre de Cristo 100, photographed the evening before the race with the screen
off (`blank/phone-hand.jpg`, `blank/phone-rocks.jpg`), with `shot-pit.png` and
`shot-race.png` put onto the glass by `tools/phone-composite.py`. `npm run
shots` runs it after every capture, so the photos never show an older app than
the screenshots do. It needs Pillow, numpy and scipy; point `SHOTS_PYTHON` at
an interpreter that has them if the system one does not.

The screenshots are 390x952, the shape of that phone's screen. The screen
corners for each blank photo were set by hand in a drag-the-corners editor
(an Artifact) and are kept in the script; another blank photo needs its own. The blanks came through with no EXIF, and
nothing written here has any.

## `phones/`

Spares for later (posts, slides, the stores), not used on the site: eight
more of the Sangre blank-screen photos (`blank/phone-*.jpg`) with app screens
on them, uncropped, rebuilt by `npm run shots` with the rest:

- `trunk-race-live.jpg`: wide, the phone against a big weathered trunk, sky and pines; race page mid-race
- `weathered-wood-charts.jpg`: close on weathered wood; the charts
- `snag-crew.jpg`: on a snag, pines and sky blurred behind; the crew page
- `log-map.jpg`: close on a log; the course map with the live dot and elevation profile
- `log-race.jpg`: wider, the phone on a log among pines; race page, finished
- `hand-clouds-racer.jpg`: in hand, clouds on the glass; the racer's page mid-race
- `hand-pines-crew.jpg`: in hand, pines behind; the crew page
- `hand-racer.jpg`: the landing page's hand photo with the racer's page instead

Screens: `shot-race-live.png` is the race page replayed mid-race,
`shot-map.png` the same page scrolled to the course map, `shot-racer.png`
the racer's own page mid-race (race clock, next aid station, live fuel
gauges), `shot-charts.png` the charts page.

## `hero-sangre.jpg`

The landing page's hero: a photo Jason uploaded to the Sangre de Cristo 100's
photo strip, downloaded from `media.sendoff.run`, cropped to 4:5 and re-encoded
with no metadata.

Not from `brand/social/photos/rio-del-lago-runner*.jpg`: despite the name,
those are not from Rio del Lago.

## Versions

The landing page asks for every picture here with `?v=<hash>`, written by
`node tools/stamp-assets.mjs`, because `/brand/*` may be cached for a day.
Run it after replacing any of them.
