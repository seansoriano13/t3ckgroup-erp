import { describe, expect, it } from 'vitest';
import { TG_FORMS } from './formCodes';
import { cssString, printedLine, tgFooterHtml, tgFormCss, tgHeaderHtml, tgPageCountBoxCss } from './tgForm';
import { buildPackingListHtml, PACKING_PAGES_CSS } from './packingListPages';
import { buildTransmittalDocument } from './transmittalDocument';
import { buildTransmittalViewModel } from './transmittalViewModel';
import { buildTsrDocument } from './tsrDocument';
import { buildTsrViewModel } from './tsrViewModel';
import { buildCanvassDocument } from './canvassDocument';
import { buildCanvassViewModel } from './canvassViewModel';
import { buildIpasDocument } from './ipasDocument';
import { buildIpasViewModel } from './ipasViewModel';
import { makePrintableIpas } from '@/test/ipasPrint';

const PRINT = { printedAt: '2026-11-11T02:00:00Z', printedBy: 'Ana <Cruz>' };

const transmittal = (lines = []) =>
  buildTransmittalDocument(
    buildTransmittalViewModel(
      {
        number: 'TG03-600', state: 'warehouse_checking', preparedOn: '2026-10-15', origin: 'purchasing', checkWarehouse: true,
        checkTechnical: false, priority: 'medium', entity: 'T3CK', products: [], references: [], lines, stages: [], evidence: [],
        checkBy: { first: null, second: null },
      },
      PRINT,
    ),
  );

const tsr = () =>
  buildTsrDocument(
    buildTsrViewModel(
      {
        number: 'TSR_0007', item: 'Gate valve', transmittal: { number: 'TG03-525' }, line: null, sor: 'SOR-1', po: 'PO-99',
        units: [{ serial: 'SN-1', verdict: 'pass', remark: '' }], evidence: [], checkedBy: { name: 'Ana', at: '2026-10-15T08:00:00Z' }, notedBy: null,
      },
      PRINT,
    ),
  );

const canvass = (suppliers = 1) =>
  buildCanvassDocument(
    buildCanvassViewModel(
      {
        canvass: {
          id: 'c1', number: 'CNV_0201', created_at: '2026-11-10T02:00:00Z', canReadMoney: false,
          suppliers: Array.from({ length: suppliers }, (_, i) => ({ id: `s${i}`, supplier_name: `S${i}`, currency: 'PHP', lead_time: '7 days' })),
          quotes: [], winners: [], noOtherSupplier: null,
        },
        request: { number: 'PR-1', title: 'Kit' },
        lines: [{ id: 'l1', name: 'Bag', description: null, brand: null, quantity: 1, unit: 'pc' }],
        people: { creator: { name: 'Ana' } },
      },
      PRINT,
    ),
  );

const ipas = () => buildIpasDocument(buildIpasViewModel(makePrintableIpas(), PRINT));

describe('the list of TG forms', () => {
  it('keeps the codes that print today and leaves the rest blank', () => {
    expect(TG_FORMS.transmittal.code).toBe('TG03');
    expect([TG_FORMS.leave.code, TG_FORMS.overtime.code, TG_FORMS.undertime.code]).toEqual(['TG-11', 'TG-12', 'TG-13']);
    for (const key of ['ipas', 'canvass', 's0Evaluation', 'tsr']) expect(TG_FORMS[key].code).toBe('');
    for (const form of Object.values(TG_FORMS)) expect(form.revision).toBe('');
  });
});

describe('the shared header', () => {
  it('shows the company block, form name, code and revision spots, number and date', () => {
    const html = tgHeaderHtml('transmittal', { number: 'TG03-600', date: 'Oct 15, 2026' });
    expect(html).toContain('T3CKGROUP');
    expect(html).toContain('Purchasing department');
    expect(html).toContain('Transmittal Form');
    expect(html).toMatch(/data-testid="tg-code-spot">TG03</);
    expect(html).toMatch(/data-testid="tg-rev-spot"><\/span>/);
    expect(html).toContain('TG03-600');
    expect(html).toContain('Oct 15, 2026');
  });

  it('prints a form with no code as an empty spot, which the same fixed width holds once filled in', () => {
    const html = tgHeaderHtml('ipas', { number: 'TGIPAS_050' });
    expect(html).toMatch(/data-testid="tg-code-spot"><\/span>/);
    expect(html).toMatch(/data-testid="tg-rev-spot"><\/span>/);
    const css = tgFormCss('ipas', { number: 'TGIPAS_050' });
    expect(css).toMatch(/\.tgh-spot \{[^}]*width: 15mm/);
  });

  it('escapes every value', () => {
    const html = tgHeaderHtml('ipas', { number: '<b>1</b>', date: '"x"', note: '<i>' });
    expect(html).not.toContain('<b>1</b>');
    expect(html).toContain('&lt;b&gt;1&lt;/b&gt;');
    expect(html).toContain('&quot;x&quot;');
  });

  it('says a sheet continues', () => {
    expect(tgHeaderHtml('canvass', { number: 'C', continued: true })).toContain('Canvass · continued');
  });

  it('fails loudly for a form that is not on the list', () => {
    expect(() => tgHeaderHtml('nope', { number: 'x' })).toThrow(/Unknown TG form/);
  });
});

