import { describe, expect, it, vi } from 'vitest';
import { buildMemoDocument, memoPrintFileName } from './memoDocument';
import { buildMemoViewModel } from './memoViewModel';
import { buildMemoPagesHtml, fitPage, fitPicture, fitWordPage, loadMemoPages } from './memoFilePages';

const memo = (over = {}, version = {}) => ({
  id: 'm1', number: 'HR-2026-004', audience_all: true, audience_departments: [], current_version: 1,
  posted_at: '2026-12-10T01:30:00Z', edited_at: null, poster: { name: 'Hanna HR' }, ...over,
  version: { id: 'v1', version: 1, subject: 'Dress code', body: '', pdf_path: null, pdf_name: null, pictures: [], created_at: '2026-12-10T01:30:00Z', ...version },
});
const row = (name, signedAt = null, more = {}) => ({ id: name, name, department: 'Sales', signedAt, signaturePath: null, ...more });
const PRINT = { printedAt: '2026-12-23T02:00:00Z', printedBy: 'Hanna HR' };
const doc = (m, rows, pages) => buildMemoDocument(buildMemoViewModel(m, rows, PRINT), pages);

describe('the printed Memo', () => {
  it('prints the Memo first, then who signed and who has not', () => {
    const html = doc(memo(), [row('Zed Cruz'), row('Ana Reyes', '2026-12-10T02:30:00Z'), row('Ben Peña')], [
      { kind: 'pdf', src: 'data:image/jpeg;base64,P1', wide: false, width: 204, height: 288.5 },
    ]);
    const at = (text) => html.indexOf(text);
    expect(at('base64,P1')).toBeGreaterThan(-1);
    expect(at('base64,P1')).toBeLessThan(at('Memo signatures'));
    expect(at('Ana Reyes')).toBeLessThan(at('<span>Not signed</span>'));
    expect(at('<span>Not signed</span>')).toBeLessThan(at('Ben Peña'));
    expect(at('Ben Peña')).toBeLessThan(at('Zed Cruz'));
    expect(html).toContain('1<em>of 3</em>');
    // Manila time, wherever it is printed.
    expect(html).toContain('Dec 10, 2026 · 10:30 AM');
  });

  it('carries the header and footer every TG form has', () => {
    const html = doc(memo(), [row('Ana Reyes')]);
    expect(html).toContain('<span class="tgh-name">Memo</span>');
    expect(html).toContain('Human resources department');
    expect(html).toContain('data-testid="tg-code-spot"');
    expect(html).toContain('Printed Dec 23, 2026 by Hanna HR');
    expect(html).toContain('" of " counter(pages)');
  });

  it('escapes what people typed', () => {
    const html = doc(memo({}, { subject: '<img src=x>', body: '<script>1</script>' }), [row('<b>Ana</b>')]);
    expect(html).not.toMatch(/<img src=x>|<script>|<b>Ana/);
    expect(html).toContain('&lt;b&gt;Ana&lt;/b&gt;');
  });

  it('prints a signature picture, and says when one could not be fetched', () => {
    const vm = buildMemoViewModel(memo(), [
      row('Ana', '2026-12-10T02:30:00Z', { signaturePath: 'a.png' }),
      row('Ben', '2026-12-10T02:30:00Z', { signaturePath: 'b.png' }),
    ], PRINT);
    vm.signed[0].signatureBase64 = 'data:image/png;base64,AAAA';
    const html = buildMemoDocument(vm);
    expect(html).toContain('<img src="data:image/png;base64,AAAA"');
    expect(html.match(/Image unavailable/g)).toHaveLength(1);
  });

  it('says so when nobody, or everybody, has signed', () => {
    expect(doc(memo(), [row('Ana')])).toContain('Nobody has signed yet.');
    expect(doc(memo(), [row('Ana', '2026-12-10T02:30:00Z')])).toContain('Everyone has signed.');
    expect(doc(memo(), [])).toContain('Nobody was asked to sign this Memo.');
  });

  it('names the Version from the second one on, on the paper and in the file name', () => {
    expect(doc(memo(), [])).not.toContain('Version');
    const second = memo({ current_version: 2 });
    expect(doc(second, [])).toContain('Version 2');
    expect(memoPrintFileName(buildMemoViewModel(second, []))).toBe('HR-2026-004_Dress-code_v2');
    expect(memoPrintFileName(buildMemoViewModel(memo({}, { subject: 'A/B: "new" rules?' }), []))).toBe('HR-2026-004_AB-new-rules');
  });
});

