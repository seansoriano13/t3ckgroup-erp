import { getFormType } from './formTypeRegistry';
import { pairIntoSheets } from './layout';
import { signatureService } from '../../services/signatureService';
import { sigBlock, escapeHtml as esc } from './sigBlock';
import { getTgForm } from './formCodes';
import { TG_FOOTER_MIN_MARGIN_MM, printedLine, tgFooterHtml, tgFormCss, tgHeaderHtml, tgPageCountBoxCss } from './tgForm';
import { formatManilaDate } from '../manilaDate';
import QRCode from 'qrcode';

/**
 * The TG-11, TG-12 and TG-13 sheets (spec #1596, issue #1610): letter paper with two forms on a sheet (or four, in the
 * Document Center's default layout). Each form carries the shared TG header and footer (tgForm.js). The sheet keeps
 * the bottom margin the footer needs, so a sheet is the letter page less that margin, and the lower form gives up
 * its share of it.
 */
const PAPER_HEIGHT_PX = 1024; // 11in (1056px) less the 8mm bottom margin (30.2px), with a little to spare so a sheet never spills onto a second page
const TOP_FORM_PX = 528;      // the cut line stays at the middle of the letter page
const LOW_FORM_PX = PAPER_HEIGHT_PX - TOP_FORM_PX;

/** "Printed Dec 11, 2026 by R. Cruz": the print line of every footer on this print. */
export function hrPrintedLine({ printedAt = null, printedBy = null } = {}) {
  return printedLine({ printedOn: printedAt ? formatManilaDate(printedAt) : null, printedBy });
}

/** One half-sheet form. Escapes every value it is given (the brand mark and our own markup stay as they are). Exported so the live preview can render a single form outside the paired-sheet layout if it ever needs to. */
export function formHTML(d, { printed = '', page = 1, pages = 1, forms } = {}) {
  const key = d.formKey;
  return '<div class="form">'
    + tgHeaderHtml(key, { number: d.recordNo, date: d.date ?? '', forms })
    + '<div class="head">'
    + '<div class="l"><div class="kind">' + esc(d.kind) + '</div><div class="who">' + esc(d.name) + '</div><div class="meta">' + esc(d.meta) + '</div>'
    + '<div class="company"><span class="k">Name of Company</span> ' + (d.company ? '<b>' + esc(d.company) + '</b>' : '<span class="companyblank"></span>') + '</div></div>'
    + '<div class="r"><div class="k">' + esc(d.bigK) + '</div>'
    + '<div class="big">' + esc(d.bigN) + '<em>' + esc(d.bigU) + '</em></div>'
    + '<div class="ledger">' + (d.ledger ? esc(d.ledger) : (d.requestedHours ? 'Requested <span class="strike">' + esc(d.requestedHours) + '</span> · credited ' + esc(d.bigN) + ' hrs' : '')) + '</div></div>'
    + '</div>'
    + '<div class="cols">'
    + '<div class="cL">'
    + '<div class="grid">' + d.fields.map(function (f) {
      return '<div class="f"><div class="k">' + esc(f.k) + '</div><div class="v ' + 'm' + '">' + esc(f.v) + '</div>' + (f.x ? '<div class="x">' + esc(f.x) + '</div>' : '') + '</div>';
    }).join('') + '</div>'
    + '<div class="rem"><div class="k">' + esc(d.remK) + '</div><p>' + esc(d.rem) + '</p></div>'
    + '</div>'
    + '<div class="cR">'
    + (d.outcome ? '<div class="blk"><div class="k">Outcome</div><div class="v"><span class="dot"></span>' + esc(d.outcome) + '</div></div>' : '')
    + '<div class="blk"><div class="k">HRD validation</div><div class="rows">'
    + d.hrd.map(function (h) { return '<div class="row"><span class="a">' + esc(h[0]) + '</span><span class="b2 m">' + esc(h[1]) + '</span></div>'; }).join('')
    + '</div></div>'
    + '</div></div>'
    + '<div class="band">'
    + '<div class="sigs n' + d.sigs.length + '">' + d.sigs.map(function (s) { return sigBlock({ ...s, role: esc(s.role), who: esc(s.who), title: esc(s.title), stamp: s.stamp ? esc(s.stamp) : s.stamp, signatureBase64: s.signatureBase64 ? esc(s.signatureBase64) : s.signatureBase64 }); }).join('') + '</div>'
    + '<div class="verify"><img class="qr" src="' + esc(d.qrDataUrl) + '" alt="QR Code" />'
    + '<div><div class="u m">' + esc(d.qrText) + '</div>'
    + '<div class="h">Scan for this record’s live status. Anyone may verify it; the reason and attachments open only for HR and the employee.</div></div></div>'
    + '</div>'
    + '<div class="note">' + esc(d.note) + '</div>'
    + tgFooterHtml(key, { number: d.recordNo, printed, page, pages })
    + '</div>';
}

