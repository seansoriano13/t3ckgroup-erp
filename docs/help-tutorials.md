# Help tutorials

The Help page (`/help`) answers "How do I…" with videos under a minute. A tutorial is built like a release reel (`docs/release-reels.md`) and plays in the same viewer, with the same comments, saves, shares and counts. The difference: a tutorial is words and names, with no code of its own, so many can be made and remade quickly.

People get there from Help at the foot of the side menu, Settings, and the "?" beside a page's title, which opens the part for that page. The older written questions are behind **Written answers** until a video covers them. They are edited in Settings > General > FAQ Editor.

## The pieces

| Where | What |
| --- | --- |
| `src/components/help/modules.js` | The parts of Help, in order, with the pages whose "?" opens each |
| `src/components/help/tutorials/<id>/` | One tutorial: `script.json`, `recording.json`, `voice.mp3`, `cover.webp`. All of it is written by the build |
| `src/components/help/walk.js` | Plays a `script.json` |
| `scripts/help-tutorials/modules/<module>.mjs` | **The source.** The basics are in `<module>.mjs`, the everyday and tricky ones in `<module>.more.mjs`. The words, what each line shows, the steps, and how to record the screens |
| `scripts/help-tutorials/seed.mjs`, `screen.mjs` | A sample working week for the made-up people, and short names for common presses |

An id starts with `help-`. That is how the app tells it from a release reel: `reelPath.js` picks its address, and the Reels tab counts it under Help videos. Never rename one that staff have seen.

## Make or change one

Set up the recorder, the made-up people and the voice as in `docs/release-reels.md`. The build empties the sample tables it fills, and refuses a database with anyone but made-up people.

```bash
node --env-file=.env.local scripts/help-tutorials/build.mjs time-off                      # a whole module
node --env-file=.env.local scripts/help-tutorials/build.mjs time-off help-one-day-leave   # one
node scripts/help-tutorials/build.mjs time-off --words                                    # words, voice and cover only
node scripts/help-tutorials/look.mjs time-off                                             # sheets of pictures in .scratch/help
```

Run one build at a time on one copy of the ERP: they share the database. To film several modules at once, run more copies of the ERP on your computer, and name one with `ERP_URL`, `ERP_API_PORT` and `ERP_DB_PORT`. A line's voice is made again only when its words change.

What a line can show, and how a thing on the screen is named, is at the top of `walk.js`. `look.mjs` says when a name is not on its screen, and so does `help.test.jsx`.

## Keep them good

- The title is the question a person would ask. The first line says why they would.
- One tutorial, one thing, 15 to 45 seconds. Close with the numbered steps when there are three or more to remember.
- Say what the screen says: the same button words, and "tap", never "click".
- Check the words against the code before recording. A tutorial that is wrong is worse than none.
- When a screen changes, build its module again. The build fails where a button it presses is gone.
