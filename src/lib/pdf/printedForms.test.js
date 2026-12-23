import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { makePrintableIpas } from '@/test/ipasPrint';

const { list, printIntoWindow } = vi.hoisted(() => ({ list: vi.fn(), printIntoWindow: vi.fn() }));
vi.mock('../../services/companyFormsService', () => ({ companyFormsService: { list } }));
vi.mock('../../services/signatureService', () => ({ signatureService: { downloadSignature: vi.fn() } }));
vi.mock('../../services/transmittalService', () => ({ transmittalService: {} }));
vi.mock('./htmlPrinter', async (load) => ({ ...(await load()), printIntoWindow }));

import { loadPrintedForms, readPrintedForms, PRINTED_FORMS_WAIT_MS } from './printedForms';
import { buildPrintableDocument } from './htmlPrinter';
import { buildQuadDocument } from './quadPrototype';
import { buildTG11ViewModel, buildTG12ViewModel, buildTG13ViewModel } from './formViewModel';
import { buildIpasDocument } from './ipasDocument';
import { buildIpasViewModel } from './ipasViewModel';
import { buildCanvassDocument } from './canvassDocument';
import { buildCanvassViewModel } from './canvassViewModel';
import { buildCostingMatrixDocument } from './costingMatrixDocument';
import { buildTransmittalDocument } from './transmittalDocument';
import { buildTransmittalViewModel } from './transmittalViewModel';
import { buildTsrDocument } from './tsrDocument';
import { buildTsrViewModel } from './tsrViewModel';
import { buildTsrHtml, printTsr } from './tsrPrinter';
import { buildMemoDocument } from './memoDocument';
import { buildCommissionComputationDocument } from './commissionComputationDocument';
import { TG_FORMS } from './formCodes';

const KEYS = ['ipas', 'canvass', 's0Evaluation', 'transmittal', 'tsr', 'leave', 'overtime', 'undertime', 'memo', 'commissionComputation'];
const rows = (code, revision) => KEYS.map((key) => ({ print_key: key, code, revision }));

const hr = (builder, type) => ({
  ...builder({ id: 'ab001234', type, date: '2026-08-20', startDate: '2026-08-20', hours: 8, status: 'APPROVED', employee: { name: 'Ana' } }),
  qrDataUrl: 'data:,', qrText: 'q',
});

const tsrRecord = {
  number: 'TSR_0007', item: 'Gate valve', transmittal: { number: 'TG03-525' }, line: null, sor: 'SOR-1', po: 'PO-99',
  units: [], evidence: [], checkedBy: { name: 'Ana', at: '2026-10-15T08:00:00Z' }, notedBy: null,
};

// Every printout, as the person printing gets it, from the list they are given.
const PRINTS = {
  ipas: (forms) => buildIpasDocument(buildIpasViewModel(makePrintableIpas()), { forms }),
  canvass: (forms) =>
    buildCanvassDocument(
      buildCanvassViewModel({
        canvass: { id: 'c1', number: 'CNV_0201', suppliers: [{ id: 's', supplier_name: 'S', currency: 'PHP' }], quotes: [], winners: [] },
        request: {}, lines: [{ id: 'l1', name: 'Bag', quantity: 1, unit: 'pc' }], people: {},
      }),
      { forms },
    ),
  s0Evaluation: (forms) =>
    buildCostingMatrixDocument({ number: 'S0_1', projectTitle: 'P', clientName: 'C', money: null, appendix: { lines: [] }, sheets: ['appendix'] }, { forms }),
  transmittal: (forms) =>
    buildTransmittalDocument(
      buildTransmittalViewModel({
        number: 'TG03-600', state: 'warehouse_checking', preparedOn: '2026-10-15', origin: 'purchasing', products: [], references: [],
        lines: [], stages: [], evidence: [], checkBy: { first: null, second: null },
      }),
      { forms },
    ),
  tsr: (forms) => buildTsrDocument(buildTsrViewModel(tsrRecord), { forms }),
  leave: (forms) => buildPrintableDocument([hr(buildTG11ViewModel, 'SIL')], { forms }),
  overtime: (forms) => buildPrintableDocument([hr(buildTG12ViewModel, 'OVERTIME')], { forms }),
  undertime: (forms) => buildPrintableDocument([hr(buildTG13ViewModel, 'UNDERTIME')], { forms }),
  memo: (forms) =>
    buildMemoDocument({ number: 'HR-1', subject: 'S', version: 1, postedOn: '', printed: '', body: '', facts: [], total: 0, signed: [], notSigned: [] }, [], { forms }),
  commissionComputation: (forms) =>
    buildCommissionComputationDocument({ number: 1, clientName: 'C', projectTitle: '', contractValue: 1, projectType: 'CP', vatPercent: 12, withholdingPercent: 8, poolPercent: 1, departments: [], createdAt: '2026-12-01T00:00:00Z' }, { forms }),
  'leave, four to a sheet': (forms) => buildQuadDocument([hr(buildTG11ViewModel, 'SIL')], { forms }),
};