/** The page name of sheet `n` (counting from 1): the paper's footer says which records are on it. */
const sheetPageName = (n) => `hr-sheet-${n}`;

/** The records on each sheet, `perSheet` to a sheet. */
export function groupIntoSheets(mappedData, perSheet) {
  const groups = [];
  for (let i = 0; i < mappedData.length; i += perSheet) groups.push(mappedData.slice(i, i + perSheet));
  return groups;
}

/** The `page` style that ties a sheet to its own footer boxes on paper. */
export const sheetPageStyle = (n) => `page: ${sheetPageName(n)}`;

/**
 * The paper's margin box, one named page to a sheet: only "Page X of Y". Each form on the sheet prints its own
 * footer (record number, print line, department) inside the sheet, so a form cut off the sheet is still whole.
 */
function sheetFootersCss(groups) {
  return groups.map((_, i) => tgPageCountBoxCss(sheetPageName(i + 1))).join('\n');
}

/** What the unused half of a sheet is called: the form's code, or its name when it has none. */
function blankLabel(key, forms) {
  const form = getTgForm(key, forms);
  return form.code || form.name;
}

/** The print's title, which the browser suggests as the file name. */
function hrTitle(forms) {
  const codes = ['leave', 'overtime', 'undertime'].map((key) => getTgForm(key, forms).code).filter(Boolean);
  if (codes.length === 0) return 'HR forms';
  const last = codes.pop();
  return codes.length ? `${codes.join(', ')} & ${last}` : last;
}

/**
 * Renders an ordered list of hydrated view models into the paired-sheet
 * markup that both the live Document Center preview and the final
 * print/export output share — pairing comes from `pairIntoSheets`, so the
 * two surfaces can never disagree about which forms land on which sheet.
 */
export function buildSheetsHtml(mappedData, opts = {}) {
  const printed = hrPrintedLine(opts);
  const sheets = pairIntoSheets(mappedData);
  return sheets.map((sheet, i) => {
    const foot = { printed, page: i + 1, pages: sheets.length, forms: opts.forms };
    const bottomHtml = sheet.bottom
      ? '<div class="land b">' + formHTML(sheet.bottom, foot) + '</div>'
      : '<div class="land b"><div class="blank">Blank ' + esc(blankLabel(sheet.top.formKey, opts.forms)) + '</div></div>';
    return '<div class="paper" style="' + sheetPageStyle(i + 1) + '">'
      + '<div class="land a">' + formHTML(sheet.top, foot) + '</div>'
      + bottomHtml
      + '<div class="cutline"></div>'
      + '</div>';
  }).join('');
}

/**
 * The full printable HTML document — same document the browser prints and the PDF export converts. No client-side
 * script: pairing and rendering are already resolved.
 *
 * `opts` says who printed it and when (`printedAt`, `printedBy`), and the Forms list's codes (`forms`). `layout` lets another arrangement of the same
 * forms (the four-to-a-sheet one) reuse this document: its `perSheet`, its sheets' markup, extra CSS and a script.
 */
