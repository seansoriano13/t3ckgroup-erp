/**
 * The colour style of the Commission Computation Sheet: the left-to-right figure of the Computation tab
 * with every department open, and every position with its names in columns below.
 */
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { PaperLists, PaperZoom } from '../../components/sor/commission/zoom/PaperZoom';

/** The figure's colours on white paper. The print window has none of the app's own. */
export const COLOUR_PAPER_CSS = `
  :root {
    --indigo-9: #3e63dd; --cyan-9: #00a2c7; --tomato-9: #e54d2e; --plum-9: #ab4aba; --teal-9: #12a594; --gold-9: #978365;
    --background: #ffffff; --foreground: #221f1a; --mauve-3: #f2eff3; --mauve-5: #dfdce3; --mauve-6: #d0cdd7;
  }
  .cc-zoom { display: block; width: 100%; height: auto; margin: 2mm 0 3mm; font-family: var(--sans); font-variant-numeric: tabular-nums; }
  .cc-line { display: flex; justify-content: space-between; gap: 8px; white-space: nowrap; border-top: 1px solid var(--hair); border-bottom: 1px solid var(--hair); padding: 1.4mm 0; font-size: var(--t-fine); color: var(--ink-faint); }
  .cc-line b { color: var(--ink); font-weight: 600; font-variant-numeric: tabular-nums; }
  .cc-lists { columns: 3; column-gap: 6mm; }
  .cc-list { break-inside: avoid; margin: 0 0 3.2mm; }
  .cc-list h4 { display: flex; justify-content: space-between; gap: 6px; margin: 0 0 .6mm; padding-bottom: .8mm; border-bottom: 1.6px solid; font-size: 8.4pt; font-weight: 700; font-variant-numeric: tabular-nums; }
  .cc-row { display: grid; grid-template-columns: minmax(0, 1fr) auto; gap: 0 5px; padding: .7mm 0; border-bottom: 1px solid var(--hair); font-size: var(--t-table); font-variant-numeric: tabular-nums; break-inside: avoid; }
  .cc-row b { font-weight: 600; text-align: right; }
  .cc-row span { grid-column: 1; color: var(--ink-faint); font-size: var(--t-fine); overflow-wrap: anywhere; }
  .cc-row span.named { color: var(--ink); font-weight: 600; }
  .cc-row em { font-style: normal; text-align: right; font-size: var(--t-fine); color: var(--ink-faint); }
`;

/** `values` holds the rates; the amounts come from `result`. */
export const figureHtml = (result, values) => renderToStaticMarkup(createElement(PaperZoom, { result, values }));
export const listsHtml = (result) => renderToStaticMarkup(createElement(PaperLists, { result }));
