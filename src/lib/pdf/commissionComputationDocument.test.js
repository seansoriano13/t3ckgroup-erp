import { describe, expect, it } from 'vitest';
import { buildCommissionComputationDocument } from './commissionComputationDocument';

const computation = {
  number: 7,
  clientName: 'Sample <b>Company</b>',
  projectTitle: 'Sample project',
  contractValue: 1000000,
  projectType: 'CP',
  vatPercent: 12,
  withholdingPercent: 8,
  poolPercent: 1,
  collectedOn: '2026-11-03',
  releasedOn: '',
  note: '',
  madeBy: 'Demo Boss',
  createdAt: '2026-12-01T02:00:00Z',
  updatedAt: null,
  departments: [
    {
      key: 'sales',
      name: 'Sales',
      percent: 50,
      parts: [
        { label: 'Deal Owner', percent: 60, names: ['Agent One'] },
        { label: 'Supporting Sales', percent: 20, names: ['Agent Two', 'Agent Three'] },
        { label: 'Sales Director', percent: 20, names: [] },
      ],
    },
    { key: 'operations', name: 'Operations', percent: 25, parts: [] },
    { key: 'administration', name: 'Administration', percent: 25, parts: [{ label: 'Department Reserve Fund', percent: 100, fund: true, names: [] }] },
  ],
};
const build = (over, options) => buildCommissionComputationDocument({ ...computation, ...over }, options);
const text = (html) => html.split('<body>')[1].replace(/<[^>]+>/g, '').replace(/\s+/g, ' ');

describe('the Commission Computation Sheet', () => {
  it('shows every step from the contract value to the pool', () => {
    const page = text(build());
    for (const part of ['CC-0007', '₱1,000,000.00', 'VAT (12%)', '(₱107,142.86)', '₱892,857.14', '(₱71,428.57)', '₱821,428.57', '₱8,214.29', 'Nov 3, 2026', 'Collaborative Project'])
      expect(page).toContain(part);
  });

  it('lists every share with its name, and says what has none', () => {
    const page = text(build());
    expect(page).toContain('Deal OwnerAgent One30%₱2,464.29');
    expect(page).toContain('Agent Two10%₱410.72');
    expect(page).toContain('Agent Three₱410.71');
    expect(page).toContain('Sales DirectorNo name yet10%');
    expect(page).toContain('No position set yet₱2,053.57');
    expect(page).toContain('Fund, never paid to a person');
    expect(page).toContain('Total Commission Pool₱8,214.29');
  });

  it('has the three signature lines, with who prepared it', () => {
    const page = text(build());
    expect(page).toContain('Prepared byDemo Boss');
    expect(page).toContain('Checked by');
    expect(page).toContain('Approved by');
  });

  it('leaves out an empty form code, and shows one that was given', () => {
    expect(build()).not.toContain('data-testid="tg-code-spot"');
    expect(build({}, { forms: { commissionComputation: { code: 'TG-20', revision: '' } } })).toContain('TG-20');
  });

  it('draws the figure in the colour style, with the same amounts and signature lines', () => {
    const html = build({}, { style: 'colour' });
    const page = text(html);
    expect(html).toContain('aria-label="How the Commission Pool splits"');
    expect(html).toContain('--indigo-9: #3e63dd');
    for (const part of ['Deal Owner₱2,464.29Agent One30%', 'Agent Two₱410.72', 'Agent Three₱410.71', 'No position set yet₱2,053.57', 'Kept as a fund', 'Less VAT 12% ₱107,142.86', 'Prepared byDemo Boss', 'Approved by'])
      expect(page).toContain(part);
    expect(build({ departments: [{ key: 'x', name: '<i>Odd</i>', percent: 100, parts: [{ label: '<b>P</b>', percent: 100, names: ['<u>N</u>'] }] }] }, { style: 'colour' })).not.toMatch(/<i>Odd|<b>P<|<u>N/);
  });

  it('says when nothing was released yet, and the date once it was', () => {
    expect(text(build())).toContain('Date releasedNot yet');
    expect(text(build({ releasedOn: '2026-12-05' }))).toContain('Date releasedDec 5, 2026');
  });

  it('prints what was typed as text, never as markup', () => {
    const html = build({ note: '<script>x</script>' });
    expect(html).toContain('Sample &lt;b&gt;Company&lt;/b&gt;');
    expect(html).not.toContain('<script>x');
  });
});