export function buildPrintableDocument(mappedData, opts = {}, { perSheet = 2, sheetsHtml = null, extraCss = '', extraBody = '' } = {}) {
  const printed = hrPrintedLine(opts);
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<title>${esc(hrTitle(opts.forms))}</title>
<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Geist+Mono:wght@400;500;600&family=Geist:wght@400;500;600&family=Spectral:ital,wght@0,400;0,500;0,600;1,400&display=swap">
<style>
  :root {
    --page: #FFFFFF; --ink: #37352F; --ink-2: rgba(55, 53, 47, .70); --ink-3: rgba(55, 53, 47, .46);
    --line: rgba(55, 53, 47, .10); --line-2: rgba(55, 53, 47, .17); --tint: #F7F6F3;
    --serif: "Spectral", ui-serif, Georgia, "Times New Roman", serif;
    --sans: "Geist", ui-sans-serif, system-ui, "Segoe UI", Helvetica, Arial, sans-serif;
    --mono: "Geist Mono", ui-monospace, "SFMono-Regular", Consolas, monospace;
  }
  * { box-sizing: border-box; }
  body { background: var(--page); color: var(--ink); margin: 0; padding: 0; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
  @page { size: letter portrait; margin: 0 0 ${TG_FOOTER_MIN_MARGIN_MM}mm; }

  .paper { background: #FFFFFF; position: relative; width: 816px; height: ${PAPER_HEIGHT_PX}px; overflow: hidden; margin: 0 auto; }
  .land { position: absolute; left: 0; width: 816px; height: ${TOP_FORM_PX}px; }
  .land.a { top: 0; } .land.b { top: ${TOP_FORM_PX}px; height: ${LOW_FORM_PX}px; }

  .cutline { position: absolute; left: 0; right: 0; top: ${TOP_FORM_PX}px; border-top: 1px dashed #C6C1B8; }

  .form {
    --f-ink: #221F1A; --f-2: #4A463F; --f-3: #6E6A61;
    --f-rule: #C6C1B8; --f-hair: #E3E0D9; --f-well: #F2F0EA;
    width: 100%; height: 100%; padding: 28px 40px 2px;
    color: var(--f-ink); font-family: var(--sans); font-size: 12px; line-height: 1.4;
    display: flex; flex-direction: column;
  }
  .m { font-family: var(--mono); font-variant-numeric: tabular-nums; }
  .k { font-size: 7.5px; line-height: 1.3; font-weight: 500; letter-spacing: .155em; text-transform: uppercase; color: var(--f-3); }

  /* The shared TG header and footer (tgForm.js) take this form's own ink. */
  .form .tgh, .form .tgf { --ink: var(--f-ink); }

  .head { display: flex; align-items: flex-end; gap: 28px; padding: 15px 0 14px; border-bottom: 1px solid var(--f-rule); }
  .head .l { flex: 1 1 auto; min-width: 0; }
  .head .kind { font-size: 10.5px; line-height: 1.3; font-weight: 600; letter-spacing: .19em; text-transform: uppercase; color: var(--f-ink); }
  .head .who { font-family: var(--serif); font-size: 25px; font-weight: 500; letter-spacing: -.017em; line-height: 1.12; margin-top: 9px; }
  .head .meta { font-size: 10.5px; line-height: 1.3; color: var(--f-2); margin-top: 5px; letter-spacing: .002em; }
  .head .company { font-size: 9.5px; line-height: 1.3; color: var(--f-3); margin-top: 5px; }
  .head .company .k { display: inline; margin-right: 5px; }
  .head .company b { font-family: var(--mono); color: var(--f-ink); font-weight: 600; }
  .companyblank { display: inline-block; width: 130px; height: 1em; vertical-align: -3px; border-bottom: 1px solid var(--f-rule); }
  .head .r { flex: 0 0 auto; text-align: right; }
  .head .big { font-family: var(--mono); font-variant-numeric: tabular-nums; font-size: 31px; font-weight: 500; letter-spacing: -.035em; line-height: 1; margin-top: 8px; }
  .head .big em { font-style: normal; font-size: 12px; font-weight: 400; color: var(--f-2); margin-left: 6px; letter-spacing: 0; }
  .head .ledger { font-family: var(--mono); font-variant-numeric: tabular-nums; font-size: 9.5px; line-height: 1.3; color: var(--f-3); margin-top: 7px; letter-spacing: .01em; }
  .strike { text-decoration: line-through; text-decoration-thickness: 1px; text-underline-offset: 2px; }

  .cols { display: flex; gap: 24px; padding-top: 15px; flex: 1; min-height: 0; }
  .cL { flex: 1 1 auto; min-width: 0; min-height: 0; overflow: hidden; display: flex; flex-direction: column; }
  .cR { flex: 0 0 214px; padding-left: 24px; border-left: 1px solid var(--f-hair); display: flex; flex-direction: column; gap: 16px; }
  .grid { display: grid; grid-template-columns: repeat(3, 1fr); gap: 13px 20px; }
  .f .v { font-size: 12.5px; line-height: 1.3; font-weight: 500; margin-top: 4px; letter-spacing: -.004em; text-wrap: balance; }
  .f .x { font-size: 9.5px; line-height: 1.35; color: var(--f-3); margin-top: 2px; }
  /* The reason takes the column's full width and stops at five lines, so a long one can never run into the signatures. */
  .rem { margin-top: auto; padding-top: 13px; min-height: 0; }
  .rem p { margin: 6px 0 0; font-family: var(--serif); font-style: italic; font-size: 12px; line-height: 1.45; color: var(--f-2); display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 5; overflow: hidden; }

  .blk .v { font-size: 12px; line-height: 1.3; font-weight: 600; margin-top: 5px; display: flex; align-items: center; gap: 7px; letter-spacing: -.004em; }
  .dot { width: 5px; height: 5px; border-radius: 50%; background: var(--f-ink); flex: 0 0 5px; }
  .rows { margin-top: 8px; display: grid; gap: 7px; }
  .row { display: flex; flex-wrap: wrap; align-items: baseline; justify-content: space-between; gap: 10px; font-size: 10px; line-height: 1.3; }
  .row .a { color: var(--f-3); white-space: nowrap; }
  .row .b2 { font-weight: 500; text-align: right; white-space: nowrap; margin-left: auto; }

  .band { margin-top: 16px; padding-top: 14px; border-top: 1px solid var(--f-rule); display: flex; gap: 26px; align-items: flex-start; }
  .sigs { flex: 1; display: grid; gap: 22px; }
  .sigs.n2 { grid-template-columns: 1fr 1fr; }
  .sigs.n3 { grid-template-columns: repeat(3, 1fr); }
  .sig .plate { height: 30px; margin-top: 6px; border-bottom: 1px solid var(--f-rule); display: flex; align-items: flex-end; justify-content: center; padding-bottom: 2px; }
  .sig.awaiting .plate { background: var(--f-well); }
  .sig .who { margin-top: 6px; font-size: 10.5px; line-height: 1.3; font-weight: 600; letter-spacing: -.008em; }
  .sig .role { font-size: 7.5px; line-height: 1.3; letter-spacing: .08em; text-transform: uppercase; color: var(--f-3); margin-top: 3px; }
  .sig .stamp, .sig .pending { font-family: var(--mono); font-size: 7.5px; line-height: 1.3; margin-top: 4px; letter-spacing: .02em; }
  .sig .stamp { color: var(--f-2); }
  .sig .pending { color: var(--f-3); letter-spacing: .12em; text-transform: uppercase; }
  .sig .plate img { max-height: 24px; max-width: 100%; object-fit: contain; }
  .sig .plate .printed-name { font-family: var(--serif); font-size: 16px; font-weight: 500; font-style: italic; margin-bottom: 2px; color: var(--f-ink); }

  .verify { flex: 0 0 188px; display: flex; gap: 11px; }
  .qr { width: 52px; height: 52px; flex: 0 0 52px; }
  .verify .u { font-family: var(--mono); font-size: 7.5px; line-height: 1.5; color: var(--f-2); word-break: break-all; }
  .verify .h { font-size: 7.5px; line-height: 1.4; color: var(--f-3); margin-top: 5px; }
  .note { margin-top: 11px; padding-top: 8px; border-top: 1px solid var(--f-hair); font-size: 7.5px; line-height: 1.35; color: var(--f-3); letter-spacing: .03em; }

  .blank { position: absolute; inset: 0; display: grid; place-content: center; gap: 8px; text-align: center; font-family: var(--mono); font-size: 11px; letter-spacing: .2em; text-transform: uppercase; color: #A8A399; }
  ${tgFormCss('leave', { number: '', printed, ownFooter: true })}
  ${sheetFootersCss(groupIntoSheets(mappedData, perSheet))}
  ${extraCss}
</style>
</head>
<body>
  <div id="pages">${sheetsHtml ?? buildSheetsHtml(mappedData, opts)}</div>${extraBody}
</body>
</html>`;
}

/**
 * Maps raw records to print-ready view models and hydrates them with QR
 * codes and any stored signature images — the async, I/O-bound step shared
 * by the live preview (which needs it to render) and the final print/export
 * (which needs the same hydrated data, never a second fetch of it).
 */
export async function hydrateRecordsForPrint(records) {
  const mappedData = records.map(r => getFormType(r.type).buildViewModel(r));

  for (const d of mappedData) {
    const origin = window.location.hostname === 'localhost' ? 'http://localhost:5173' : 'https://t3ckgroup-erp.online';
    const verifyUrl = `${origin}/verify/${d.verificationToken}`;
    d.qrDataUrl = await QRCode.toDataURL(verifyUrl, { margin: 0, scale: 4, color: { dark: '#000000', light: '#FFFFFF' } });
    d.qrText = `${origin.replace(/^https?:\/\//, '')}/verify/${d.verificationToken}`;

    for (const s of d.sigs) {
      if (s.signaturePath) {
        try {
          const blob = await signatureService.downloadSignature(s.signaturePath);
          if (blob) {
            s.signatureBase64 = await new Promise((resolve, reject) => {
              const reader = new FileReader();
              reader.onloadend = () => resolve(reader.result);
              reader.onerror = reject;
              reader.readAsDataURL(blob);
            });
          }
        } catch (e) {
          console.warn("Failed to load signature for", s.who, e);
        }
      }
    }
  }

  return mappedData;
}

/**
 * Writes an already-composed document into a window the caller opened and
 * prints it: the browser's native print dialog, with no network call and no paid
 * conversion API ("Save as PDF" there covers a file). Every print fetches first
 * (the Forms list; the IPAS also refreshes from Odoo), so the caller opens the
 * window synchronously in the click, where a popup blocker allows it, then writes
 * into it when the document is ready.
 */
export function printIntoWindow(printWindow, html) {
  printWindow.document.open();
  printWindow.document.write(html);
  printWindow.document.close();

  // Print only once every picture on the page has loaded (or failed), so no page prints half-empty.
  // A short pause first lets fonts settle; the cap keeps a stuck image from holding the print forever.
  return new Promise((resolve) => {
    setTimeout(async () => {
      await waitForImages(printWindow.document, IMAGE_WAIT_MAX_MS);
      printWindow.print();
      resolve();
    }, FONT_SETTLE_MS);
  });
}

const FONT_SETTLE_MS = 750;
export const IMAGE_WAIT_MAX_MS = 15000;

/** Every <img> of the document, also the ones inside a shadow root (a Memo's Word pages). */
function imagesOf(doc) {
  const hosts = [...(doc?.querySelectorAll?.('[data-word-pages]') ?? [])];
  return [...(doc?.images ?? []), ...hosts.flatMap((host) => [...(host.shadowRoot?.querySelectorAll('img') ?? [])])];
}

/**
 * Resolves when every <img> in the document has loaded or failed, or after `maxMs`, whichever is first.
 * Never rejects: a broken picture must not stop the print.
 */
export function waitForImages(doc, maxMs = IMAGE_WAIT_MAX_MS) {
  const pending = imagesOf(doc).filter((img) => !img.complete);
  if (pending.length === 0) return Promise.resolve();
  return new Promise((resolve) => {
    let left = pending.length;
    const timer = setTimeout(resolve, maxMs);
    const done = () => {
      left -= 1;
      if (left <= 0) {
        clearTimeout(timer);
        resolve();
      }
    };
    for (const img of pending) {
      img.addEventListener('load', done, { once: true });
      img.addEventListener('error', done, { once: true });
    }
  });
}

/**
 * Opens the blank window a form will print into, with a "Preparing…" note. Call
 * it synchronously in the click so popup blockers allow it. Null when refused.
 */
export function openPrintWindow(label) {
  const printWindow = window.open('', '_blank');
  if (!printWindow) return null;
  printWindow.document.open();
  printWindow.document.write(
    `<!DOCTYPE html><title>${label}</title><body style="font-family:system-ui,sans-serif;color:#334155;padding:32px">Preparing the ${label} for printing…</body>`,
  );
  printWindow.document.close();
  return printWindow;
}

/** A Blob as a data URI, so a printed page holds the image without a link. */
export function blobToDataUrl(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onloadend = () => resolve(reader.result);
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
  });
}
