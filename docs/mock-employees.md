# Mock employees (staging and local)

Test accounts for manual and AI-driven testing. They do not exist in production.
Sign in with **email + password** on the login page (not Google).

## Staging

- Email: the person in the Login column, with `@staging`, for example `dani@staging`, `101@staging`, `ayla@staging`.
- Password: `MOCK_STAGING_PASSWORD` in `.env.local` (ask Sean; never written in the repo, which is public). Change it with `node scripts/rotate-staging-test-passwords.mjs --apply` after editing `.env.local`.
- Every staging name ends in "(staging)", for example "Dani (staging)".
- Seed: `node scripts/seed-mock-employees.mjs` (needs `STAGING_DB_URL` in `.env.local`).

## Local stack

- Email: the person in the Login column, with `@local`, for example `dani@local`, `101@local`, `ayla@local`.
- Password: `local`
- Every local name ends in "(local)", for example "Dani (local)", so a local screen is never mistaken for the real one.
- Seed: `pnpm seed:mock:local` (same as `node scripts/seed-mock-employees.mjs --local`).

| Login | Mock role | Dept / Sub | Role | Access Groups |
|---|---|---|---|---|
| 101 | super-admin | SUPER ADMIN | SYSTEM ADMINISTRATOR | Super Admin |
| maey | sales-head | SALES | SALES DIRECTOR | Sales, Retail (and is a Head) |
| grace | sales-subhead | SALES / NGO | NGO TEAM LEAD | Sales, Retail (and is a Head) |
| dani | sales-exec | SALES / NGO | SALES EXECUTIVE | Sales, Retail |
| aldrin | sales-exec-2 | SALES / GOV | SALES EXECUTIVE | Sales, Retail |
| geane | hr | ADMIN / HR | HR OFFICER | HR |
| ysabelle | leave-manager | ADMIN / HR | HR ASSISTANT | Leave management |
| jen | admin-head | ADMIN / ADMIN | ADMIN MANAGER | Task Flow (and is a Head) |
| jelai | finance | ADMIN / FINANCE | ACCOUNTING STAFF | Task Flow, Finance |
| gracean | ops-head | OPERATIONS | OPERATIONS MANAGER | Task Flow (and is a Head) |
| ayla | purchaser | OPERATIONS / PURCHASING | PURCHASER | Purchasing, Task Flow |
| alvin | logistics | OPERATIONS / LOGISTICS | LOGISTICS ASSISTANT | Task Flow |
| oliver | technical | OPERATIONS / TECHNICAL | TECHNICIAN | Task Flow |
| sean | flow-editor | OPERATIONS / IT | IT STAFF | Flow editor |
| jade | plain | OPERATIONS / WAREHOUSE | WAREHOUSE STAFF | none |
| micko | purchaser-2 | OPERATIONS / PURCHASING | PURCHASER | Purchasing, Task Flow |
| 201 | approver | ADMIN / ADMIN | GENERAL MANAGER | Task Flow (and is a Head) |

Re-create or reset (passwords, Access Groups) any time with the seed commands above. The seed is safe to run again.
To add a role, add it to `MOCK` and `LOGINS` in that script and to this table.

**Local stack only (`--local`):** also puts the cast on the Transmittal staff lists (#251) — Warehouse: plain, Technical: technical, Logistics: logistics, Check by: ops-head (call sign 1001) + admin-head (call sign 102). It also fills the IPAS sign-off lists (1 and 3 Approved: admin-head; 7 Received: ops-head, Noted: sales-head, Checked and Approved: approver) and the Costing lists (Final Acquire: approver, Evaluation: ops-head). Super Admin is on no list, on purpose. Staging's lists are left alone. The purchasing browser stories (`docs/stories/purchasing/`) rely on this cast.
