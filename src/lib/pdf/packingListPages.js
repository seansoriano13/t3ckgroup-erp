/**
 * The supplier's Packing List files as printed pages (issue #1536, spec #1534).
 *
 *   loadPackingListPages   downloads each file and turns it into page images
 *                          (a PDF becomes one image per page; a bad file
 *                          becomes a page naming it)
 *   buildPackingListHtml   the sheets, each labelled "TG03-526 · Packing List ·
 *                          page 1 of 3", one per page, fitted not cropped
 *
 * The PDF renderer is a dynamic import, so a slip with no PDF never loads it.
 */

import { PAGE_MARGIN } from './paperSet';
import { escapeHtml as esc } from './sigBlock';
import { TG_FOREIGN_PAGE_CSS } from './tgForm';

// The paper's `@page` margins take the top and bottom; a taller sheet would spill onto a second page.
const PRINT_HEIGHT_MM = 297 - PAGE_MARGIN.top - PAGE_MARGIN.bottom - 0.5;

/**
 * These pages are the supplier's own papers: no TG header, and no TG footer. Their margin boxes show only the
 * page's place in the whole print (the `foreign` page), so the count on the slip's sheets ("Page 1 of 5") has
 * every page it counts, and each file page keeps its own caption (slip number, its page of the files).
 */
export const PACKING_PAGES_CSS = `${TG_FOREIGN_PAGE_CSS}
  .pk-sheet { page: foreign; position: relative; box-sizing: border-box; width: 210mm; height: 297mm; padding: 10mm 8mm 14mm; background: #fff; break-before: page; page-break-before: always; overflow: hidden; display: flex; align-items: center; justify-content: center; }
  .pk-sheet img { max-width: 100%; max-height: 100%; object-fit: contain; }
  .pk-label { position: absolute; left: 8mm; right: 8mm; bottom: 5mm; font: 500 8pt/1.2 "Geist Mono", ui-monospace, Consolas, monospace; color: #4A463F; text-align: center; }
  .pk-bad { text-align: center; font: 12pt/1.5 "Geist", system-ui, sans-serif; color: #221F1A; max-width: 140mm; }
  .pk-bad b { display: block; font-size: 14pt; margin-bottom: 4mm; }
  @media print { .pk-sheet { margin: 0; height: ${PRINT_HEIGHT_MM}mm; padding: 0 5mm 6mm; } .pk-label { bottom: 0; } }
`;

const isPdf = (f) => (f.mime_type ?? '').toLowerCase() === 'application/pdf' || /\.pdf$/i.test(f.file_name ?? '');

/** Why a file could not be printed, in words that follow its name. */
export function problemOf(error) {
  const name = error?.name ?? '';
  if (name === 'PasswordException') return 'is password-protected';
  if (name === 'InvalidPDFException' || name === 'FormatError') return 'is damaged';
  return 'could not be found or opened';
}

/**
 * Draws every page of a PDF with pdf.js, loaded only when a PDF needs it: one `{ src, width, height }` per page, `src`
 * a JPEG data URL. `turnLandscape` turns a landscape page to fill a portrait sheet, instead of shrinking to its width.
 */
export async function renderPdfPages(blob, { turnLandscape = false, maxScale = 2.5, maxSide = 2000, quality = 0.85 } = {}) {
  const [pdfjs, worker] = await Promise.all([
    import('pdfjs-dist'),
    import('pdfjs-dist/build/pdf.worker.min.mjs?url'),
  ]);
  pdfjs.GlobalWorkerOptions.workerSrc = worker.default;
  const doc = await pdfjs.getDocument({ data: new Uint8Array(await blob.arrayBuffer()) }).promise;
  const pages = [];
  try {
    for (let n = 1; n <= doc.numPages; n += 1) {
      const page = await doc.getPage(n);
      const upright = page.getViewport({ scale: 1 });
      const rotation = turnLandscape && upright.width > upright.height ? (page.rotate + 90) % 360 : page.rotate;
      const base = page.getViewport({ scale: 1, rotation });
      const scale = Math.min(maxScale, maxSide / Math.max(base.width, base.height));
      const viewport = page.getViewport({ scale, rotation });
      const canvas = document.createElement('canvas');
      canvas.width = Math.ceil(viewport.width);
      canvas.height = Math.ceil(viewport.height);
      const ctx = canvas.getContext('2d');
      ctx.fillStyle = '#fff';
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      await page.render({ canvasContext: ctx, viewport, intent: 'print' }).promise;
      pages.push({ src: canvas.toDataURL('image/jpeg', quality), width: base.width, height: base.height });
    }
  } finally {
    doc.destroy();
  }
  return pages;
}

/** Default PDF renderer of the Packing List: one JPEG data URL per page, landscape pages turned. */
export async function renderPdfToImages(blob) {
  return (await renderPdfPages(blob, { turnLandscape: true })).map((page) => page.src);
}

/** Every file, in order, as `{ fileName, src }` pages or `{ fileName, problem }` pages. Never throws for one bad file. */
export async function loadPackingListPages(files, { download, toDataUrl, renderPdf = renderPdfToImages }) {
  const out = [];
  for (const f of files ?? []) {
    const fileName = f.file_name ?? 'Packing List file';
    try {
      const blob = await download(f.storage_path);
      if (!blob) throw new Error('empty');
      if (isPdf(f)) {
        const images = await renderPdf(blob);
        if (!images?.length) throw Object.assign(new Error('no pages'), { name: 'InvalidPDFException' });
        images.forEach((src) => out.push({ fileName, src }));
      } else {
        out.push({ fileName, src: await toDataUrl(blob) });
      }
    } catch (error) {
      console.warn('Packing List file could not be printed', fileName, error);
      out.push({ fileName, problem: problemOf(error) });
    }
  }
  return out;
}

/** The sheets after the Transmittal. `null` means the list of files could not be read; `[]` prints nothing. */
export function buildPackingListHtml(number, pages) {
  if (pages === null || pages === undefined) {
    return `<div class="pk-sheet"><div class="pk-bad"><b>Packing List not included</b>The list of Packing List files could not be read, so none were printed for ${esc(number)}. Print again, or open the files from the Transmittal.</div></div>`;
  }
  return pages
    .map((p, i) => {
      const label = `${esc(number)} · Packing List · page ${i + 1} of ${pages.length}`;
      const body = p.problem
        ? `<div class="pk-bad"><b>${esc(p.fileName)}</b>This Packing List file ${esc(p.problem)}, so its pages are not here.</div>`
        : `<img src="${esc(p.src)}" alt="">`;
      return `<div class="pk-sheet">${body}<div class="pk-label">${label}</div></div>`;
    })
    .join('');
}
