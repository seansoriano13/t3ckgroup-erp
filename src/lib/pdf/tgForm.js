/**
 * The one header and one footer of every printed TG form (spec #1596, issue #1608).
 *
 *   tgHeaderHtml   company block, form name, form code and revision, record number, date
 *   tgFooterHtml   record number, "Printed date by name", department, "Page X of Y"
 *   tgFormCss      the stylesheet for both, on screen and on paper
 *
 * Paper size is never set here: each form keeps its own `@page { size }`. This
 * piece only adds page margin boxes to the page, so a form on A4 and a form on
 * letter use it unchanged.
 *
 * Page X of Y comes from the browser's print engine (`counter(page)` and
 * `counter(pages)` in `@page` margin boxes), so every sheet of a form that runs
 * over says it. On paper the footer is drawn in the bottom margin boxes and the
 * in-sheet footer stays (invisible) to keep its room, so the body and the signature
 * band sit where they always did. On screen (the previews) the in-sheet footer is
 * what shows, with the page counts the document knows.
 *
 * Two things a form must provide:
 *   - a bottom `@page` margin of at least TG_FOOTER_MIN_MARGIN_MM. A zero margin
 *     leaves a margin box nowhere to draw, and the footer disappears.
 *   - the browser's own "Headers and footers" print option switched off, as for
 *     every printout here, or the browser draws its own line over ours.
 *
 * Pure: strings in, strings out. Every value goes through `escapeHtml` in the
 * markup and through `cssString` in the page margin boxes.
 */

import { MARK } from './brandMark';
import { getTgForm } from './formCodes';
import { escapeHtml as esc } from './sigBlock';

/** The bottom `@page` margin the footer needs, in mm. */
export const TG_FOOTER_MIN_MARGIN_MM = 8;

