// The Files list of the Your move panel (#Your Move files): every file the IPAS holds, grouped
// where it came from (the History's list, ipasFileList.js), plus each required file that is
// still missing, in the group it belongs to. Pure: it reads the shaped IPAS, its digest and the
// Chat's attachments. It only lists what the page already read, so it shows nobody a file
// the database didn't already give them.

import { buildIpasFileList, IPAS_FILE_GROUPS } from "@/utils/ipasFileList";
import { chargesLackingFile, fileRulesOf, requiredKindsByPart } from "@/utils/ipasDocuments";

/** The same name twice (two payments on one day) reads as a typo: say it once, with a count. */
function countSame(labels) {
  return [...new Set(labels)].map((label) => {
    const n = labels.filter((other) => other === label).length;
    return n > 1 ? `${label} (×${n})` : label;
  });
}

/**
 * `{ attached, missing, groups }`:
 *   attached  how many files the IPAS holds
 *   missing   the required files still to attach, as labels, in the rail's order
 *   missingCount  how many files those labels stand for (a "(×2)" label is two)
 *   groups    `[{ key, title, files: [{ ...file, required }], missing: [label] }]`, the
 *             History's groups in their order; a group shows when it has a file or a gap
 */
export function panelFiles({ ipas, digest, chatFiles = [] }) {
  const listed = buildIpasFileList(ipas, chatFiles);

  // A document whose kind is required for this Source (any part) marks its files as required.
  const required = requiredKindsByPart(fileRulesOf(ipas), ipas?.source);
  const requiredKinds = new Set(Object.values(required).flat().map((kind) => kind.id));
  const requiredDocs = new Set((ipas?.documents ?? []).filter((doc) => doc.kind_id && requiredKinds.has(doc.kind_id)).map((doc) => `doc:${doc.id}:`));
  const isRequired = (file) => [...requiredDocs].some((prefix) => file.key.startsWith(prefix));

  const byPart = digest?.docs?.missingByPart ?? {};
  const raw = {
    documents: [...(byPart.purchasing ?? []), ...(byPart.costing ?? []), ...(byPart.filing ?? [])],
    payments: byPart.finance ?? [],
    charges: chargesLackingFile(ipas).map((charge) => `${charge.kindLabel?.trim() || "Charge"} file`),
  };
  const gaps = { documents: countSame(raw.documents), payments: countSame(raw.payments), charges: countSame(raw.charges) };

  const filesByGroup = new Map(listed.map((group) => [group.key, group.files]));
  const groups = IPAS_FILE_GROUPS.map((group) => ({
    ...group,
    files: (filesByGroup.get(group.key) ?? []).map((file) => ({ ...file, required: isRequired(file) })),
    missing: gaps[group.key] ?? [],
  })).filter((group) => group.files.length > 0 || group.missing.length > 0);

  return {
    attached: listed.reduce((sum, group) => sum + group.files.length, 0),
    missing: [...gaps.documents, ...gaps.payments, ...gaps.charges],
    missingCount: raw.documents.length + raw.payments.length + raw.charges.length,
    groups,
  };
}

/** "Files: 6 attached, 2 missing", or "Files: none yet". */
export function filesSummary({ attached, missingCount }) {
  const parts = [];
  if (attached > 0) parts.push(`${attached} attached`);
  if (missingCount > 0) parts.push(`${missingCount} missing`);
  return `Files: ${parts.length > 0 ? parts.join(", ") : "none yet"}`;
}
