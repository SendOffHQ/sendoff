---
version: alpha
name: SendOff
description: >-
  Live crew tracking for ultramarathons. A dark race-timing board read on a phone at an aid
  station, the racer's own one-thumb screen, and a public race page for everybody at home.
colors:
  primary: "#0FB8BF"          # the signal: brand, current, live. The one saturated brand colour.
  primary-hover: "#22D3DA"
  on-primary: "#04181A"       # text on a filled primary, 7.5:1
  background: "#0A0F14"       # the void: page ground
  surface: "#121820"          # raised: fields, buttons, menus
  surface-card: "#182029"     # cards, panels, tiles
  border: "#253340"
  border-strong: "#33454F"    # field and button outlines
  text: "#F0ECE3"             # ink, the wordmark's letters as drawn
  text-dim: "#B6C2C9"         # secondary copy
  text-muted: "#90A2AD"       # labels and meta; 4.5:1 on every card and the highlighted row
  on-pace: "#6EE7A8"          # on pace, leg done clean, saved
  tight: "#FFB07A"            # tight against a cutoff, warnings
  cutoff: "#FF7377"           # cutoff blown, off pace, errors, delete
  low-emphasis: "#8AA9D0"     # upcoming legs, finished, viewer, checkpoint
  upcoming: "#B794FF"         # an upcoming race on the hub, the one state meant to stand out there
  on-upcoming: "#120A24"      # text on a filled upcoming, 7.9:1
  signal-on-light: "#0A8B92"  # the signal on cream, white and paper
  cream: "#F5F2EA"            # light ground: print, marketing, partner pages
  beam: "#5EFDF6"             # glow only, never behind text (1.2:1 on white)
typography:
  display:
    fontFamily: Barlow Condensed
    fontSize: 44px            # 32px on a phone
    fontWeight: 800
    lineHeight: 1
    letterSpacing: -0.025em
  display-accent:
    fontFamily: Barlow Condensed
    fontSize: 44px
    fontWeight: 600           # italic, in primary: the last word of a race name
  body:
    fontFamily: IBM Plex Sans
    fontSize: 16px
    lineHeight: 1.5
  label-caps:
    fontFamily: IBM Plex Sans
    fontSize: 11px            # uppercase, section labels only; the smallest size on any screen
    fontWeight: 600
    letterSpacing: 0.08em
  data-lg:
    fontFamily: IBM Plex Sans
    fontSize: 20px
    fontWeight: 700
    fontVariantNumeric: tabular-nums
  data-sm:
    fontFamily: IBM Plex Sans
    fontSize: 12px
    fontVariantNumeric: tabular-nums
  button:
    fontFamily: IBM Plex Sans
    fontSize: 14px            # sentence case
    fontWeight: 600
  field:
    fontFamily: IBM Plex Sans
    fontSize: 13px            # 16px on a touch screen, always
rounded:
  xs: 6px                     # tags, chips, badges
  sm: 10px                    # buttons, fields, banners
  md: 14px                    # cards, panels, dialogs
  full: 999px
spacing:
  page-x: 40px
  page-x-phone: 16px
  page-top: 32px
  page-top-phone: 20px
  section: 32px
  card-pad: 16px
  stat-pad: 14px
  gap: 10px
