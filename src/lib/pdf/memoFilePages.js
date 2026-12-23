/**
 * The first part of a printed Memo: its file and its pictures, as pages.
 *
 *   loadMemoPages       downloads them and works out how each one sits on the paper
 *   buildMemoPagesHtml  the sheets
 *
 * A Memo's own pages are printed as HR made them: no TG header over them, only the shared footer below, so the
 * whole print counts as one document. Each page is fitted to A4 and never cropped. A landscape page gets a
 * landscape sheet. A PDF page is drawn as an image, a Word page as text (the way the Memos page draws it).
 */

import { drawWordPages } from '../../components/memos/drawWordPages';
import { memoFileKind } from '../../services/memoService';
import { PAGE_MARGIN } from './paperSet';
import { problemOf, renderPdfPages } from './packingListPages';
import { escapeHtml as esc } from './sigBlock';

const MM_PER_PX = 25.4 / 96;
const A4 = { short: 210, long: 297 };
/** The room a page has: the whole sheet but the footer's margin, less a hair so nothing spills onto the next sheet. */
const roomOf = (wide) => ({
  width: wide ? A4.long : A4.short,
  height: (wide ? A4.short : A4.long) - PAGE_MARGIN.bottom - 0.5,
});

/** The room a picture has on a sheet with the paper's own margins. */
const PICTURE_ROOM = { width: 194, height: A4.long - PAGE_MARGIN.top - PAGE_MARGIN.bottom - 1 };
/** A picture prints no coarser than this many dots per inch, so a small one is not blown up to a blur. */
const PICTURE_MIN_DPI = 72;

/** A Word page that runs a little over (another font on this computer) is shrunk to one sheet; a longer one runs on. */
const WORD_SHRINK_LIMIT = 0.88;

const round = (mm) => Math.round(mm * 100) / 100;

/** The size, in mm, a page of `width` by `height` (any unit) is printed at. */
export function fitPage({ width, height }) {
  const wide = width > height;
  const room = roomOf(wide);
  const k = Math.min(room.width / width, room.height / height);
  return { wide, width: round(width * k), height: round(height * k) };
}

/** The size, in mm, a picture of `width` by `height` pixels is printed at. */
export function fitPicture({ width, height }) {
  const natural = (width / PICTURE_MIN_DPI) * 25.4;
  const w = Math.min(natural, PICTURE_ROOM.width, PICTURE_ROOM.height * (width / height));
  return { width: round(w), height: round(w * (height / width)) };
}

/** How a drawn Word page sits on the sheet: its zoom, and whether it runs onto more sheets. Sizes are CSS pixels. */
export function fitWordPage({ width, height, pageHeight }) {
  const wide = width > (pageHeight || height);
  const room = roomOf(wide);
  const across = room.width / (width * MM_PER_PX);
  const down = room.height / (height * MM_PER_PX);
  const flows = down < across * WORD_SHRINK_LIMIT && height > (pageHeight || 0) + 1;
  const zoom = flows ? across : Math.min(across, down);
  return { wide, flows, zoom: Math.round(zoom * 10000) / 10000, width: round(width * MM_PER_PX * zoom) };
}

const imagesReady = (root) =>
  Promise.all(
    [...root.querySelectorAll('img')].map((img) =>
      img.complete ? null : new Promise((resolve) => ['load', 'error'].forEach((e) => img.addEventListener(e, resolve, { once: true }))),
    ),
  );

/** A Word file as `{ styles, pages: [{ html, ...fitWordPage }] }`. It is laid out out of sight first, to be measured. */
export async function renderWordPages(blob) {
  const { styles, pages } = await drawWordPages(blob);
  const host = document.createElement('div');
  host.setAttribute('aria-hidden', 'true');
  host.style.cssText = 'position:fixed;left:-20000px;top:0;visibility:hidden;pointer-events:none;';
  const reset = document.createElement('style');
  reset.textContent = WORD_CSS;
  host.attachShadow({ mode: 'open' }).append(styles, reset, pages);
  document.body.appendChild(host);
  try {
    await imagesReady(pages);
    const sections = [...pages.querySelectorAll('section.memo-word')];
    if (sections.length === 0) throw Object.assign(new Error('no pages'), { name: 'FormatError' });
    const fitted = sections.map((section) => ({
      html: section.outerHTML,
      ...fitWordPage({
        width: section.offsetWidth,
        height: section.offsetHeight,
        pageHeight: parseFloat(getComputedStyle(section).minHeight) || 0,
      }),
    }));
    // Styles are text here: a "<" in one (a font's name) must not close the style element it is written in.
    const css = [...styles.querySelectorAll('style')].map((s) => s.textContent.replace(/</g, '\\3C ')).join('\n');
    return { css, pages: fitted };
  } finally {
    host.remove();
  }
}

/** Default measure of a picture, turned the way the photo says. */
async function pictureSize(blob) {
  const bitmap = await createImageBitmap(blob);
  const size = { width: bitmap.width, height: bitmap.height };
  bitmap.close?.();
  return size;
}

