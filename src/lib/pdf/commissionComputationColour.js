/**
 * The colour style of the Commission Computation Sheet: the Commission dial of the Computation tab,
 * with each department called out beside it, and every position with its names in columns below.
 */
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { PaperDial, PaperLists } from '../../components/sor/commission/dial/PaperDial';

/** The dial's colours on white paper. The print window has none of the app's own. */
export const DIAL_PAPER_CSS = `
  :root {
    --indigo-9: #3e63dd; --cyan-9: #00a2c7; --tomato-9: #e54d2e; --plum-9: #ab4aba; --teal-9: #12a594; --gold-9: #978365;
    --dial-face: #fbfafc; --dial-face-light: #ffffff; --dial-well: #f4f2f6; --dial-well-light: #ffffff;
    --dial-tick: #a9a5b3; --dial-mark: #4a4753; --dial-number: #6b6875; --dial-waves: #c3bfcd; --dial-rim: #c9c6d2;
    --dial-shade: #ffffff; --dial-on-light: #17151c; --dial-empty: #dcd8e2;
  }
  .cc-dial { display: block; width: 100%; height: 88mm; overflow: visible; font-family: var(--sans); }
  .cc-line { display: flex; justify-content: space-between; gap: 8px; white-space: nowrap; border-top: 1px solid var(--hair); border-bottom: 1px solid var(--hair); padding: 1.4mm 0; font-size: var(--t-fine); color: var(--ink-faint); }
  .cc-line b { color: var(--ink); font-weight: 600; font-variant-numeric: tabular-nums; }
  .cc-lists { columns: 3; column-gap: 6mm; }
  .cc-list { break-inside: avoid; margin: 0 0 3.2mm; }
  .cc-list h4 { display: flex; justify-content: space-between; gap: 6px; margin: 0 0 .6mm; padding-bottom: .8mm; border-bottom: 1.6px solid; font-size: 8.4pt; font-weight: 700; font-variant-numeric: tabular-nums; }
  .cc-row { display: grid; grid-template-columns: auto minmax(0, 1fr) auto; gap: 0 5px; padding: .7mm 0; border-bottom: 1px solid var(--hair); font-size: var(--t-table); font-variant-numeric: tabular-nums; break-inside: avoid; }
  .cc-row i { width: 6px; height: 6px; margin-top: 3px; border-radius: 1.5px; }
  .cc-row b { font-weight: 600; text-align: right; }
  .cc-row span { grid-column: 2; color: var(--ink-faint); font-size: var(--t-fine); overflow-wrap: anywhere; }
  .cc-row span.named { color: var(--ink); font-weight: 600; }
  .cc-row em { font-style: normal; text-align: right; font-size: var(--t-fine); color: var(--ink-faint); }
`;

export const dialHtml = (result) => renderToStaticMarkup(createElement(PaperDial, { result }));
export const listsHtml = (result) => renderToStaticMarkup(createElement(PaperLists, { result }));
