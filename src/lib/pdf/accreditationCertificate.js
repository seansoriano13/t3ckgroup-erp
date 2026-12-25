/**
 * The Certificate of Accreditation (#1550, spec #1547): one A4 landscape page, printed or saved as a PDF
 * from the browser. Pure: the facts in, the HTML out. Every value is escaped.
 */
import { APPLICANT_KIND_LABELS } from '../../constants/accreditation';
import { formatDateOnly } from '../../utils/formatDate';
import { MARK } from './brandMark';
import { escapeHtml as esc } from './sigBlock';

const CSS = `
  @page { size: A4 landscape; margin: 0; }
  * { box-sizing: border-box; }
  html, body { margin: 0; padding: 0; background: #fff; color: #221F1A; font-family: "Geist", -apple-system, "Segoe UI", Roboto, Arial, sans-serif; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
  .page { width: 297mm; height: 209mm; margin: 0 auto; padding: 12mm; }
  .frame { height: 100%; border: 1.5px solid #221F1A; outline: 1px solid #C6C1B8; outline-offset: 2.5mm; padding: 14mm 20mm; display: flex; flex-direction: column; align-items: center; text-align: center; }
  .mark svg { width: 22mm; height: auto; }
  h1 { margin: 8mm 0 0; font-family: "Spectral", Georgia, "Times New Roman", serif; font-size: 28pt; font-weight: 500; }
  .lead { margin: 8mm 0 0; font-size: 11pt; color: #4A463F; }
  .company { margin: 4mm 0 0; font-family: "Spectral", Georgia, "Times New Roman", serif; font-size: 24pt; overflow-wrap: anywhere; }
  .kind { margin: 2mm 0 0; font-size: 12pt; font-weight: 600; letter-spacing: .12em; text-transform: uppercase; }
  dl { margin: auto 0 0; display: flex; gap: 18mm; }
  dt { font-size: 8pt; letter-spacing: .14em; text-transform: uppercase; color: #6E6A61; }
  dd { margin: 1.5mm 0 0; font-size: 13pt; font-weight: 600; font-variant-numeric: tabular-nums; }
`;

export function buildAccreditationCertificate({ company_name, kind, certificate_number, approved_on, valid_until }) {
  const fact = (label, value) => `<div><dt>${label}</dt><dd>${esc(value)}</dd></div>`;
  return `<!DOCTYPE html><html><head><meta charset="utf-8"><title>${esc(certificate_number)}</title><style>${CSS}</style></head><body>`
    + '<div class="page"><div class="frame">'
    + `<div class="mark">${MARK}</div>`
    + '<h1>Certificate of Accreditation</h1>'
    + '<p class="lead">This certifies that</p>'
    + `<p class="company">${esc(company_name)}</p>`
    + `<p class="lead">is accredited by T3CKGROUP as a</p>`
    + `<p class="kind">${esc(APPLICANT_KIND_LABELS[kind] ?? kind)}</p>`
    + '<dl>'
    + fact('Certificate number', certificate_number)
    + fact('Approval date', formatDateOnly(approved_on))
    + fact('Valid until', formatDateOnly(valid_until))
    + '</dl></div></div></body></html>';
}