/**
 * The Memo's file, then its pictures: `[{ kind: 'pdf' | 'word' | 'picture' | 'problem', ... }]`. One that cannot be
 * opened becomes a page that says so; the rest still prints. `download` takes a path and gives the file.
 */
export async function loadMemoPages(version, { download, toDataUrl, renderPdf = renderPdfPages, renderWord = renderWordPages, sizeOf = pictureSize }) {
  const out = [];
  const attempt = async (name, load) => {
    try {
      out.push(...(await load()));
    } catch (error) {
      console.warn('Part of the Memo could not be printed', name, error);
      out.push({ kind: 'problem', name, problem: problemOf(error) });
    }
  };

  if (version.pdf_path) {
    const name = version.pdf_name || 'The document';
    await attempt(name, async () => {
      const blob = await download(version.pdf_path);
      if (memoFileKind(name) === 'docx') {
        const word = await renderWord(blob);
        return word.pages.map((page) => ({ kind: 'word', css: word.css, ...page }));
      }
      const pages = await renderPdf(blob, { maxScale: 4, maxSide: 2600, quality: 0.9 });
      if (!pages?.length) throw Object.assign(new Error('no pages'), { name: 'InvalidPDFException' });
      return pages.map((page) => ({ kind: 'pdf', src: page.src, ...fitPage(page) }));
    });
  }
  for (const picture of version.pictures ?? []) {
    // `path` is the picture as HR left it. Never `source`, the uncropped original.
    await attempt(picture.name || 'A picture', async () => {
      const blob = await download(picture.path);
      const [src, size] = await Promise.all([toDataUrl(blob), sizeOf(blob)]);
      return [{ kind: 'picture', src, ...fitPicture(size) }];
    });
  }
  return out;
}

/** What the Word pages carry on top of the file's own styles, here and while they are measured. */
const WORD_CSS = `
  .memo-pages { display: block; font: 12pt/normal "Times New Roman", serif; color: #000; text-align: left; letter-spacing: normal; }
  section.memo-word { background: #fff; color: #000; margin: 0 !important; box-shadow: none; box-decoration-break: clone; -webkit-box-decoration-break: clone; }
`;

export const MEMO_PAGES_CSS = `
  @page memo-page { size: A4 portrait; margin: 0 0 ${PAGE_MARGIN.bottom}mm; }
  @page memo-page-wide { size: A4 landscape; margin: 0 0 ${PAGE_MARGIN.bottom}mm; }
  .mf { page: memo-page; margin: 0 auto; width: ${A4.short}mm; background: #fff; break-after: page; page-break-after: always; }
  .mf.wide { page: memo-page-wide; width: ${A4.long}mm; }
  .sheet + .mf, .sheet + .mf-pics { break-before: page; page-break-before: always; }
  .mf img { display: block; margin: 0 auto; }
  .mf-word { margin: 0 auto; overflow: hidden; }
  .mf-word.flows { overflow: visible; }
  .mf-pics { width: ${A4.short}mm; margin: 0 auto; break-after: page; page-break-after: always; }
  .mf-pics img { display: block; margin: 0 auto 4mm; break-inside: avoid; page-break-inside: avoid; }
  .mf-pics img:last-child { margin-bottom: 0; }
  .mf-bad { padding: 60mm 35mm; text-align: center; font: 12pt/1.5 var(--sans); color: var(--ink); }
  .mf-bad b { display: block; font-size: 14pt; margin-bottom: 4mm; overflow-wrap: anywhere; }
`;

const size = (p) => `width:${p.width}mm;height:${p.height}mm`;

function wordHtml(p) {
  const { height } = roomOf(p.wide);
  const box = p.flows ? `width:${p.width}mm` : `width:${p.width}mm;max-height:${height}mm`;
  return `<div class="mf${p.wide ? ' wide' : ''}"><div class="mf-word${p.flows ? ' flows' : ''}" style="${box}" data-word-pages><template shadowrootmode="open"><style>${p.css}${WORD_CSS} .memo-pages { zoom: ${p.zoom}; }</style><div class="memo-pages">${p.html}</div></template></div></div>`;
}

/** The sheets of the first part. Pictures follow each other, as many to a sheet as fit whole. */
export function buildMemoPagesHtml(pages) {
  const out = [];
  let pictures = [];
  const flush = () => {
    if (pictures.length) out.push(`<div class="mf-pics">${pictures.join('')}</div>`);
    pictures = [];
  };
  for (const p of pages) {
    if (p.kind === 'picture') {
      pictures.push(`<img src="${esc(p.src)}" alt="" style="${size(p)}">`);
      continue;
    }
    flush();
    if (p.kind === 'word') out.push(wordHtml(p));
    else if (p.kind === 'pdf') out.push(`<div class="mf${p.wide ? ' wide' : ''}"><img src="${esc(p.src)}" alt="" style="${size(p)}"></div>`);
    else out.push(`<div class="mf mf-bad"><b>${esc(p.name)}</b>This part of the Memo ${esc(p.problem)}, so it is not here. Open it from the Memo.</div>`);
  }
  flush();
  return out.join('');
}
