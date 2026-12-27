import { describe, expect, it } from "vitest";
import { summarizeReels, watchedShare } from "./reelStats";

const REELS = [
  { id: "leave", title: "Leave", script: { end: 50 } },
  { id: "mess", title: "Mess", script: { end: 40 } },
];
const report = {
  people: ["ana", "ben", "cara", "dan"].map((id) => ({ id, name: id, department: "SALES" })),
  watches: [
    { person: "ana", reel: "leave", views: 2, seconds: 60, parts: 1023, finished: true, sound: true, opened_page: true, last_at: "2026-12-26T01:00:00Z" },
    { person: "ben", reel: "leave", views: 1, seconds: 10, parts: 0b11, finished: false, sound: false, opened_page: false, last_at: "2026-12-24T01:00:00Z" },
    { person: "ana", reel: "old-one", views: 1, seconds: 10, parts: 1, finished: false, sound: false, opened_page: false, last_at: "2026-12-27T01:00:00Z" },
  ],
  sources: [
    { reel: "leave", source: "whats_new", views: 1, people: 1 },
    { reel: "leave", source: "link", views: 2, people: 2 },
  ],
  offers: [
    { person: "ana", reel: "leave", place: "whats_new", watched: true, put_off: false },
    { person: "ana", reel: "mess", place: "whats_new", watched: false, put_off: true },
    { person: "cara", reel: "leave", place: "whats_new", watched: false, put_off: true },
  ],
  counts: [{ reel: "leave", comments: 3, saves: 1, shares: 2 }],
  days: [
    { day: "2026-12-24", person_ids: ["ben"] },
    { day: "2026-12-26", person_ids: ["ana"] },
  ],
};
const summary = summarizeReels(report, REELS, { from: null, to: "2026-12-27" });

describe("summarizeReels", () => {
  it("counts people, not views, against everyone in the company", () => {
    expect(summary).toMatchObject({ staff: 4, watchers: 2, adoption: 0.5, comments: 3, saves: 1, shares: 2 });
    const [leave, mess] = summary.reels;
    expect(leave).toMatchObject({ people: 2, share: 0.5, views: 3, finished: 1, sound: 1, openedPage: 1 });
    expect(leave.watched).toBeCloseTo(0.6);
    expect(mess).toMatchObject({ people: 0, watched: 0 });
  });

  it("shows how many were still watching at each tenth", () => {
    expect(summary.reels[0].tenths.map((t) => t.people)).toEqual([2, 2, 1, 1, 1, 1, 1, 1, 1, 1]);
    expect(watchedShare(0b11)).toBeCloseTo(0.2);
  });

  it("keeps a reel that was taken down in the table, but out of who has watched what is there now", () => {
    expect(summary.reels.at(-1)).toMatchObject({ id: "old-one", title: "Old one", retired: true, people: 1 });
    expect(summary.roster.find((p) => p.id === "ana")).toMatchObject({ watched: 1, finished: 1, last: "2026-12-26T01:00:00Z" });
    expect(summary.roster.find((p) => p.id === "dan")).toMatchObject({ watched: 0, last: null });
  });

  it("counts an offer once per person, however many reels it was for", () => {
    expect(summary.offers).toEqual([
      { place: "whats_new", shown: 2, watched: 1, share: 0.5 },
      { place: "dashboard", shown: 0, watched: 0, share: 0 },
    ]);
  });

  it("ranks the ways in, and fills in the days nobody watched", () => {
    expect(summary.sources.map((s) => [s.label, s.views])).toEqual([["A copied link", 2], ["What's New", 1]]);
    expect(summary.daily.map((d) => d.people)).toEqual([1, 0, 1, 0]);
  });
});
