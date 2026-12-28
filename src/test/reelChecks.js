import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createStage } from "@/components/release-notes/reels/stage";

/** jsdom draws nothing: here every element gets a size, and an animation is a thing with a time. */
export function drawInJsdom() {
  const { animate, getBoundingClientRect } = Element.prototype;
  beforeEach(() => {
    Element.prototype.animate = vi.fn(() => ({
      pause() {},
      cancel() {},
      currentTime: 0,
    }));
    Element.prototype.getBoundingClientRect = () => ({
      left: 0,
      top: 0,
      width: 390,
      height: 40,
      right: 390,
      bottom: 40,
    });
  });
  afterEach(() =>
    Object.assign(Element.prototype, { animate, getBoundingClientRect }),
  );
}

/** What must be true of every release reel and help tutorial, before anyone sees it. */
export function checkReel(reel, folder, { longest = 75 } = {}) {
  const recording = () =>
    JSON.parse(readFileSync(join(folder, "recording.json"), "utf8"));

  it("says what it is, who it is for, the steps, and where to go next", () => {
    for (const field of ["title", "who", "bg", "ink", "cover"])
      expect(reel[field], field).toBeTruthy();
    expect(reel.steps.length).toBeGreaterThan(0);
    expect(reel.action.label).toBeTruthy();
    expect(reel.action.to).toMatch(/^\/(?!\/)/);
    for (const file of ["recording.json", "script.json", "cover.webp"])
      expect(existsSync(join(folder, file)), file).toBe(true);
    if (!reel.draft)
      expect(reel.voice, "a reel staff can see has its voice").toBeTruthy();
  });

  it("is short, with its lines in order", () => {
    const { lines, end } = reel.script;
    lines.forEach(
      (line, i) =>
        i &&
        expect(line.at).toBeGreaterThanOrEqual(
          lines[i - 1].at + lines[i - 1].dur,
        ),
    );
    expect(end).toBeGreaterThan(lines.at(-1).at + lines.at(-1).dur);
    expect(end).toBeLessThanOrEqual(longest);
  });

  it("finds every screen and button its play names", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const stage = await createStage(
      document.createElement("div"),
      reel,
      recording(),
    );
    for (let t = 0; t <= stage.end; t += 1) stage.draw(t);
    expect(warn.mock.calls).toEqual([]);
    warn.mockRestore();
  });

  it("was recorded with made-up people and no way out of the page", () => {
    const html = Object.values(recording().screens).join(" ");
    expect(html).not.toMatch(/<script|<iframe|\son\w+=|javascript:/i);
    // a box may hold the ERP's own example link, or a made-up one typed on film: neither can be followed
    expect(
      html
        .replaceAll(/http:\/\/www\.w3\.org\/(2000\/svg|1999\/xlink|1999\/xhtml)/g, "")
        .replaceAll(/placeholder="[^"]*"/g, "")
        .replaceAll(/value="https:\/\/meet\.sample\.demo\/[\w-]*"/g, ""),
    ).not.toMatch(/https?:\/\/\w/);
    const words = html.replace(/<[^>]+>/g, " ");
    expect(words.replaceAll(/[\w.]+@demo\.local/g, "")).not.toMatch(
      /[\w.+-]+@[\w-]+\.[a-z]{2,}/i,
    );
    expect(words.match(/₱\s?[\d,.]*[1-9][\d,.]*/g)).toBeNull();
  });
}
