import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { buildPrintableDocument, buildSheetsHtml, formHTML, printIntoWindow, waitForImages } from "./htmlPrinter";
import { buildQuadDocument } from "./quadPrototype";
import { TG_FOOTER_MIN_MARGIN_MM } from "./tgForm";
import { buildTG11ViewModel, buildTG12ViewModel, buildTG13ViewModel } from "./formViewModel";

const fakeImage = (complete) => {
  const handlers = {};
  return {
    complete,
    addEventListener: (name, fn) => {
      handlers[name] = fn;
    },
    fire: (name) => handlers[name]?.(),
  };
};
const fakeWindow = (images) => ({
  document: { open: vi.fn(), write: vi.fn(), close: vi.fn(), images },
  print: vi.fn(),
});

describe("printIntoWindow waits for every picture", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("prints straight after the font pause when there is no picture still loading", async () => {
    const win = fakeWindow([fakeImage(true)]);
    const done = printIntoWindow(win, "<p>x</p>");
    await vi.advanceTimersByTimeAsync(750);
    await done;
    expect(win.print).toHaveBeenCalledTimes(1);
  });

  it("holds the print until a loading picture has loaded", async () => {
    const img = fakeImage(false);
    const win = fakeWindow([img]);
    const done = printIntoWindow(win, "<p>x</p>");
    await vi.advanceTimersByTimeAsync(5000);
    expect(win.print).not.toHaveBeenCalled();
    img.fire("load");
    await done;
    expect(win.print).toHaveBeenCalledTimes(1);
  });

  it("a picture that fails does not block the print", async () => {
    const img = fakeImage(false);
    const win = fakeWindow([img]);
    const done = printIntoWindow(win, "<p>x</p>");
    await vi.advanceTimersByTimeAsync(800);
    img.fire("error");
    await done;
    expect(win.print).toHaveBeenCalledTimes(1);
  });

  it("gives up after the cap so a stuck picture can't hang the print", async () => {
    const win = fakeWindow([fakeImage(false)]);
    const done = printIntoWindow(win, "<p>x</p>");
    await vi.advanceTimersByTimeAsync(750 + 15000);
    await done;
    expect(win.print).toHaveBeenCalledTimes(1);
  });

  it("waitForImages resolves at once with no document images", async () => {
    await expect(waitForImages({ images: [] })).resolves.toBeUndefined();
  });
});

describe("the HR forms draw the shared TG header and footer", () => {
  const employee = { name: "Ana <Cruz>", role: "Clerk", department: "Operations" };
  const base = { id: "abcd1234", created_at: "2026-08-18T00:00:00Z", startDate: "2026-08-20", date: "2026-08-20", hours: 8, status: "APPROVED", employee, verification_token: "tok" };
  const make = (builder, type, n) => ({
    ...builder({ ...base, type, id: `ab0${n}1234` }),
    qrDataUrl: "data:,", qrText: "q",
  });
  const records = [
    make(buildTG11ViewModel, "SIL", 1),
    make(buildTG12ViewModel, "OVERTIME", 2),
    make(buildTG13ViewModel, "UNDERTIME", 3),
  ];
  const PRINT = { printedAt: "2026-12-11T02:00:00Z", printedBy: "R. <Cruz>" };

  it("puts the company block, form name, code, blank revision spot, record number and date in each form's header", () => {
    const html = buildSheetsHtml(records, PRINT);
    expect(html.match(/<div class="tgh">/g)).toHaveLength(3);
    expect(html).not.toContain('class="rail"');
    for (const [name, code, no] of [["Leave Request", "TG-11", "LV-2026-AB01"], ["Overtime Request", "TG-12", "OT-2026-AB02"], ["Undertime Request", "TG-13", "UT-2026-AB03"]]) {
      expect(html).toContain(`<span class="tgh-name">${name}`);
      expect(html).toMatch(new RegExp(`data-testid="tg-code-spot"[^>]*>${code}<`));
      expect(html).toContain(no);
    }
    expect(html.match(/data-testid="tg-rev-spot"[^>]*><\/span>/g)).toHaveLength(3);
    expect(html).toContain("Human resources department");
    expect(html).toContain("Aug 18, 2026");
  });

  it("puts the record number, the print line, the department and the page in each form's footer, escaped", () => {
    const html = buildSheetsHtml(records, PRINT);
    expect(html.match(/<div class="tgf">/g)).toHaveLength(3);
    expect(html).toContain("Printed Dec 11, 2026 by R. &lt;Cruz&gt;");
    expect(html).not.toContain("R. <Cruz>");
    expect(html).toContain("Human resources");
    // Three forms, two to a sheet: two sheets.
    expect(html).toContain('Page 1 of <span class="tgf-of">2</span>');
    expect(html).toContain('Page 2 of <span class="tgf-of">2</span>');
  });

  it("keeps the old forms' own body and signature band", () => {
    const html = formHTML(records[0]);
    expect(html).toContain("Application for Leave / Offset Form");
    expect(html).toContain("HRD validation");
    expect(html).toContain('class="sigs n3"');
  });

  it("stays on letter paper, with the bottom margin the footer needs", () => {
    const doc = buildPrintableDocument(records, PRINT);
    expect(doc).toContain(`@page { size: letter portrait; margin: 0 0 ${TG_FOOTER_MIN_MARGIN_MM}mm; }`);
    expect(doc).not.toContain("size: A4");
  });

  it("draws only Page X of Y in the paper's margin box, one named page to a sheet", () => {
    const doc = buildPrintableDocument(records, PRINT);
    expect(doc).toContain("counter(page)");
    expect(doc).toContain("counter(pages)");
    expect(doc).toContain("@page hr-sheet-1 {");
    expect(doc).toContain("@page hr-sheet-2 {");
    expect(doc).not.toContain("@bottom-left { content: \"");
    expect(doc).not.toContain("@bottom-center { content: \"");
    expect(doc).toContain('style="page: hr-sheet-1"');
  });

  it("prints every form's own footer on paper, without its page count, so a form cut off the sheet is whole", () => {
    const doc = buildPrintableDocument(records, PRINT);
    // The in-sheet footer is not hidden on paper; only its separator and page count are.
    expect(doc).not.toMatch(/@media print \{ \.tgf \{ visibility: hidden; \} \}/);
    expect(doc).toContain("@media print { .tgf-sep, .tgf-pg { display: none; } }");
    const html = buildSheetsHtml(records, PRINT);
    expect(html.match(/<div class="tgf">/g)).toHaveLength(3);
    expect(html).toContain("LV-2026-AB01");
    expect(html).toContain("OT-2026-AB02");
    expect(html).toContain("UT-2026-AB03");
    expect(html).toContain("Printed Dec 11, 2026 by R. &lt;Cruz&gt;");
    expect(html).toContain('<span class="tgf-dept">Human resources</span>');
  });

  it("gives the preview the same header and footer as the print", () => {
    const doc = buildQuadDocument(records, PRINT);
    expect(doc.match(/<div class="tgh">/g)).toHaveLength(3);
    expect(doc.match(/<div class="tgf">/g)).toHaveLength(3);
    expect(doc).toContain('Page 1 of <span class="tgf-of">1</span>');
    expect(doc).toContain("@page hr-sheet-1 {");
    expect(doc).toContain(`margin: 0 0 ${TG_FOOTER_MIN_MARGIN_MM}mm`);
  });

  it("prints no 'by' when nobody is known, and still numbers the page", () => {
    const html = buildSheetsHtml(records);
    expect(html).toContain('Page 1 of <span class="tgf-of">2</span>');
    expect(html).not.toContain("Printed ");
  });
});
