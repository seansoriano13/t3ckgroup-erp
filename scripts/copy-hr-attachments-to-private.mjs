#!/usr/bin/env node
/**
 * Copies the HR attachments that still sit on Cloudinary (leave, offset, undertime, overtime and LWOP
 * applications) into the private `hr-attachments` bucket, and points each row at its copy (#1620).
 *
 * Two steps, run apart, so the copy can be checked before anything is deleted:
 *
 *   1. COPY       node scripts/copy-hr-attachments-to-private.mjs [--apply]
 *      Downloads each Cloudinary file, uploads it to `<employee id>/<uuid>-<name>`, and replaces the row's
 *      descriptor with { path, bucket, name, type, bytes, migratedFrom }. `migratedFrom` is the original link.
 *   2. DELETE     node scripts/copy-hr-attachments-to-private.mjs --delete-originals [--apply]
 *      For copied descriptors only: checks the copy is in the bucket, then deletes the Cloudinary original
 *      (needs the Cloudinary secret) and drops `migratedFrom`. Never runs as part of step 1.
 *
 * DRY RUN BY DEFAULT: without --apply it reads rows and prints what it would do, and writes, uploads and
 * deletes nothing. With --apply it also needs --confirm-host=<the Supabase host>, so it cannot hit a
 * database by accident. Safe to run again: copied descriptors are skipped.
 *
 * Environment (a git-ignored env file, or the shell):
 *   SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY                       always
 *   CLOUDINARY_CLOUD_NAME, CLOUDINARY_API_KEY, CLOUDINARY_API_SECRET   only for --delete-originals --apply
 * Never point this at staging or production without Sean's go-ahead.
 */
import { createHash } from "node:crypto";
import { createClient } from "@supabase/supabase-js";
import {
  HR_ATTACHMENTS_BUCKET,
  HR_ATTACHMENT_TABLES,
  copiedDescriptor,
  needsCopy,
  needsOriginalDeleted,
  originalDeletedDescriptor,
  parseCloudinaryUrl,
  privatePathFor,
} from "./lib/hrAttachmentCopy.mjs";

const args = process.argv.slice(2);
const flag = (name) => args.includes(name);
const apply = flag("--apply");
const deleteStep = flag("--delete-originals");
const confirmHost = (args.find((a) => a.startsWith("--confirm-host=")) || "").split("=")[1];

const fail = (message) => {
  console.error(message);
  process.exit(1);
};

const { SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY } = process.env;
if (!SUPABASE_URL || !SUPABASE_SERVICE_ROLE_KEY) fail("Set SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY.");
const host = new URL(SUPABASE_URL).host;
if (apply && confirmHost !== host) fail(`--apply needs --confirm-host=${host} (the database this will write to).`);

const cloud = {
  name: process.env.CLOUDINARY_CLOUD_NAME,
  key: process.env.CLOUDINARY_API_KEY,
  secret: process.env.CLOUDINARY_API_SECRET,
};
if (deleteStep && apply && !(cloud.name && cloud.key && cloud.secret)) {
  fail("--delete-originals --apply needs CLOUDINARY_CLOUD_NAME, CLOUDINARY_API_KEY and CLOUDINARY_API_SECRET.");
}

const db = createClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, { auth: { persistSession: false } });
const bucket = db.storage.from(HR_ATTACHMENTS_BUCKET);

console.log(`${apply ? "APPLY" : "DRY RUN"} ${deleteStep ? "delete originals" : "copy"} on ${host}`);

async function download(url) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`download ${res.status}`);
  return { bytes: Buffer.from(await res.arrayBuffer()), type: res.headers.get("content-type") || "" };
}

async function copyOne(row, descriptor) {
  const path = privatePathFor(row.employee_id, descriptor);
  if (!apply) return { descriptor: copiedDescriptor(descriptor, path), done: false };
  const { bytes, type } = await download(descriptor.url);
  const { error } = await bucket.upload(path, bytes, { contentType: descriptor.type || type || "application/octet-stream", upsert: false });
  if (error) throw new Error(`upload: ${error.message}`);
  return { descriptor: copiedDescriptor(descriptor, path, bytes.length), done: true };
}

async function existsInBucket(path) {
  const slash = path.lastIndexOf("/");
  const { data, error } = await bucket.list(path.slice(0, slash), { search: path.slice(slash + 1), limit: 5 });
  if (error) throw new Error(`check: ${error.message}`);
  return (data || []).some((o) => o.name === path.slice(slash + 1));
}

async function deleteFromCloudinary(url) {
  const target = parseCloudinaryUrl(url);
  if (!target) throw new Error("not a Cloudinary link");
  if (target.cloudName !== cloud.name) throw new Error(`link is on cloud "${target.cloudName}", not ${cloud.name}`);
  const timestamp = Math.floor(Date.now() / 1000);
  const signature = createHash("sha1").update(`public_id=${target.publicId}&timestamp=${timestamp}${cloud.secret}`).digest("hex");
  const body = new URLSearchParams({ public_id: target.publicId, timestamp: String(timestamp), api_key: cloud.key, signature });
  const res = await fetch(`https://api.cloudinary.com/v1_1/${cloud.name}/${target.resourceType}/destroy`, { method: "POST", body });
  const json = await res.json().catch(() => ({}));
  // "not found" means it is already gone, which is the goal.
  if (!res.ok || !["ok", "not found"].includes(json.result)) throw new Error(json?.error?.message || `destroy ${res.status}`);
}

const totals = { rows: 0, files: 0, done: 0, failed: 0 };

for (const table of HR_ATTACHMENT_TABLES) {
  const { data: rows, error } = await db.from(table).select("id, employee_id, attachments").not("attachments", "is", null);
  if (error) fail(`${table}: ${error.message}`);

  for (const row of rows) {
    const list = Array.isArray(row.attachments) ? row.attachments : [];
    const wants = deleteStep ? needsOriginalDeleted : needsCopy;
    if (!list.some(wants)) continue;
    totals.rows += 1;

    const next = [];
    let changed = false;
    for (const d of list) {
      if (!wants(d)) {
        next.push(d);
        continue;
      }
      totals.files += 1;
      try {
        if (deleteStep) {
          if (apply) {
            if (!(await existsInBucket(d.path))) throw new Error("the copy is not in the bucket; original kept");
            await deleteFromCloudinary(d.migratedFrom);
          }
          console.log(`${apply ? "deleted " : "would delete "} ${table}/${row.id}: ${d.migratedFrom}`);
          next.push(apply ? originalDeletedDescriptor(d) : d);
          changed ||= apply;
        } else {
          const result = await copyOne(row, d);
          console.log(`${apply ? "copied " : "would copy "} ${table}/${row.id}: ${d.url} -> ${result.descriptor.path}`);
          next.push(apply ? result.descriptor : d);
          changed ||= apply;
        }
        totals.done += apply ? 1 : 0;
      } catch (e) {
        totals.failed += 1;
        console.error(`FAILED ${table}/${row.id}: ${e.message}`);
        next.push(d);
      }
    }

    if (changed) {
      const { error: updateError } = await db.from(table).update({ attachments: next }).eq("id", row.id);
      if (updateError) {
        totals.failed += 1;
        console.error(`FAILED to save ${table}/${row.id}: ${updateError.message}`);
      }
    }
  }
}

console.log(`${totals.rows} rows, ${totals.files} files, ${totals.done} done, ${totals.failed} failed.${apply ? "" : " Dry run: nothing was changed."}`);
process.exit(totals.failed ? 1 : 0);
