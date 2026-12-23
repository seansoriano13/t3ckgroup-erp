/**
 * What a printed Memo says: the Memo and its signing list in, plain text out. Pure.
 *
 * `memo` is one of `memoService.list()` (its current Version on `version`), `rows` is `memoService.signingList()`:
 * who was asked to sign that same Version, as the Memos page shows them.
 */

import { audienceLabel } from '../../services/memoService';
import { formatManilaDate, formatManilaDateTime } from '../manilaDate';
import { printedLine } from './tgForm';

const byName = (a, b) => a.name.localeCompare(b.name);

const person = (row) => ({
  name: row.name,
  department: row.department || '—',
  status: row.signedAt ? 'Signed' : 'Not signed',
  signedOn: row.signedAt ? formatManilaDateTime(row.signedAt) : '—',
  signaturePath: row.signaturePath ?? null,
});

export function buildMemoViewModel(memo, rows, { printedAt = null, printedBy = null } = {}) {
  const version = memo.version;
  const signed = rows.filter((r) => r.signedAt).sort(byName).map(person);
  const notSigned = rows.filter((r) => !r.signedAt).sort(byName).map(person);
  return {
    number: memo.number,
    subject: version.subject,
    version: memo.current_version,
    postedOn: formatManilaDate(memo.posted_at),
    facts: [
      { label: 'From', value: memo.poster?.name ?? 'HR' },
      { label: 'For', value: audienceLabel(memo) },
      { label: 'Posted', value: formatManilaDateTime(memo.posted_at) },
      ...(memo.current_version > 1 ? [{ label: `Version ${memo.current_version} posted`, value: formatManilaDateTime(version.created_at) }] : []),
      ...(memo.edited_at ? [{ label: 'Edited', value: formatManilaDateTime(memo.edited_at) }] : []),
    ],
    body: version.body || '',
    signed,
    notSigned,
    total: rows.length,
    printed: printedLine({ printedOn: printedAt ? formatManilaDate(printedAt) : null, printedBy }),
  };
}