const HELD = { transmittal: 'TG03', leave: 'TG-11', overtime: 'TG-12', undertime: 'TG-13', 'leave, four to a sheet': 'TG-11' };

// The Commission Computation Sheet leaves a blank code out instead of keeping a spot for it.
const NO_BLANK_SPOT = new Set(['commissionComputation']);

const spot = (html, which) => html.match(new RegExp(`data-testid="tg-${which}-spot">([^<]*)<`))?.[1];

beforeEach(() => {
  list.mockReset();
  printIntoWindow.mockReset();
});
afterEach(() => vi.useRealTimers());

describe.each(Object.entries(PRINTS))('the printed %s', (name, print) => {
  it('carries the code and revision the Forms list holds', async () => {
    list.mockResolvedValue(rows('QF-7', '3'));
    const html = print(await loadPrintedForms());
    expect(spot(html, 'code')).toBe('QF-7');
    expect(spot(html, 'rev')).toBe('3');
  });

  const blank = NO_BLANK_SPOT.has(name) ? undefined : '';

  it(blank === undefined ? 'leaves out a blank code and revision' : 'keeps an empty labelled spot for a blank code and revision', async () => {
    list.mockResolvedValue(rows(null, null));
    const html = print(await loadPrintedForms());
    expect(spot(html, 'code')).toBe(blank);
    expect(spot(html, 'rev')).toBe(blank);
  });

  it('prints the code the app holds when the list cannot be read', async () => {
    list.mockRejectedValue(new Error('offline'));
    const html = print(await loadPrintedForms());
    expect(spot(html, 'code')).toBe(HELD[name] ?? blank);
    expect(spot(html, 'rev')).toBe(blank);
  });
});

it('covers every form the app prints', () => {
  expect(Object.keys(PRINTS)).toEqual(expect.arrayContaining(Object.keys(TG_FORMS)));
});

describe('reading the list for a print', () => {
  it('gives up on a list that never answers, so printing goes on', async () => {
    vi.useFakeTimers();
    list.mockReturnValue(new Promise(() => {}));
    const read = loadPrintedForms();
    await vi.advanceTimersByTimeAsync(PRINTED_FORMS_WAIT_MS);
    await expect(read).resolves.toEqual({});
  });

  it('reads the list again for every print, so a change shows on the next one', async () => {
    list.mockResolvedValueOnce(rows('QF-1', null)).mockResolvedValueOnce(rows('QF-2', null));
    await printTsr(tsrRecord, { printWindow: {} });
    await printTsr(tsrRecord, { printWindow: {} });
    expect(printIntoWindow.mock.calls.map(([, html]) => spot(html, 'code'))).toEqual(['QF-1', 'QF-2']);
  });
});

describe('codes outside the header', () => {
  const withSlips = () => buildIpasViewModel({ ...makePrintableIpas(), slips: [{ number: 'TG03-11' }] });
  const set = { transmittal: { code: 'QF-7', revision: '' }, leave: { code: 'QF-8', revision: '' } };

  it('heads the IPAS table of Transmittals with the Transmittal code', () => {
    expect(buildIpasDocument(withSlips(), { forms: set })).toContain('<th>QF-7</th>');
    expect(buildIpasDocument(withSlips(), { forms: { transmittal: { code: '' } } })).toContain('<th>Transmittal</th>');
  });

  it('names the Transmittal file by its code, and by its number alone without one', () => {
    expect(PRINTS.transmittal(set)).toContain('<title>TG03-600 · QF-7</title>');
    expect(PRINTS.transmittal({ transmittal: { code: '' } })).toContain('<title>TG03-600</title>');
  });

  it('labels the unused half of an HR sheet and titles the HR print by the list', () => {
    expect(PRINTS.leave(set)).toContain('<div class="blank">Blank QF-8</div>');
    expect(PRINTS.leave(set)).toContain('<title>QF-8, TG-12 &amp; TG-13</title>');
    const none = { leave: { code: '' }, overtime: { code: '' }, undertime: { code: '' } };
    expect(PRINTS.leave(none)).toContain('<div class="blank">Blank Leave Request</div>');
    expect(PRINTS.leave(none)).toContain('<title>HR forms</title>');
  });
});

describe('the yearly record\'s strict read of the list (#1848)', () => {
  it('answers as a print does', async () => {
    list.mockResolvedValue(rows('TG-99', 'Rev 2'));
    await expect(readPrintedForms()).resolves.toEqual(await loadPrintedForms());
  });

  it('throws when the list cannot be read, so the record fails', async () => {
    list.mockRejectedValue(new Error('refused'));
    await expect(readPrintedForms()).rejects.toThrow('refused');
    await expect(buildTsrHtml(tsrRecord, { strict: true })).rejects.toThrow('refused');
  });
});