describe('fitting the pages to A4', () => {
  it('fits a page of any size whole, and gives a landscape one a landscape sheet', () => {
    const letter = fitPage({ width: 612, height: 792 });
    expect(letter.wide).toBe(false);
    expect(letter.width).toBe(210);
    const long = fitPage({ width: 612, height: 936 });
    expect(long.height).toBe(288.5);
    expect(long.width).toBeLessThan(210);
    expect(fitPage({ width: 842, height: 595 })).toMatchObject({ wide: true, height: 201.5 });
  });

  it('fills the sheet with a large picture and does not blow up a small one', () => {
    expect(fitPicture({ width: 1600, height: 1000 })).toEqual({ width: 194, height: 121.25 });
    expect(fitPicture({ width: 500, height: 2500 }).height).toBe(279);
    expect(fitPicture({ width: 144, height: 72 })).toEqual({ width: 50.8, height: 25.4 });
  });

  it('shrinks a Word page that runs a little over, and lets a long one run on', () => {
    const page = { width: 794, pageHeight: 1123 };
    expect(fitWordPage({ ...page, height: 1123 }).flows).toBe(false);
    expect(fitWordPage({ ...page, height: 1200 }).flows).toBe(false);
    expect(fitWordPage({ ...page, height: 3000 })).toMatchObject({ flows: true, wide: false });
  });
});

describe('loadMemoPages', () => {
  const blob = new Blob(['x']);
  const deps = (over = {}) => ({
    download: vi.fn(async () => blob),
    toDataUrl: vi.fn(async () => 'data:image/png;base64,PIC'),
    renderPdf: vi.fn(async () => [{ src: 'data:image/jpeg;base64,P1', width: 595, height: 842 }, { src: 'data:image/jpeg;base64,P2', width: 842, height: 595 }]),
    renderWord: vi.fn(async () => ({ css: '.w{}', pages: [{ html: '<section>Word</section>', wide: false, flows: false, zoom: 1, width: 210 }] })),
    sizeOf: vi.fn(async () => ({ width: 1600, height: 1000 })),
    ...over,
  });

  it('puts the file before the pictures, and takes the edited picture, never the original', async () => {
    const d = deps();
    const pages = await loadMemoPages(
      { pdf_path: 'f/a', pdf_name: 'memo.pdf', pictures: [{ path: 'f/cropped', name: 'a.jpg', source: 'f/original', edit: {} }] }, d);
    expect(pages.map((p) => p.kind)).toEqual(['pdf', 'pdf', 'picture']);
    expect(d.download.mock.calls.flat()).toEqual(['f/a', 'f/cropped']);
  });

  it('draws a Word file as Word pages', async () => {
    const d = deps();
    const pages = await loadMemoPages({ pdf_path: 'f/a', pdf_name: 'memo.docx', pictures: null }, d);
    expect(pages).toHaveLength(1);
    expect(d.renderPdf).not.toHaveBeenCalled();
    expect(buildMemoPagesHtml(pages)).toContain('<section>Word</section>');
  });

  it('prints the rest when one part cannot be opened, and names it', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const d = deps({ renderPdf: vi.fn(async () => { throw Object.assign(new Error('x'), { name: 'PasswordException' }); }) });
    const pages = await loadMemoPages({ pdf_path: 'f/a', pdf_name: '<x>.pdf', pictures: [{ path: 'f/b', name: 'b.png' }] }, d);
    expect(pages.map((p) => p.kind)).toEqual(['problem', 'picture']);
    expect(buildMemoPagesHtml(pages)).toContain('<b>&lt;x&gt;.pdf</b>This part of the Memo is password-protected');
    warn.mockRestore();
  });
});
