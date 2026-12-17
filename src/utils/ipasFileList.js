import { formatDay } from "./ipasPayments";

/**
 * The Files list of the IPAS History (#1606): every file the IPAS holds, in one read-only list.
 * Pure: it reads the shaped IPAS and the Chat's attachments, and never throws on a row it can't use.
 *
 * Groups come in a fixed order; inside a group the newest file is first. A file whose source
 * doesn't know when it was added goes last in its group.
 *
 *   `{ key, title, files: [{ key, url, name, belongsTo, by, at, attachment }] }`
 *
 * `attachment` is set on Chat files only: the Chat opens a private file through a signed link.
 */
export const IPAS_FILE_GROUPS = [
  { key: "documents", title: "Documents" },
  { key: "compliance", title: "Compliance Requirements" },
  { key: "payments", title: "Payments" },
  { key: "charges", title: "Charges and freight" },
  { key: "chat", title: "Chat" },
];

const text = (value) => (typeof value === "string" && value.trim() ? value.trim() : null);

function newestFirst(files) {
  return [...files].sort((a, b) => {
    if (a.at && b.at) return String(b.at).localeCompare(String(a.at));
    if (a.at) return -1;
    if (b.at) return 1;
    return 0;
  });
}

/** Files from a source row: `{ id, url, fileName | file_name, at | created_at, by | creator }`. */
function fromFiles(prefix, files, belongsTo, fallbackBy = null) {
  return (Array.isArray(files) ? files : [])
    .filter((file) => text(file?.url))
    .map((file, index) => ({
      key: `${prefix}:${file.id ?? index}`,
      url: file.url,
      name: text(file.fileName) ?? text(file.file_name) ?? "File",
      belongsTo,
      by: text(file.by) ?? text(file.creator?.name) ?? fallbackBy,
      at: file.at ?? file.created_at ?? null,
      attachment: null,
    }));
}

export function buildIpasFileList(ipas, chatFiles = []) {
  const documents = (ipas?.documents ?? []).flatMap((doc) => fromFiles(`doc:${doc.id}`, doc.files, text(doc.label) ?? "Document"));

  const compliance = (ipas?.compliance_requirements ?? []).flatMap((row) =>
    fromFiles(`req:${row.id}`, row.files, text(row.kind?.label) ?? "Compliance Requirement"),
  );

  const payments = (ipas?.payments ?? []).flatMap((payment) =>
    fromFiles(`pay:${payment.id}`, payment.proofFiles, `Payment${payment.paid_on ? ` of ${formatDay(payment.paid_on)}` : ""}`, text(payment.creator?.name)).map(
      // A proof that was only a link (no file row) is as old as the payment.
      (file) => ({ ...file, at: file.at ?? payment.created_at ?? null }),
    ),
  );

  const charges = [
    ...(text(ipas?.freight_attachment_url)
      ? [{ key: "freight", url: ipas.freight_attachment_url, name: "Freight attachment", belongsTo: "Freight", by: null, at: null, attachment: null }]
      : []),
    ...(ipas?.charges ?? [])
      .filter((charge) => text(charge?.attachment_url))
      .map((charge) => ({
        key: `charge:${charge.id}`,
        url: charge.attachment_url,
        name: `${text(charge.kindLabel) ?? "Charge"} attachment`,
        belongsTo: `Charge${text(charge.kindLabel) ? ` · ${charge.kindLabel}` : ""}`,
        by: text(charge.creator?.name),
        at: charge.created_at ?? null,
        attachment: null,
      })),
  ];

  const chat = (chatFiles ?? []).map((file, index) => ({
    key: `chat:${file.messageId ?? index}:${index}`,
    url: file.attachment?.url ?? null,
    name: text(file.attachment?.name) ?? "Attachment",
    belongsTo: "Chat",
    by: text(file.by),
    at: file.at ?? null,
    attachment: file.attachment,
  }));

  const byGroup = { documents, compliance, payments, charges, chat };
  return IPAS_FILE_GROUPS.map((group) => ({ ...group, files: newestFirst(byGroup[group.key]) })).filter((group) => group.files.length > 0);
}
