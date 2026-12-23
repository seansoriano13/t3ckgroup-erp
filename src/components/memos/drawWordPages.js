import { cleanWordPages } from "./cleanWordPages";

/**
 * Draws a Word (.docx) file as pages: `styles` holds its style sheets, `pages` one <section class="memo-word"> per
 * page (or per part, where the file does not say where its pages end). The one place a Memo's Word file is drawn,
 * so the screen and the printed Memo read the same. Neither element is on the page yet.
 */
export async function drawWordPages(blob) {
  const { renderAsync } = await import("docx-preview");
  const styles = document.createElement("div");
  const pages = document.createElement("div");
  pages.className = "memo-pages";
  await renderAsync(blob, pages, styles, {
    className: "memo-word",
    inWrapper: false,
    breakPages: true,
    ignoreLastRenderedPageBreak: false,
    useBase64URL: true,
    renderAltChunks: false,
    renderComments: false,
    renderChanges: false,
  });
  cleanWordPages(pages);
  return { styles, pages };
}