/** A value as the inside of a CSS string: quotes, backslashes, line ends and `<` (so it can never close the style element) are escaped. */
export function cssString(value) {
  return String(value ?? '')
    .replace(/\\/g, '\\\\')
    .replace(/"/g, '\\"')
    .replace(/</g, '\\3C ')
    .replace(/\r?\n|\r/g, ' ');
}

/** "Printed Sep 15, 2026 by R. Cruz": the print line of the footer. Empty when nothing is known. */
export function printedLine({ printedOn = null, printedBy = null } = {}) {
  if (!printedOn) return printedBy ? `Printed by ${printedBy}` : '';
  return `Printed ${printedOn}${printedBy ? ` by ${printedBy}` : ''}`;
}

/** The empty or filled spot for a form code or revision: always the same width. */
const spot = (label, value) =>
  `<span class="tgh-c"><span class="k">${esc(label)}</span><span class="tgh-spot${value ? ' filled' : ''}" data-testid="tg-${esc(label.toLowerCase())}-spot">${esc(value)}</span></span>`;

/**
 * The header of one sheet.
 *
 * @param formKey   a key of TG_FORMS
 * @param opts.number     the record's number
 * @param opts.date       the record's date, already formatted
 * @param opts.note       a short mark after the date (a state, "Filing copy" goes in `numberHtml`)
 * @param opts.numberHtml extra, already escaped markup beside the number
 * @param opts.continued  true on a sheet that continues the form
 * @param opts.forms      the code and revision from the Forms list (loadPrintedForms)
 * @param opts.blankCodes false on a form that may go without a code: an empty code or revision is then left out
 */
export function tgHeaderHtml(formKey, { number, date = '', note = '', numberHtml = '', continued = false, forms, blankCodes = true } = {}) {
  const form = getTgForm(formKey, forms);
  const codes = [['Code', form.code], ['Rev', form.revision]].filter(([, value]) => blankCodes || value);
  const under = [date, note].filter(Boolean).map(esc).join(' · ');
  return `<div class="tgh">
    <span class="tgh-mark">${MARK}</span>
    <span class="tgh-org"><b>T3CKGROUP</b>${esc(form.department)} department</span>
    <span class="tgh-form"><span class="tgh-name">${esc(form.name)}${continued ? ' · continued' : ''}</span>
      <span class="tgh-codes">${codes.map(([label, value]) => spot(label, value)).join('')}</span></span>
    <span class="tgh-doc"><div class="t">${esc(number)}${numberHtml}</div><div class="s">${under || '&nbsp;'}</div></span>
  </div>`;
}

/**
 * The footer of one sheet, as the previews and the paper's spacing use it. `page` and `pages` are what the
 * document knows (a form of several sheets knows them); leave `pages` out when it can't, and the browser's
 * count on paper stays the only one.
 */
export function tgFooterHtml(formKey, { number, printed = '', page = 1, pages = 1 } = {}) {
  const form = getTgForm(formKey);
  return `<div class="tgf"><span>${esc(number)}</span><span class="mid">${esc(printed)}</span>
    <span class="r"><span class="tgf-dept">${esc(form.department)}</span><span class="tgf-sep"> · </span><span class="tgf-pg" data-page="${esc(page)}">Page ${esc(page)} of <span class="tgf-of">${esc(pages)}</span></span></span></div>`;
}

const BOX_FONT = '6.4pt "Geist Mono", ui-monospace, "SFMono-Regular", Consolas, monospace';

/**
 * The page margin boxes: the footer as the paper draws it, on every sheet. With a `pageName` the boxes belong to
 * the pages that name (`page: name` on their element) and carry that sheet's own number; a form that puts several
 * records on one sheet (the HR forms) uses this to say which records are on each sheet.
 */
export function tgMarginBoxesCss(formKey, { number, printed = '' }, pageName = '') {
  const form = getTgForm(formKey);
  const box = (pos, content, align) =>
    `@${pos} { content: ${content}; font: ${BOX_FONT}; color: #6E6A61; text-align: ${align}; vertical-align: top; padding: 1.6mm 13mm 0; white-space: nowrap; }`;
  return `@page${pageName ? ` ${pageName}` : ''} {
    ${box('bottom-left', `"${cssString(number)}"`, 'left')}
    ${box('bottom-center', `"${cssString(printed)}"`, 'center')}
    ${box('bottom-right', `"${cssString(form.department)} · Page " counter(page) " of " counter(pages)`, 'right')}
  }`;
}

/**
 * For a sheet that carries several forms (the HR forms): each form prints its OWN footer inside the sheet (so it
 * is still whole once the sheet is cut apart), and the page margin box carries only "Page X of Y".
 */
export function tgPageCountBoxCss(pageName = '') {
  return `@page${pageName ? ` ${pageName}` : ''} {
    @bottom-left { content: none; }
    @bottom-center { content: none; }
    @bottom-right { content: "Page " counter(page) " of " counter(pages); font: ${BOX_FONT}; color: #6E6A61; text-align: right; vertical-align: top; padding: 1.6mm 13mm 0; white-space: nowrap; }
  }`;
}

/**
 * The stylesheet of the header and footer. The look takes the paper's own variables where a form sets them
 * (`--ink`, `--rule` and so on) and falls back to the HR forms' (`--f-*`), so one piece draws on both.
 *
 * `number` and `printed` are the footer's values on paper; give them or the paper has no footer.
 * `ownFooter` is for a sheet of several forms: the in-sheet footer stays visible on paper (without its page-count
 * part) and the margin box says only "Page X of Y".
 */
export function tgFormCss(formKey, { number, printed = '', ownFooter = false }) {
  return `
  .tgh { display: flex; align-items: center; gap: 12px; padding-bottom: var(--s-2, 8px); border-bottom: 1px solid var(--rule, var(--f-rule, #C6C1B8)); }
  .tgh-mark { width: 27px; height: 23px; flex: none; color: var(--ink, var(--f-ink, #221F1A)); }
  .tgh-mark svg { width: 100%; height: 100%; display: block; }
  .tgh-org { font-size: 6.4pt; letter-spacing: .2em; text-transform: uppercase; color: var(--ink-faint, var(--f-3, #6E6A61)); line-height: 1.55; font-weight: 500; }
  .tgh-org b { display: block; font-size: 7.4pt; letter-spacing: .155em; color: var(--ink-mid, var(--f-2, #4A463F)); font-weight: 600; }
  .tgh-form { margin-left: auto; text-align: right; display: flex; flex-direction: column; align-items: flex-end; line-height: 1.45; }
  .tgh-name { font-size: 7.4pt; font-weight: 600; letter-spacing: .12em; text-transform: uppercase; color: var(--ink, var(--f-ink, #221F1A)); white-space: nowrap; }
  .tgh-codes { display: flex; gap: 10px; align-items: baseline; }
  .tgh-c { display: inline-flex; gap: 4px; align-items: baseline; }
  .tgh-c .k { font-size: 6.4pt; font-weight: 500; letter-spacing: .14em; text-transform: uppercase; color: var(--ink-faint, var(--f-3, #6E6A61)); }
  .tgh-spot { display: inline-block; width: 15mm; min-height: 1.3em; text-align: center; border-bottom: 1px solid var(--rule, var(--f-rule, #C6C1B8)); font-family: "Geist Mono", ui-monospace, Consolas, monospace; font-size: 7pt; color: var(--ink, var(--f-ink, #221F1A)); white-space: nowrap; }
  .tgh-c + .tgh-c .tgh-spot { width: 9mm; }
  .tgh-doc { text-align: right; line-height: 1.45; padding-left: 14px; border-left: 1px solid var(--hair, var(--f-hair, #E3E0D9)); min-width: 34mm; }
  .tgh-doc .t { font-size: 10pt; font-weight: 600; letter-spacing: .03em; font-family: "Geist Mono", ui-monospace, Consolas, monospace; }
  .tgh-doc .s { font-family: "Geist Mono", ui-monospace, Consolas, monospace; font-size: 7pt; color: var(--ink-faint, var(--f-3, #6E6A61)); }

  .tgf { display: grid; grid-template-columns: 1fr 1.6fr 1fr; align-items: start; gap: 12px; border-top: 1px solid var(--hair, var(--f-hair, #E3E0D9)); padding-top: 4px; font-size: 6.4pt; color: var(--ink-faint, var(--f-3, #6E6A61)); font-family: "Geist Mono", ui-monospace, Consolas, monospace; margin-top: auto; }
  .band + .tgf { margin-top: 0; }
  .tgf .mid { text-align: center; }
  .tgf .r { text-align: right; }
  /* On paper the margin boxes draw the footer; this one stays to hold its room, so the body and the signature band do not move. */
  ${ownFooter ? '@media print { .tgf-sep, .tgf-pg { display: none; } }' : '@media print { .tgf { visibility: hidden; } }'}
  ${ownFooter ? tgPageCountBoxCss() : tgMarginBoxesCss(formKey, { number, printed })}
`;
}

/** The margin boxes of a page that is not the form's own (a supplier's Packing List page): no TG footer, only the sheet's place in the whole print. */
export const TG_FOREIGN_PAGE_CSS = `
  @page foreign {
    @bottom-left { content: none; }
    @bottom-center { content: none; }
    @bottom-right { content: "Page " counter(page) " of " counter(pages); }
  }
`;