describe('the shared footer', () => {
  it('carries the number, the print line, the department and the page', () => {
    const html = tgFooterHtml('tsr', { number: 'TSR_0007', printed: 'Printed Nov 11, 2026 by Ana', page: 2, pages: 3 });
    expect(html).toContain('TSR_0007');
    expect(html).toContain('Printed Nov 11, 2026 by Ana');
    expect(html).toContain('Technical');
    expect(html).toContain('Page 2 of <span class="tgf-of">3</span>');
  });

  it('draws Page X of Y on paper from the browser, in the bottom margin boxes, with every value as an escaped CSS string', () => {
    const css = tgFormCss('canvass', { number: 'A"B</style>', printed: 'Printed by "x"\nnext' });
    expect(css).toContain('counter(page)');
    expect(css).toContain('counter(pages)');
    expect(css).toMatch(/@bottom-left \{ content: "A\\"B\\3C \/style>"/);
    expect(css).toContain('Printed by \\"x\\" next');
    expect(css).not.toContain('</style>');
  });

  it('keeps its room on paper, so the body and the signature band do not move', () => {
    expect(tgFormCss('ipas', { number: 'x' })).toMatch(/@media print \{ \.tgf \{ visibility: hidden; \} \}/);
  });

  it('on a sheet of several forms, keeps each form footer on paper and lets the margin box say only the page count', () => {
    const css = tgFormCss('leave', { number: '', ownFooter: true });
    expect(css).not.toContain('visibility: hidden');
    expect(css).toContain('@media print { .tgf-sep, .tgf-pg { display: none; } }');
    expect(css).toContain('@bottom-right { content: "Page " counter(page) " of " counter(pages)');
    expect(css).toContain('@bottom-left { content: none; }');
    expect(tgPageCountBoxCss('hr-sheet-2')).toContain('@page hr-sheet-2 {');
  });

  it('builds the print line', () => {
    expect(printedLine({ printedOn: 'Nov 11, 2026', printedBy: 'Ana' })).toBe('Printed Nov 11, 2026 by Ana');
    expect(printedLine({ printedOn: 'Nov 11, 2026' })).toBe('Printed Nov 11, 2026');
    expect(printedLine()).toBe('');
    expect(cssString('a\\b')).toBe('a\\\\b');
  });
});

describe('each printout draws the shared header and footer', () => {
  const cases = [
    ['IPAS', ipas(), 'IPAS', 'TGIPAS_050'],
    ['Canvass', canvass(), 'Canvass', 'CNV_0201'],
    ['Transmittal', transmittal(), 'Transmittal Form', 'TG03-600'],
    ['TSR', tsr(), 'Technical Service Report', 'TSR_0007'],
  ];
  it.each(cases)('%s', (_label, html, name, number) => {
    expect(html).toContain('<div class="tgh">');
    expect(html).toContain(`<span class="tgh-name">${name}`);
    expect(html).toContain('data-testid="tg-code-spot"');
    expect(html).toContain('data-testid="tg-rev-spot"');
    expect(html).toContain('<div class="tgf">');
    expect(html).toMatch(/Printed Nov 11, 2026[^<]* by Ana &lt;Cruz&gt;/);
    expect(html).toContain('counter(page)');
    expect(html).toContain('counter(pages)');
    expect(html).toContain(`@bottom-left { content: "${number}"`);
    expect(html).not.toContain('class="rail"');
  });

  it('keeps TG03 on the Transmittal and leaves the others blank', () => {
    expect(transmittal()).toMatch(/data-testid="tg-code-spot">TG03</);
    for (const html of [ipas(), canvass(), tsr()]) expect(html).toMatch(/data-testid="tg-code-spot"><\/span>/);
  });

  it('tells each sheet of a form of two sheets its place', () => {
    const html = transmittal(Array.from({ length: 60 }, (_, i) => ({ id: `l${i}`, description: 'Pump', quantity: 1, unit: 'pcs' })));
    expect(html.match(/<div class="tgf">/g).length).toBeGreaterThan(1);
    expect(html).toContain('Page 1 of <span class="tgf-of">');
    expect(html).toContain('Page 2 of <span class="tgf-of">');
    expect(html).toContain('Transmittal Form · continued');
  });

  it('numbers the sheets of a Canvass that goes over to a second page', () => {
    const html = canvass(5);
    expect(html).toContain('Page 1 of <span class="tgf-of">2</span>');
    expect(html).toContain('Page 2 of <span class="tgf-of">2</span>');
  });
});

describe('Packing List file pages', () => {
  it('get no TG header or footer, and keep their caption', () => {
    const pages = [{ fileName: 'a.pdf', src: 'data:image/jpeg;base64,AA==' }, { fileName: 'a.pdf', src: 'data:image/jpeg;base64,AB==' }];
    const body = buildPackingListHtml('TG03-526', pages);
    expect(body).not.toContain('tgh');
    expect(body).not.toContain('tgf');
    expect(body).toContain('TG03-526 · Packing List · page 2 of 2');
    expect(PACKING_PAGES_CSS).toMatch(/\.pk-sheet \{ page: foreign;/);
    expect(PACKING_PAGES_CSS).toMatch(/@page foreign \{[^}]*@bottom-left \{ content: none; \}/);
    expect(PACKING_PAGES_CSS).toContain('counter(pages)');
  });
});
