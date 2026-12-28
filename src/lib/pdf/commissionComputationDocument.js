/**
 * The printed Commission Computation Sheet (ADR 0014), on the paper set every A4 form uses: the TG
 * header and footer, the steps from the contract value to the Commission Pool, who gets what in every
 * department, and the three signature lines. Two styles of the same form: `formal` (tables) and
 * `colour` (the left-to-right figure of the split, with every amount under it).
 *
 * Pure: a saved computation in, a document string out. Everything typed goes through `escapeHtml`.
 */
import { formatPHP } from '../../constants/sor';
import { computationNumber, computeCommission } from '../../utils/commissionComputation';
import { formatManilaDate } from '../manilaDate';
import { COLOUR_PAPER_CSS, figureHtml, listsHtml } from './commissionComputationColour';
import { getTgForm } from './formCodes';
import { PAPER_CSS } from './paperSet';
import { escapeHtml as esc } from './sigBlock';
import { printedLine, tgFooterHtml, tgFormCss, tgHeaderHtml } from './tgForm';

const FORM = 'commissionComputation';
const PROJECT_TYPES = { SSP: 'Single Salesperson Project', CP: 'Collaborative Project', STRATEGIC: 'Strategic Project' };

const EXTRA_CSS = `
  .cc td.amt, .cc th.amt { width: 32mm; }
  .cc td.pct, .cc th.pct { width: 20mm; }
  .cc tr.dept td { font-weight: 600; border-top: 1px solid var(--rule); border-bottom: 1px solid var(--rule); background: var(--wash); padding-left: 4px; }
  .cc tr.dept td.num { padding-right: 4px; }
  .cc tr.part td:first-child { padding-left: 4mm; }
  .cc tr.part td.num { padding-right: 4px; }
  .cc tfoot td.num { padding-right: 4px; }
  .cc .none { color: var(--ink-faint); font-style: italic; }
  .cc-steps tr.sum td { font-weight: 600; }
`;

const percent = (value) => `${Number(Number(value).toFixed(3))}%`;
const day = (iso) => (iso ? formatManilaDate(`${iso}T00:00:00+08:00`) : 'Not yet');
const fact = (label, value) => `<div class="f"><span class="k">${esc(label)}</span><span class="v">${esc(value)}</span></div>`;

function stepsHtml(c, r) {
  const rows = [
    ['Contract value, VAT included', r.contract, true],
    [`Less: VAT (${percent(c.vatPercent)})`, -r.vat],
    ['Amount without VAT', r.withoutVat, true],
    [`Less: withholding tax (${percent(c.withholdingPercent)})`, -r.withholding],
    ['Commissionable Revenue', r.commissionable, true],
    [`Commission Pool (${percent(c.poolPercent)} of Commissionable Revenue)`, r.pool, true],
  ];
  return `<table class="cc-steps"><tbody>${rows
    .map(([label, amount, sum]) => `<tr${sum ? ' class="sum"' : ''}><td>${esc(label)}</td><td class="num">${esc(amount < 0 ? `(${formatPHP(-amount)})` : formatPHP(amount))}</td></tr>`)
    .join('')}</tbody></table>`;
}

/** One part: a row for each of its names, or one row saying that nobody is named. Its share is of the whole pool. */
function partRows(part, department) {
  const share = percent((part.percent * department.percent) / 100);
  const row = (label, name, shown, amount) =>
    `<tr class="part"><td>${esc(label)}</td><td>${name}</td><td class="num pct">${esc(shown)}</td><td class="num amt">${esc(formatPHP(amount))}</td></tr>`;
  if (part.fund) return row(part.label, '<span class="none">Fund, never paid to a person</span>', share, part.amount);
  if (part.people.length === 0) return row(part.label, '<span class="none">No name yet</span>', share, part.amount);
  return part.people.map((p, i) => row(i === 0 ? part.label : '', esc(p.name), i === 0 ? share : '', p.amount)).join('');
}