components:
  button:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.text}"
    typography: "{typography.button}"
    rounded: "{rounded.sm}"
    padding: 10px 14px
  button-primary:
    backgroundColor: "{colors.primary}"
    textColor: "{colors.on-primary}"
    typography: "{typography.button}"
    rounded: "{rounded.sm}"
  button-primary-hover:
    backgroundColor: "{colors.primary-hover}"
    textColor: "{colors.on-primary}"
  button-saved:
    backgroundColor: "{colors.on-pace}"
    textColor: "#07231A"
  button-danger:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.cutoff}"
  field:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.text}"
    typography: "{typography.field}"
    rounded: "{rounded.sm}"
    padding: 10px 12px
  card:
    backgroundColor: "{colors.surface-card}"
    textColor: "{colors.text}"
    rounded: "{rounded.md}"
    padding: "{spacing.card-pad}"
  stat-label:
    backgroundColor: "{colors.surface-card}"
    textColor: "{colors.text-muted}"
    typography: "{typography.label-caps}"
  stat-value:
    backgroundColor: "{colors.surface-card}"
    textColor: "{colors.text}"
    typography: "{typography.data-lg}"
  stat-sub:
    backgroundColor: "{colors.surface-card}"
    textColor: "{colors.text-dim}"
    typography: "{typography.data-sm}"
  tag-on-pace:
    backgroundColor: "{colors.surface-card}"
    textColor: "{colors.on-pace}"
    typography: "{typography.label-caps}"
    rounded: "{rounded.xs}"
  tag-tight:
    backgroundColor: "{colors.surface-card}"
    textColor: "{colors.tight}"
    typography: "{typography.label-caps}"
    rounded: "{rounded.xs}"
  tag-cutoff:
    backgroundColor: "{colors.surface-card}"
    textColor: "{colors.cutoff}"
    typography: "{typography.label-caps}"
    rounded: "{rounded.xs}"
  tag-low:
    backgroundColor: "{colors.surface-card}"
    textColor: "{colors.low-emphasis}"
    typography: "{typography.label-caps}"
    rounded: "{rounded.xs}"
  beta-badge:
    backgroundColor: "{colors.background}"
    textColor: "{colors.primary}"
    typography: "{typography.label-caps}"
    rounded: "{rounded.xs}"
---

# SendOff design

How SendOff looks and why, for anybody (person or agent) changing a page. The values above
are the brand's; `brand/tokens.css` is where they are kept, `lib/race-theme.css` carries the
app's copy in `:root`, and this file says how to use them. Change a value in all three, then
run `node tools/stamp-assets.mjs` so browsers fetch the new stylesheet.

## Overview

SendOff is read in hard conditions: a crew member at an aid station at 3am, or in full sun,
tired, one hand full, on poor signal; a racer glancing at their own screen mid-stride; family
at home following the race page. Everything serves reading a number fast and pressing the right
button once.

The look is a race-timing board, drawn by a person rather than a template. A near-black ground
(or a warm light one, by choice), condensed display type for race names, one plain sans for
everything else with digits all the same width, and one teal signal. The pace colours
(green, warm, red) are the only other saturated colours, because they are the things that change
during a race and the eye should go straight to them.

These are deliberate and they stay:

- **The race name's last word in italic teal.** One accent word, on purpose, and only on race
  names.
- **Small capitals for section labels, and nowhere else.** A label over a section or a figure
  ("RACE TIME", "PER HOUR SO FAR") is small caps; buttons, tags, badges, values and copy are
  sentence case.

What changed on 2026-12-04, and why: the board used JetBrains Mono, uppercase and tracked, for
every label, button and figure, all-caps condensed titles, thin outlined boxes with 3 to 6px
corners and 11px text throughout. Put next to a product drawn by a designer, that combination is
what read as generated: a terminal look on every element. Numbers and labels moved to IBM Plex
Sans with tabular figures (so times still line up), caps kept to section labels, corners grew,
cards part from the ground by shade, and buttons grew to 14px.
- **One signal hue.** Teal marks brand, current and live. Nothing else is teal.

## Colors

