import { describe, expect, it, vi } from 'vitest';
import { buildPackingListHtml, loadPackingListPages, PACKING_PAGES_CSS } from './packingListPages';

const file = (id, name, mime) => ({ id, file_name: name, mime_type: mime, storage_path: `s/${id}` });
const blob = (type) => new Blob(['x'], { type });
const deps = (over = {}) => ({
  download: vi.fn(async () => blob('image/png')),
  toDataUrl: vi.fn(async () => 'data:image/png;base64,AAA'),
  renderPdf: vi.fn(async () => ['data:image/jpeg;base64,P1', 'data:image/jpeg;base64,P2']),
  ...over,
});

describe('loadPackingListPages', () => {
  it('returns nothing and loads no PDF renderer when there are no files', async () => {
    const d = deps();
    expect(await loadPackingListPages([], d)).toEqual([]);
    expect(d.renderPdf).not.toHaveBeenCalled();
  });

  it('keeps files in the order given and expands a PDF into its pages', async () => {
    const d = deps();
    const pages = await loadPackingListPages(
      [file('a', 'one.pdf', 'application/pdf'), file('b', 'photo.png', 'image/png')], d);
    expect(pages.map((p) => p.src)).toEqual(['data:image/jpeg;base64,P1', 'data:image/jpeg;base64,P2', 'data:image/png;base64,AAA']);
    expect(pages.map((p) => p.fileName)).toEqual(['one.pdf', 'one.pdf', 'photo.png']);
  });

  it('turns a missing file and a damaged PDF into pages naming them, and still prints the rest', async () => {
    const d = deps({
      download: vi.fn(async (path) => { if (path === 's/a') throw new Error('Object not found'); return blob('application/pdf'); }),
      renderPdf: vi.fn(async () => { throw Object.assign(new Error('x'), { name: 'PasswordException' }); }),
    });
    const pages = await loadPackingListPages(
      [file('a', 'gone.png', 'image/png'), file('b', 'locked.pdf', 'application/pdf'), file('c', 'ok.png', 'image/png')],
      { ...d, download: vi.fn(async (p) => { if (p === 's/a') throw new Error('nf'); return p === 's/b' ? blob('application/pdf') : blob('image/png'); }) });
    expect(pages.map((p) => p.problem ?? null)).toEqual(['could not be found or opened', 'is password-protected', null]);
    expect(pages[2].src).toBeTruthy();
  });
});

describe('buildPackingListHtml', () => {
  const pages = [
    { fileName: 'a.pdf', src: 'data:image/jpeg;base64,P1' },
    { fileName: 'bad.pdf', problem: 'is damaged' },
    { fileName: 'b.png', src: 'data:image/png;base64,AAA' },
  ];
  it('labels every page with the slip number and its place', () => {
    const html = buildPackingListHtml('TG03-526', pages);
    expect(html).toContain('TG03-526 · Packing List · page 1 of 3');
    expect(html).toContain('TG03-526 · Packing List · page 3 of 3');
    expect(html.match(/class="pk-sheet"/g)).toHaveLength(3);
    expect(html.indexOf('P1')).toBeLessThan(html.indexOf('bad.pdf'));
  });
  it('names a bad file on its page, escaped', () => {
    const html = buildPackingListHtml('TG03-1', [{ fileName: '<b>x</b>.pdf', problem: 'is damaged' }]);
    expect(html).toContain('&lt;b&gt;x&lt;/b&gt;.pdf');
    expect(html).toContain('is damaged');
  });
  it('says so when the list of files cannot be read, and prints nothing for no files', () => {
    expect(buildPackingListHtml('TG03-1', null)).toContain('could not be read');
    expect(buildPackingListHtml('TG03-1', [])).toBe('');
  });
});

describe('PACKING_PAGES_CSS', () => {
  it('prints each sheet inside the page margins, so none spills onto a second page', () => {
    const height = Number(PACKING_PAGES_CSS.match(/@media print \{ \.pk-sheet \{[^}]*height: ([\d.]+)mm/)[1]);
    expect(height).toBeLessThan(297 - 9 - 8);
  });
});
