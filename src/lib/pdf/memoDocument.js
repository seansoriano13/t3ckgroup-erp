/**
 * The printed Memo as HTML, on A4 in the paper set every TG form uses (paperSet.js, tgForm.js):
 *
 *   Part 1   what HR posted: typed text (older Memos) on a TG sheet, then the file's pages and the pictures as they
 *            are (memoFilePages.js)
 *   Part 2   who signed and who has not: TG header, the Memo's facts, and the two lists, running over as many
 *            sheets as they need with the column heads repeated
 *
 * One footer runs under both parts: Memo number, print line, department, Page X of Y.
 *
 * Pure: a view model (memoViewModel.js) and loaded pages in, a complete document string out. Everything typed goes
 * through `escapeHtml`.
 */

import { PAPER_CSS } from './paperSet';
import { buildMemoPagesHtml, MEMO_PAGES_CSS } from './memoFilePages';
import { escapeHtml as esc, isSignatureData } from './sigBlock';
import { tgFooterHtml, tgFormCss, tgHeaderHtml } from './tgForm';

const MEMO_CSS = `
  .memo-text { white-space: pre-wrap; overflow-wrap: anywhere; }
  .memo-list h3 { break-after: avoid; page-break-after: avoid; }
  .memo-list table { table-layout: fixed; }
  .memo-list td { vertical-align: middle; height: 6.4mm; overflow-wrap: anywhere; }
  .memo-list td.name { font-weight: 600; }
  .memo-list td.m { font-size: var(--t-fine); white-space: nowrap; }
  .memo-list td.sign { padding: 1px 0; }
  .memo-list td.sign img { display: block; height: 5.6mm; max-width: 100%; object-fit: contain; object-position: left center; }
  .memo-list .sub { font-size: var(--t-micro); }
`;

const header = (vm, forms) => tgHeaderHtml('memo', { number: vm.number, date: vm.postedOn, note: vm.version > 1 ? `Version ${vm.version}` : '', forms });
const footer = (vm) => tgFooterHtml('memo', { number: vm.number, printed: vm.printed });

const facts = (vm) =>
  `<div class="hdr">${vm.facts.map((f) => `<div class="f"><span class="k">${esc(f.label)}</span><span class="v">${esc(f.value)}</span></div>`).join('')}</div>`;

/** The typed text of an older Memo, on its own TG sheet. */
function textSheet(vm, forms) {
  if (!vm.body) return '';
  return `<div class="sheet">${header(vm, forms)}
    <div class="head"><div class="l"><div class="kind">Memo</div><div class="who">${esc(vm.subject)}</div></div></div>
    ${facts(vm)}
    <p class="lede memo-text">${esc(vm.body)}</p>
    ${footer(vm)}</div>`;
}

const signature = (p) => {
  if (isSignatureData(p.signatureBase64)) return `<img src="${p.signatureBase64}" alt="">`;
  return p.signaturePath ? '<span class="sub">Image unavailable</span>' : '';
};

/** One list. Rows are numbered on through both lists, so the last number is the number of people asked. */
function listHtml(title, people, { from, total, empty }) {
  const rows = people
    .map(
      (p, i) => `<tr><td class="m">${from + i}</td><td class="name">${esc(p.name)}</td><td>${esc(p.department)}</td><td>${esc(p.status)}</td>
      <td class="m">${esc(p.signedOn)}</td><td class="sign">${signature(p)}</td></tr>`,
    )
    .join('');
  const table = `<table><thead><tr><th style="width:6%">No.</th><th style="width:27%">Employee</th><th style="width:19%">Department</th>
    <th style="width:10%">Status</th><th style="width:22%">Signed on</th><th style="width:16%">Signature</th></tr></thead><tbody>${rows}</tbody></table>`;
  return `<section class="sec memo-list"><h3><span>${esc(title)}</span><b>${people.length} of ${total}</b></h3>
    ${people.length ? table : `<div class="empty">${esc(empty)}</div>`}</section>`;
}

/** Part 2: everyone asked to sign this Version. */
function signingSheet(vm, forms) {
  const lists = vm.total
    ? `${listHtml('Signed', vm.signed, { from: 1, total: vm.total, empty: 'Nobody has signed yet.' })}
       ${listHtml('Not signed', vm.notSigned, { from: vm.signed.length + 1, total: vm.total, empty: 'Everyone has signed.' })}`
    : '<div class="empty">Nobody was asked to sign this Memo.</div>';
  return `<div class="sheet">${header(vm, forms)}
    <div class="head"><div class="l"><div class="kind">Memo signatures</div><div class="who">${esc(vm.subject)}</div></div>
      <div class="r"><div class="k">Signed</div><div class="big">${vm.signed.length}<em>of ${vm.total}</em></div></div></div>
    ${facts(vm)}
    ${lists}
    ${footer(vm)}</div>`;
}

/** The name the browser suggests for the saved PDF: "HR-2026-004_Dress-code", with "_v2" from the second Version on. */
export function memoPrintFileName(vm) {
  const subject = vm.subject.replace(/[\\/:*?"<>|]/g, '').trim().replace(/\s+/g, '-').slice(0, 80);
  return [vm.number, subject, vm.version > 1 ? `v${vm.version}` : ''].filter(Boolean).join('_');
}

/** The full printable document: the same HTML the browser prints and "Save as PDF" converts. `forms`: what the Forms list says (loadPrintedForms). */
export function buildMemoDocument(vm, pages = [], { forms } = {}) {
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<title>${esc(memoPrintFileName(vm))}</title>
<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Geist:wght@400;500;600;700&family=Geist+Mono:wght@400;500;600&family=Spectral:ital,wght@0,400;0,500;0,600;1,400;1,500&display=swap">
<style>${PAPER_CSS}${tgFormCss('memo', { number: vm.number, printed: vm.printed })}${MEMO_CSS}${MEMO_PAGES_CSS}</style>
</head>
<body>
${textSheet(vm, forms)}${buildMemoPagesHtml(pages)}${signingSheet(vm, forms)}
</body>
</html>`;
}