- **Primary (#0FB8BF)**, the signal: the live leg, links, the one filled action in a region, the
  beta badge, focus rings (as a 3px glow at 18%). 7.9:1 on the ground. On cream, white or paper
  use **signal-on-light (#0A8B92)** instead; the dark-ground teal is too pale there.
- **Grounds step up in tone**, never with shadows: background (#0A0F14), surface (#121820) for
  fields and buttons, surface-card (#182029) for cards and tiles. The body's faint teal radial
  glow and the fade on a racer card's top bar are the only gradients.
- **Ink.** Text (#F0ECE3) for anything that matters; text-dim (#B6C2C9) for secondary copy;
  text-muted (#90A2AD) for labels and meta. text-muted is the floor: it holds 4.5:1 on every
  card and on the highlighted current-leg row. Nothing that is read goes fainter.
- **Pace means pace.** on-pace (#6EE7A8) for on pace, a clean leg, a saved button; tight
  (#FFB07A) for close to a cutoff and warnings; cutoff (#FF7377) for over a cutoff, off pace,
  errors and destructive actions; low-emphasis (#8AA9D0) for upcoming, finished, viewer and
  checkpoint states. Never use these for decoration, or the board stops meaning anything.
- **Upcoming races on the hub are violet (#B794FF)**, and loud on purpose (asked for on
  2026-11-17): a solid 4px bar across the card's top, a violet edge, and a filled Upcoming chip
  with on-upcoming (#120A24) ink. Violet because every other saturated colour already means
  something. It is for that card only; upcoming legs and stations elsewhere stay low-emphasis.
  A **live** race's card stays louder still: a 6px solid green bar, a full green edge, a flat 7%
  green tint over the card (text-muted holds 5.3:1 on it) and a filled Live chip in dark ink
  with its pulsing dot.
- **Dropped is not a pace.** A racer who is out of a race reads Dropped in text-dim: not a pace
  colour, because nothing is being measured any more, and not teal, because nothing is live.
- **Beam (#5EFDF6)** is a glow only. Never a surface, never behind text.
- The racer screen's recording microphone keeps the older, deeper red (#E5484D) as a fill, so
  its white icon stays readable; every other red is #FF7377.
- `color-scheme: dark` is set on the root, so date pickers, spinners, scrollbars and autofill
  are drawn dark. Print switches it back to light.

### Light mode

Dark is the default and the brand. Light (2026-12-04) is a choice in the menu (Theme: Dark,
Light, Auto), saved per device, for full sun at an aid station and anybody who prefers it; Auto
follows the phone. `Race.theme` sets `data-theme` on the root, and a one-line script in every
page's `<head>` sets it before anything is drawn. The light values are a second set of the same
tokens in `lib/race-theme.css`, so a page that uses the tokens needs nothing else:

| Token | Dark | Light |
|---|---|---|
| background / elevated / card | #0A0F14 / #121820 / #182029 | #F4F1EA / #FBFAF6 / #FFFFFF |
| text / dim / muted | #F0ECE3 / #B6C2C9 / #90A2AD | #121A1F / #3A4750 / #56656E |
| signal (accent) | #0FB8BF, dark ink on a fill | #056066, white on a fill |
| on pace / tight / cutoff | #6EE7A8 / #FFB07A / #FF7377 | #13703F / #9A4A00 / #B5262C |
| low-emphasis / upcoming | #8AA9D0 / #B794FF | #3B5D86 / #6A3FC7 |

The pace colours are the same hues, deeper: the dark set's are pale on purpose and wash out on
white. The light signal is deeper than the brand's signal-on-light (#0A8B92) because it is used
for small text and on teal tints, where #0A8B92 falls under 4.5:1; the logo keeps the brand
teal. Every ink holds 4.5:1 on every light ground, as in dark, and `test/legibility.mjs --light`
checks it. Tints are written `color-mix(in srgb, var(--accent) 12%, transparent)`, never a fixed
`rgba()` of the dark colour, so they follow the theme. The map's tiles switch with it (Esri's
light grey canvas); the corner glows are dark-only.

## Typography

Three faces, each with one job:

| Face | Job |
|---|---|
| Barlow Condensed | Race names and page titles. 800 for the title, 600 italic for the accent word. |
| IBM Plex Sans | Body copy: explanations, tutorials, notes, feedback. |
| IBM Plex Sans | Also every figure, label and button: times, distances, stats, tags, fields. `font-variant-numeric: tabular-nums` is on the body, so digits keep their width everywhere. Section labels are 11px 600 uppercase at 0.08em; buttons 14px 600 and tags 12px 600, sentence case. Pages use `var(--font-data)`. |

Sizes:

- **Nothing on screen under 11px**, at the size it is drawn. That includes chart labels: a
  chart drawn on a fixed 1000-wide canvas and shrunk to a phone takes its labels down to 4px,
  so charts and the elevation profile are drawn at the width they are shown at
  (`Race.charts.lineChart`, `lib/course-view.js`) and redraw when it changes.
- Section labels 11px, tracked 0.08em. Tags 12px. Buttons 14px. Data sublines 12px. Stat values
  20px. Body 15px to 16px.
  Titles 44px, 32px on a phone.
- **Fields are 16px on any touch screen**, whatever a page sets for a laptop. A phone zooms the
  page into any field under 16px when it is tapped. This is set once in `race-theme.css` under
  `@media (pointer: coarse)`; a field meant to be larger than 16px says so with its own
  `!important` rule (the crew page's time field).
- Figures that tick (clocks, elapsed time) keep their width through tabular figures, set once on
  the body; there is no monospace face any more.

## Layout

- **The phone comes first.** 390px wide is the size every page is checked at. No sideways
  scrolling. One column on a phone; grids of stats are two across.
- Page padding 32px by 40px on a laptop, 20px by 16px on a phone. Sections 32px apart.
- Every race page opens the same way: the wordmark, the beta badge and the page's name in a
  small caps row; the race name as the title; where the race is underneath.
- **Tap targets.** The crew page's and racer screen's main actions (check in, arrived, save) are
  big, full-width buttons, and must stay that way. Aim for 44px on anything tapped at an aid
  station; the shared `.btn` is about 36px today, which is a known gap.
- **Nothing pressable comes up under a thumb that has just pressed.** After a press on the
  racer screen the big button becomes a receipt (what was pressed, and when) on the same spot,
  and nothing there can be pressed. Undo, the faces and Skipped stack above it, Skipped
  furthest, and for 0.7 seconds after the press none of them answer. A double tap must never
  be read as a second decision (`test/skip-station.mjs`).
- **Ending a racer's race takes two taps, not a dialog,** on the racer screen and the crew page
  alike. Out, stop, drop out and won: the first tap arms the button (on the crew page, that
  racer's alone), which turns red and says what the second tap will do; a
  second tap within eight seconds does it, and one in the first 0.7 seconds is ignored as a
  bounce (`test/backyard.mjs`, `test/review-crew.mjs`).
- **When the board cannot know, the button asks.** In a backyard a bell that rings with no
  check-in splits the big button in two, the answer that keeps the racer in on the left in its
  own colour and the one that puts them out on the right in red. Neither is pressed for the crew.
- **Pinch zoom is never switched off.** No `user-scalable=no`, no `maximum-scale=1`.
- Pages work offline from the cache and say when they last updated. A screen that may be stale
  says so in words, not only with a colour.

### The landing page

The site root (`index.html`) sells the product, so it gets things the app never does, and only
these:

- **Real photographs, never stock.** The hero is words only; the photographs are Jason's own
  phone at Sangre in the two features, and his trail selfie in the founder section. Caption only what is known. Strip every photo's metadata before it is committed (see
  `brand/marketing/README.md`), and use only photos of Jason, or of people who have said yes.
- **The app's own screens on a real phone**: `npm run shots` captures them and puts them onto Jason's
  phone in photos from Sangre (`tools/phone-composite.py`). No drawn device frames.
- **Text and picture side by side, alternating**, rather than one centred column split by hairlines.
- **The elevation line from the wordmark**, drawn across the page as the break between parts. It is
  our texture. No contour lines, no map grain: those belong to other products.
- Headlines in the condensed face, **in sentence case**, two lines of different weight rather than
  caps with a coloured italic.

## Elevation & Depth

Flat. Surfaces are told apart by a step in tone and a 1px border (border #253340, fields and
buttons #33454F). No shadows on anything at rest; a shadow, if any, belongs to what floats over
the page: a menu, a modal, a toast. Glows belong to the live pulse beside the wordmark and to focus rings.

## Shapes

Rounded, chosen once (2026-12-04): 6px for tags, chips and the beta badge, 10px for buttons,
fields and banners, 14px for cards, panels and dialogs. Fully round for the one-tap item chips and
dots. Cards part from the ground by shade with a soft border (#1F2B36 in dark); fields keep a
strong border, since a field has to look like one.

## Components

- **Buttons.** Sentence case, 14px 600, on surface with a strong border, 10px corners. **Primary** is filled teal with
  dark ink, and there is one per region: the thing this screen exists for. **Danger** is red text
  and border, and asks first before anything that cannot be undone. A button that saved turns
  green and says so.
- **Fields.** Surface fill, strong border, the sans. Focus turns the border teal and adds a 3px
  teal glow; the outline stays as a transparent 2px line so Windows high-contrast mode still
  draws one. Every field has a name a screen reader can say: a `<label>`, or an `aria-label`
  when a table header carries the visible one.
- **Cards and runner cards.** surface-card, soft 1px border, 14px radius. On the race page a racer's
  card carries their colour as a bar across its top that fades out; their colour also draws
  their line on the charts and their dot on the map, and nothing else.
- **Stat tiles.** Label in small caps (text-muted), value 20px bold (text, or teal when live),
  subline 12px (text-dim), all tabular figures. Tiles divide with 1px borders, not gaps.
- **Stations, not legs.** Wherever times are read or corrected (the crew page, the race page,
  the printed report), a row is an aid station: its name, the time in, the time out, the time
  spent there, and where the racer came from underneath. Never "A → B" as a row's name: one stop
  split across two rows is how a crew corrects the wrong one.
- **Tags.** 12px 600 sentence case, outlined or tinted, coloured by meaning: drop bag teal, checkpoint
  blue, no crew red, pacer green, skipped warm.
- **Toasts** have `role="status"` and `aria-live="polite"`; **error banners** have
  `role="alert"`, red text on a faint red tint.
- **Section heads that fold** (settings) are buttons to a keyboard: `role="button"`, focusable,
  Enter or Space toggles, `aria-expanded` says which way.
- **Charts.** One line per racer in the racer's colour, 2px, small dots; faint dashed grid;
  11px axis labels in text-muted; targets dashed in warm, cutoffs dashed in red. On the
  cumulative chart a racer's projection is dashed and their goal dotted, both in their colour. Every cutoff on
  the race clock is a red dashed vertical line there, labelled up the line with its station. Narrow
  charts label every second or third tick rather than shrink the labels.
- **Motion.** The live pulse beside the wordmark, the LIVE label's blink, the racer dot's pulse
  and the microphone while it records are the only endless animations. Every animation stops for somebody who has asked their phone for less
  motion; `race-theme.css` does this for all CSS animation, and any motion driven from script
  must check `prefers-reduced-motion` itself.

## Do's and Don'ts

Do:

- Use the tokens. A new colour or face needs a reason that survives the board's logic.
- Put teal on the one thing to press or the one thing that is live.
- Keep small caps for section labels only, and race names in Barlow Condensed.
- Label every control, and style every link (the browser's default blue is unreadable here).
- Check every change at 390px wide, with a touch screen emulated.
- Write copy plainly: say what happens and why, in full sentences. No em dashes in anything a
  person reads in the app.

Don't:

- Set any text under 11px, any field under 16px on a touch screen, or any text under 4.5:1
  against what is behind it (3:1 for text 24px and up).
- Switch off zoom.
- Scale a fixed-size SVG down to fit a phone.
- Add gradients to buttons, cards or text, or shadows to things at rest.
- Use pace colours for decoration, or teal for anything that is not brand, current or live.
- Add an endless animation without checking it stops under reduced motion.
- Make a clickable `<div>`; use a `<button>`, or give it a role, focus and keys.

## Checks

These hold the rules above on every push, as part of `npm run test:browser`:

- `test/legibility.mjs`: eleven pages at phone width, the printed report among them; fails on text drawn under 11px (chart
  labels included) or contrast under 4.5:1.
- `test/touch-and-focus.mjs`: twelve pages on an emulated phone; fails if zoom is off, a field
  is under 16px, a control has no name, the colour scheme is not dark, a field has no focus
  ring, toasts and errors are not announced, an animation runs on under reduced motion, or the
  settings section heads cannot be opened from the keyboard.
