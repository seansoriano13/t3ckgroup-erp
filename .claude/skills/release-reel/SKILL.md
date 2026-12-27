---
name: release-reel
description: Make one release reel (a short portrait walkthrough of one ERP change, with real screens, captions and a voice) for the Release Notes page. Gives the user one video to review, asks what to change, suggests details to add from that module, and repeats until they say it is the one. Nothing reaches staging before that. Use when the user asks for a reel, a release video, or "make a reel for <module>".
---

# Release reel

One run makes **one reel about one change**. The user reviews a video of it, you revise, and only their clear yes puts it on staging.

It works inside the `t3ckgroup-erp` repository: the scripts, the reels and `docs/release-reels.md` are there. If this session does not have that repository, say so in one line, ask the user to add it (or open Claude Code in it), and stop.

Talk to the user the way `CLAUDE.md` says: short, full sentences, everyday words. How the pieces work, and everything a reel can do, is in `docs/release-reels.md`. Read it first.

## 1. Pick the change

If the user named a module or a change, use it. If they named a module with several changes, take the one that changes most people's day, and keep the others for the suggestions in step 6.

If they named nothing, read `src/data/changelog.json` from the last production version up, and offer three changes with one line each on who it helps. Say which you would pick.

## 2. Learn the module

A reel that shows a wrong step is worse than none. Before writing a word:

- Read the module's page, its forms and its rules in the code, its terms in `CONTEXT.md`, and its changelog entries.
- Write a **module list** for yourself in `.scratch/reels/<reel id>.md`: every step, rule, limit, role and notice a person using it would meet. Mark each _in the reel_ or _left out_. Step 6 uses the ones left out.

## 3. Write it

Make the folder `src/components/release-notes/reels/<reel id>/` and its `script.json` with the lines. Then follow this shape, because staff skip what does not hold them:

- **First line: their problem, as a question.** "Spotted a mess in the office?" Never "Introducing…".
- **Second line: what is better now.** One sentence.
- **Then one person does it, start to finish.** Name them, tap by tap. If someone else has to act, show that person's phone too.
- **Then what they get back**: the notice, the status, the number that changed.
- **Last line: the one thing to do next time.**

What's New plays the first two fifths by itself and then stops, so the best moment comes after that: show the problem and the first taps early, the payoff later.

8 to 10 lines, 40 to 60 seconds, one idea to a line. Everyday words, no ticket numbers, no jargon. Leave a `pause` of about a second after a line that shows something to read.

## 4. Record, speak, put together

1. **Record** the screens from a local database that holds only made-up people. The recorder refuses anything else. If the user's local database is seeded, ask before `npx supabase db reset`, since it empties it (`pnpm db:reset` puts the seed back). Write the recording steps in `.scratch/reels/<reel id>.mjs`.
2. **Speak**: `node scripts/release-reels/voice.mjs <reel id>`. If the voice is not set up on this computer, ask before installing it, and use `--no-voice` meanwhile.
3. **Write `reel.js`** with `draft: true`, and add the reel to the front of `reels/index.js`. A draft shows only on a developer's own computer.

Never show real names, customers, prices, commission rates or anything about how production is secured. The repo is public.

## 5. Check it yourself first

`node scripts/release-reels/preview.mjs <reel id> --sheet 1.5` and look at every picture. Fix what you find before the user sees it:

- Each caption matches the screen under it, at that moment.
- Every tap lands on the button it names, and a ring is around the right thing.
- Nothing important sits under the bottom third, where the title and the buttons are.
- No blank picture, no half-loaded screen, no real name.

Then make the cover (`--cover <seconds>`, a moment that shows what it is about without its caption) and run `pnpm exec vitest run src/components/release-notes/reels`.

## 6. Give the user one video, and ask

Make the video: `node scripts/release-reels/preview.mjs <reel id>`. Give them `.scratch/reels/<reel id>.mp4`, in the chat when you can attach files. It is for the review only.

Send one short message with:

1. **What it shows**, in one sentence, and how long it is.
2. **What to change?** Ask it as an open question: words, order, speed, voice, colours, screens.
3. **Two to four suggestions to add**, from the _left out_ marks in your module list. Each is one line: the detail, who it helps, and about how many seconds it adds. For example: "Skipping a room that is in use, for Facilities staff, about 6 seconds." Say which one you would add. If the reel would pass 60 seconds, say what you would take out, or offer it as a reel of its own.
4. **Anything you were not sure of** in how the module works.

Then **stop and wait**. Do not commit, push or open a pull request.

## 7. Revise

Make every change they ask for, check it again (step 5), and give the new video with one line per change. Ask again. Repeat until they say, in their own words, that this is the one. "Nice" or "okay, but…" is not that; ask "Should I publish this one?" if you cannot tell.

## 8. Publish, only after that yes

1. Remove `draft: true`. The test then insists on a voice.
2. If old reels should go, ask which, and delete their folders and their lines in `reels/index.js`. Keep the page to about six.
3. Add the changelog entry (`docs/release-notes-template.md`) with `"link": "/release-notes?reel=<reel id>"`. What's New then shows that reel already playing, and the Dashboard keeps a small card for whoever put it off.
4. Put it on staging through the `pr-to-staging` skill, and give the user the link to try on their phone.

Tell the user that once staff have it, **Activity Log > Reels** shows who watched and where they stopped. When you make the next reel, ask what that tab says about the last ones, and use it: a drop at one moment means that part was slow or unclear.

It reaches production with the next release, on the user's word. This skill never touches `main`.
