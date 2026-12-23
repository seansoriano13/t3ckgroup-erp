/**
 * The PDF stage of a yearly record (#1848): takes each run that waits, draws one PDF per signed record,
 * uploads them as zip files of the run and publishes it. Its clients are handed in: `db` is a service-role
 * Supabase client, `createEngine` opens the browser. The log is public, so it says totals and nothing else.
 */
import { randomUUID } from "node:crypto"
import { zipStored } from "../../supabase/functions/_shared/xlsx.js"
import { SafeError, safeMessage } from "../lib/backupSettings.mjs"

export const BUCKET = "yearly-records"

/** The forms, in the order they are made. The names are the folders in the zips. */
export const FORMS = [
  ["ipas", "IPAS"],
  ["s0_evaluations", "S0 Evaluations"],
  ["tsr", "Technical Service Reports"],
  ["transmittals", "Transmittals"],
  ["leave", "Leave"],
  ["overtime", "Overtime"],
  ["undertime", "Undertime"],
]

/** A zip is cut before this size, well under the bucket's 100 MB cap and the 50 MB a project may set. */
const PART_BYTES = 40 * 1024 * 1024

async function rpc(db, fn, args) {
  const { data, error } = await db.rpc(fn, args)
  if (error) throw new Error(error.message)
  return data
}

async function removeFiles(db, paths) {
  if (!paths?.length) return
  const { error } = await db.storage.from(BUCKET).remove(paths)
  // Left for the next publish, which asks again.
  if (!error) await rpc(db, "yearly_record_files_removed", { p_paths: paths })
}

/** The file a record's PDF gets: its number, and for time off (whose numbers can repeat) its id too. */
function fileName(record, taken) {
  const number = String(record.number).replace(/[\\/:*?"<>|\u0000-\u001f]/g, "-")
  const id = String(record.id).slice(0, 8)
  const name = record.table || taken.has(`${number}.pdf`) ? `${number}_${id}.pdf` : `${number}.pdf`
  taken.add(name)
  return name
}

/** The run is another job's, or already over. */
class Lost extends Error {}

async function makeForm({ db, engine, job, run, form, formName, position, partBytes }) {
  const records = await rpc(db, "yearly_record_pdf_records", { p_form: form, p_year: run.year })
  const failed = []
  const taken = new Set()
  let part = []
  let size = 0
  let parts = 0
  let made = 0

  const mine = async () => {
    if ((await rpc(db, "yearly_record_pdf_beat", { p_run_id: run.run_id, p_job: job })) !== true) throw new Lost()
  }
  const flush = async () => {
    if (!part.length) return
    parts += 1
    const module = `pdf_${form}_${parts}`
    const path = `${run.run_id}/${module}.zip`
    const bytes = zipStored(part)
    const fileId = await rpc(db, "yearly_record_pdf_part", {
      p_run_id: run.run_id,
      p_job: job,
      p_module: module,
      p_name: parts === 1 ? `${formName} PDFs` : `${formName} PDFs part ${parts}`,
      p_position: position * 1000 + parts,
      p_path: path,
    })
    const { error } = await db.storage.from(BUCKET).upload(path, bytes, { contentType: "application/zip", upsert: true })
    if (error) throw new SafeError("A zip could not be uploaded.")
    await rpc(db, "yearly_record_pdf_part_done", { p_file_id: fileId, p_job: job, p_count: part.length, p_bytes: bytes.length })
    made += part.length
    part = []
    size = 0
  }

  for (const record of records) {
    await mine()
    let pdf
    try {
      pdf = await engine.render(form, record)
    } catch (error) {
      if (error?.fatal) throw error
      failed.push(String(record.number))
      continue
    }
    if (part.length && size + pdf.length > partBytes) await flush()
    part.push({ name: `${formName}/${fileName(record, taken)}`, bytes: pdf })
    size += pdf.length
  }
  await mine()
  await flush()
  return { expected: records.length, made, failed }
}

async function makeRun({ db, createEngine, job, run, partBytes }) {
  let engine
  try {
    engine = await createEngine()
    const totals = { made: 0, failed: 0 }
    for (const [index, [form, formName]] of FORMS.entries()) {
      const { expected, made, failed } = await makeForm({ db, engine, job, run, form, formName, position: index + 1, partBytes })
      await rpc(db, "yearly_record_pdf_form", {
        p_run_id: run.run_id, p_job: job, p_form: form, p_name: formName, p_expected: expected, p_made: made, p_failed: failed,
      })
      totals.made += made
      totals.failed += failed.length
    }
    // A record or two that fails is listed; all of them failing means the stage cannot run.
    if (totals.failed && !totals.made) throw new SafeError("No PDF could be made.")
    await removeFiles(db, await rpc(db, "yearly_record_publish", { p_run_id: run.run_id }))
    return totals
  } finally {
    await engine?.close().catch(() => {})
  }
}

/** Works through every run that waits. Answers the totals. */
export async function runPdfJobs({ db, createEngine, log, partBytes = PART_BYTES }) {
  const totals = { runs: 0, failedRuns: 0, made: 0, failed: 0 }
  const job = randomUUID()
  for (;;) {
    const [run] = (await rpc(db, "yearly_record_pdf_claim", { p_job: job })) ?? []
    if (!run) break
    totals.runs += 1
    const started = Date.now()
    try {
      const { made, failed } = await makeRun({ db, createEngine, job, run, partBytes })
      totals.made += made
      totals.failed += failed
    } catch (error) {
      totals.failedRuns += 1
      if (error instanceof Lost) {
        log("A record was taken over or stopped. Left as it is.")
        continue
      }
      log(`A record failed. ${safeMessage(error)}`)
      // The whole message stays in the private database, for the Super Admin.
      await removeFiles(db, await rpc(db, "yearly_record_fail", { p_run_id: run.run_id, p_file_id: null, p_error: String(error?.message ?? error) }))
    }
    log(`Took ${Math.round((Date.now() - started) / 1000)} seconds.`)
  }
  log(`Records worked on: ${totals.runs}. PDFs made: ${totals.made}. Could not be made: ${totals.failed}.`)
  return totals
}