function sharesHtml(r) {
  const body = r.departments
    .map(
      (d) => `<tr class="dept"><td colspan="2">${esc(d.name)}</td><td class="num pct">${esc(percent(d.percent))}</td><td class="num amt">${esc(formatPHP(d.amount))}</td></tr>
        ${d.parts.map((part) => partRows(part, d)).join('')}
        ${d.unassigned > 0 ? `<tr class="part"><td colspan="3"><span class="none">No position set yet</span></td><td class="num amt">${esc(formatPHP(d.unassigned))}</td></tr>` : ''}`,
    )
    .join('');
  return `<table class="cc"><thead><tr><th>Department and position</th><th>Name</th><th class="num pct">% of pool</th><th class="num amt">Amount</th></tr></thead>
    <tbody>${body}</tbody>
    <tfoot><tr><td colspan="3">Total Commission Pool</td><td class="num amt">${esc(formatPHP(r.pool))}</td></tr></tfoot></table>`;
}

const signature = (label, who = '') => `<div class="sig"><div class="k">${esc(label)}</div><div class="plate"></div><div class="who">${esc(who)}</div></div>`;

const formalBody = (computation, result) => `
  <section class="sec"><h3><span>Computation</span></h3>${stepsHtml(computation, result)}</section>
  <section class="sec"><h3><span>Distribution</span></h3>${sharesHtml(result)}</section>`;

/** The steps in one line, for the sheet that gives its room to the figure. */
const stepsLine = (c, r) =>
  `<div class="cc-line">${[
    ['Contract value', formatPHP(r.contract)],
    [`Less VAT ${percent(c.vatPercent)}`, formatPHP(r.vat)],
    [`Less withholding ${percent(c.withholdingPercent)}`, formatPHP(r.withholding)],
    ['Commissionable Revenue', formatPHP(r.commissionable)],
    ['Pool rate', percent(c.poolPercent)],
  ]
    .map(([label, value]) => `<span>${esc(label)} <b>${esc(value)}</b></span>`)
    .join('')}</div>`;

const colourBody = (computation, result) => `${figureHtml(result, { ...computation, released: !!computation.releasedOn })}${stepsLine(computation, result)}${listsHtml(result)}`;

/** The full printable document of one saved computation (commissionComputationService). */
export function buildCommissionComputationDocument(computation, { style = 'formal', printedOn = null, printedBy = null, forms } = {}) {
  const result = computeCommission(computation);
  const number = computationNumber(computation.number);
  const printed = printedLine({ printedOn, printedBy });
  const { code } = getTgForm(FORM, forms);
  const saved = formatManilaDate(computation.updatedAt ?? computation.createdAt);
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<title>${esc(number)}${code ? ` · ${esc(code)}` : ''}</title>
<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Geist:wght@400;500;600;700&family=Geist+Mono:wght@400;500;600&family=Spectral:ital,wght@0,400;0,500;0,600;1,400;1,500&display=swap">
<style>${PAPER_CSS}${EXTRA_CSS}${style === 'colour' ? COLOUR_PAPER_CSS : ''}${tgFormCss(FORM, { number, printed })}</style>
</head>
<body>
<div class="sheet dense">
  ${tgHeaderHtml(FORM, { number, date: saved, forms, blankCodes: false })}
  <div class="head">
    <div class="l"><div class="kind">Commission Computation Sheet</div><div class="who">${esc(computation.clientName)}</div>
      <div class="meta">${esc(computation.projectTitle)}</div></div>
    <div class="r"><div class="k">Commission Pool</div><div class="big">${esc(formatPHP(result.pool))}</div></div>
  </div>
  <div class="hdr">
    ${fact('Project Type', PROJECT_TYPES[computation.projectType] ?? computation.projectType)}
    ${fact('Date collected', day(computation.collectedOn))}
    ${fact('Date released', day(computation.releasedOn))}
  </div>
  ${style === 'colour' ? colourBody(computation, result) : formalBody(computation, result)}
  ${computation.note ? `<section class="sec"><h3><span>Note</span></h3><div class="pre">${esc(computation.note)}</div></section>` : ''}
  <div class="band"><div class="sigs n3">
    ${signature('Prepared by', computation.madeBy ?? '')}${signature('Checked by')}${signature('Approved by')}
  </div></div>
  ${tgFooterHtml(FORM, { number, printed })}
</div>
</body>
</html>`;
}
