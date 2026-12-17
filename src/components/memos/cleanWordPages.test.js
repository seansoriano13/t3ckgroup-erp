import { describe, expect, it } from "vitest";
import { cleanWordPages } from "./cleanWordPages";

const clean = (html) => {
  const root = document.createElement("div");
  root.innerHTML = html;
  return cleanWordPages(root);
};

describe("cleanWordPages", () => {
  it("takes out links that run code and keeps ordinary ones in a new tab", () => {
    const root = clean('<a href="javascript:alert(1)">bad</a><a href=" data:text/html,x">bad</a><a href="https://t3ckgroup.test">ok</a>');
    const [bad, data, ok] = root.querySelectorAll("a");
    expect(bad.hasAttribute("href")).toBe(false);
    expect(data.hasAttribute("href")).toBe(false);
    expect(ok.getAttribute("href")).toBe("https://t3ckgroup.test");
    expect(ok.getAttribute("rel")).toBe("noopener noreferrer");
  });

  it("takes out embedded pages, scripts and event code, and keeps the words", () => {
    const root = clean('<iframe srcdoc="x"></iframe><p onclick="x()">Memo</p><img src="a.png" onerror="x()">');
    expect(root.querySelector("iframe")).toBeNull();
    expect(root.querySelector("p").hasAttribute("onclick")).toBe(false);
    expect(root.querySelector("img").hasAttribute("onerror")).toBe(false);
    expect(root.textContent).toContain("Memo");
  });
});
