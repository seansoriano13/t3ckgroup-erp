# ADR 0062 — Accreditation papers live in private storage, and applying is invite-only

## Status
Accepted (2026-12-07), grilled with the maintainer.

## Context

Lito asked for a Supplier Accreditation portal: outside companies send about 15 papers
(DTI/SEC, Mayor's Permit, BIR 2303, ITR, audited statements, bank certificate, a valid
ID of the signatory) and follow their status. Almost every other upload in the ERP goes
to Cloudinary through an unsigned preset, and every Cloudinary link is public: anyone
holding the URL opens the file without logging in. The obvious path would be to reuse it.

## Decision

Accreditation papers go to a private Supabase Storage bucket, opened only through
short-lived signed links, by the staff roles allowed to see each group or by the
applicant's own invite link. Nobody applies without an Accreditation Invite that
Purchasing sends: there is no open sign-up page.

Why:

- **These papers are personal and financial data.** IDs, tax returns and bank
  certificates behind a public link are a Data Privacy Act exposure. A leaked
  Cloudinary URL cannot be taken back.
- **Volume.** One applicant is about 15–30 MB, a few hundred suppliers several GB,
  renewed yearly. Cloudinary's free plan counts storage and downloads against the
  same small allowance; the company's Supabase Pro plan has room.
- **Invite-only stops spam** on the ERP's first page where outsiders upload files, and
  ties each existing supplier to its Odoo supplier from the start.

## Consequences

- The invite link shows the applicant its own saved bank details, locked and not
  selectable, so it can check what it typed (maintainer, 2026-12-23). The account number
  comes back as its last four only, because anyone holding the link can read the page,
  including Purchasing, who may copy the link. The bank name and account name are shown
  in full. Tax & Financial **files** never open from the link.
- Do not "tidy" accreditation uploads onto the shared Cloudinary upload helper.
- Space is managed by deleting replaced papers (30 days after the new one is approved)
  and a rejected application's files (after one year); the record itself stays.
- Suppliers need email to receive invites and updates, so the ERP gains an email
  service, sending from a no-reply address on the company domain.
