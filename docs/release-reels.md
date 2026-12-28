# Release reels

A release reel is a portrait walkthrough of **one change**, 40 to 60 seconds, on the Release Notes page. It looks like a video but is not one: the ERP draws recorded screens with code, so nothing is exported and a reel weighs about 100 KB plus its voice (300 to 400 KB, loaded only when someone turns the sound on). Why: ADR 0030, amendment of 2026-12-26.

To make one, use the `release-reel` skill. It gives you a video to review before anything is published. This page is how the pieces work.

## A reel's folder

`src/components/release-notes/reels/<reel id>/`

| File             | What it is                                                                       | Made by          |
| ---------------- | -------------------------------------------------------------------------------- | ---------------- |
| `script.json`    | The lines, and when each is said                                                 | you, `voice.mjs` |
| `recording.json` | The ERP screens: their HTML, and only the CSS they use                           | `recorder.mjs`   |
| `voice.mp3`      | The voice                                                                        | `voice.mjs`      |
| `cover.webp`     | The picture on the shelf                                                         | `preview.mjs`    |
| `reel.js`        | Title, who it is for, colours, steps, the button at the end, and `play`          | you              |

Add the reel to `reels/index.js`. To retire one, delete its line there and its folder.

With `draft: true` in `reel.js`, a reel shows only when the app runs on a developer's own computer.

## The scripts

All in `scripts/release-reels/`. They need `ffmpeg`, and Playwright's Chromium (`pnpm exec playwright install chromium`, or name another one in `REEL_CHROMIUM`).

### Record

Only from this computer, and only from a database that holds made-up people. The mock cast in `docs/mock-employees.md` has real colleagues' names, and a seeded database has real work, so the recorder refuses both.

```bash
npx supabase start
npx supabase db reset                       # empties the LOCAL database; pnpm db:reset puts the seed back later
node scripts/release-reels/cast.mjs         # Ana, Hugo, Gina and seven more
pnpm dev
```

Then a small script in `.scratch/reels/`, run with `node --env-file=.env.local`:

```js
import { openRecorder } from "../../scripts/release-reels/recorder.mjs"

const rec = await openRecorder()
const ana = await rec.signIn("ana")
await ana.goto(rec.url + "/facilities")
await rec.shot(ana, "list")
await ana.getByRole("button", { name: /^Reception/ }).click()
await rec.shot(ana, "area")
await rec.save("facilities-report")
```

Add the sample rows a screen needs with `db()` from `cast.mjs`. Take a shot after **every** tap the reel will show, including half-filled forms. For another person's phone, sign in as them in the same script.

### Speak

Write `script.json` as `{ "lines": [{ "text": "Spotted a mess in the office?", "pause": 0.6 }] }`, then:

```bash
node scripts/release-reels/voice.mjs <reel id>             # voice.mp3 and the times
node scripts/release-reels/voice.mjs <reel id> --no-voice  # the times only, guessed from the words
```

It says ERP, HR, SOR and the like letter by letter. `REEL_VOICE` picks another voice.

The voice is Kokoro, which is free and runs on your own computer. Set it up once, in `~/.erp-reel-voice` (or the folder in `REEL_VOICE_HOME`), about 700 MB:

```bash
python -m venv ~/.erp-reel-voice/venv
~/.erp-reel-voice/venv/bin/pip install kokoro-onnx soundfile     # venv/Scripts/pip on Windows
curl -L --output-dir ~/.erp-reel-voice -O https://github.com/thewh1teagle/kokoro-onnx/releases/download/model-files-v1.0/kokoro-v1.0.onnx
curl -L --output-dir ~/.erp-reel-voice -O https://github.com/thewh1teagle/kokoro-onnx/releases/download/model-files-v1.0/voices-v1.0.bin
```

### Look

```bash
node scripts/release-reels/preview.mjs <reel id> --sheet 1.5  # one picture every 1.5 seconds
node scripts/release-reels/preview.mjs <reel id> --cover 8.3  # cover.webp, from that second
node scripts/release-reels/preview.mjs <reel id>              # an MP4, for a review
```

Pictures and videos go to `.scratch/reels/`, which git ignores. In the app itself: `pnpm dev`, then `/release-notes?reel=<reel id>`.

## Writing `play`

`play` is called once and says what happens at which second. Start from a reel that is already there. It is given:

| Call                                          | What it does                                                                                                      |
| --------------------------------------------- | ----------------------------------------------------------------------------------------------------------------- |
| `start(i)`, `finish(i)`                       | The second line `i` starts and ends. Time everything from these, so a changed line moves its pictures with it.    |
| `phone({ enter, out, back })`                 | The phone slides in, steps aside for a graphic, comes back                                                        |
| `show(name, at, how)`                         | A recorded screen. `how`: nothing (a quick fade), `"up"` (a window opens), `"side"` (next page or person), `"down"` |
| `camera(at, seconds, x, y, zoom, to)`         | Moves so that phone point `x, y` (of 390 by 844) sits at height `to` (of 1920). Zoom 2.5 to 2.77 fills the width. |
| `tap(name, what, at)`                         | A finger. Tap about 0.2 seconds before the screen it opens.                                                       |
| `ring(name, what, at, out, { pad, up })`      | A ring, with the rest dimmed. `up` widens it to a parent.                                                         |
| `person(name, colour, at, out)`               | Whose phone it is                                                                                                 |
| `art(html, at, out)`, `animate(el, frames, at, seconds, ease)` | A graphic, and any movement. Ready-made: `closingSteps` and `oneByOne` in `art.js`; looks in `stage.css`. |
| `find(name, what)`                            | Where something is on a screen, to aim the camera                                                                 |

`what` is a CSS selector, or the words on the thing as `/^Mark clean$/`. When two match, the last one on the page wins.

`src/components/release-notes/reels/reels.test.jsx` fails when a reel names a screen or words that are not in its recording, runs past 75 seconds, or holds an email, a link or a peso amount.

## What people can do with a reel

Save, comment (with replies and `@` mentions), share with coworkers, and ask IT privately. The code is beside the reels; the data is in `20270202090000_release_reel_people.sql`, and every write goes through its functions.

- **What's New** shows the reel named in the changelog entry's `link`, already playing without sound. It stops before the line that comes after two fifths of the reel, so put the payoff after that.
- **The Dashboard card** shows the next reel a person has not finished, until they watch it or press the X.
- **Activity Log > Reels** (Super Admin) shows who watched, how far, where they stopped, and how they got there. A reel that is taken down keeps its numbers.

A reel's id is its address, and what its comments and numbers hang on. Never rename one that staff have seen.
