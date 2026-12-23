import { supabase } from "../lib/supabase"

/**
 * The yearly record (#1847): the records created in a year, as one Excel file per module and (#1848) zips of
 * the signed forms in PDF, in private storage.
 * The database checks Super Admin and writes the history lines; the yearly-record edge function makes the
 * Excel files and the download links, and a GitHub job the PDFs. Nothing is worked out here.
 */

/** An edge function's refusal comes as a response; its `error` text is the message to show. */
async function invoke(body) {
  const { data, error } = await supabase.functions.invoke("yearly-record", { body })
  if (!error) return data
  const said = await error.context?.json?.().catch(() => null)
  throw new Error(said?.error || error.message)
}

export const yearlyRecordService = {
  /** Every record that is current, being made or failed (`runs`), and the latest history (`events`). */
  async overview() {
    const { data, error } = await supabase.rpc("yearly_record_overview")
    if (error) throw new Error(error.message)
    return data ?? { runs: [], events: [] }
  },

  /** Starts a year's record. The files are then made on the server, whether or not this page stays open. */
  async make(year) {
    const { data: runId, error } = await supabase.rpc("yearly_record_start", { p_year: year })
    if (error) throw new Error(error.message)
    await invoke({ action: "run", runId })
    return runId
  },

  /** `[{ name, url }]` for one file of a record, or all of them. The links expire in 10 minutes. */
  async links(runId, fileId = null) {
    const { files } = await invoke({ action: "download", runId, fileId })
    return files.map((f) => ({ name: f.name, url: `${import.meta.env.VITE_SUPABASE_URL}${f.path}` }))
  },
}
