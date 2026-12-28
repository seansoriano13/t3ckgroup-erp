import { stubRpc } from "@/test/msw/server"

/**
 * The commission functions (#1612, ADR 0065) on the fake database: the test says what the database
 * answers, and gets back the arguments each call was made with. The figures and Privacy Masking are
 * proven on real Postgres in the policy tier (1612-commission-*.test.js), not here.
 */
export function stubCommissionRpc({ dashboard = null, sorView = null, wonProjects = null, conditions = null, readiness = null, releases = null, release = null, card = null, confirmations = null, followUp = [], person = null, taskSummary = null, notRegular = null, employment = { status: "Regular", regular: true }, kpiScore = null, kpiScores = null, kpiAccess = null, salesTarget = null, negligenceCases = { files: [], cases: [] }, negligenceCase = null } = {}) {
  const calls = []
  const answer = (name, value) =>
    stubRpc(name, (args) => {
      calls.push({ name, args })
      return value
    })
  answer("commission_dashboard", dashboard)
  answer("commission_sor_view", sorView)
  answer("commission_won_projects", wonProjects)
  answer("commission_set_manager_position", null)
  answer("commission_sor_conditions", conditions)
  answer("commission_release_readiness", readiness)
  answer("commission_tick_condition", null)
  answer("commission_undo_condition", null)
  answer("commission_record_warranty_return", null)
  answer("commission_releases", releases)
  answer("commission_release", release)
  answer("commission_create_release", release?.id ?? "release-new")
  answer("commission_set_release_cutoff", null)
  answer("commission_set_adjustment", null)
  answer("commission_set_line_aside", null)
  answer("commission_line_release", release?.id ?? null)
  answer("commission_release_card", card)
  answer("commission_release_confirmations", confirmations)
  answer("commission_follow_up_releases", followUp)
  answer("commission_mark_released", null)
  answer("commission_confirm_receipt", null)
  answer("commission_answer_dispute", null)
  answer("commission_person", person)
  answer("commission_task_summary", taskSummary)
  answer("commission_draft_not_regular", notRegular)
  answer("commission_person_employment", employment)
  answer("commission_kpi_score", kpiScore)
  answer("commission_kpi_scores", kpiScores)
  answer("commission_kpi_access", kpiAccess)
  answer("commission_set_grade_points", null)
  answer("commission_question_kpi_score", null)
  answer("commission_set_kpi_score", null)
  answer("commission_answer_kpi_question", null)
  for (const name of ["commission_set_kpi_bands", "commission_set_cut_start", "commission_propose_kpi_keep", "commission_agree_kpi_keep"]) answer(name, null)
  answer("commission_sales_target", salesTarget)
  answer("commission_set_sales_target", null)
  answer("commission_set_sales_target_bands", null)
  answer("commission_negligence_cases", negligenceCases)
  answer("commission_negligence_case", negligenceCase)
  answer("commission_file_negligence_case", "case-new")
  answer("commission_answer_negligence_case", null)
  answer("commission_withdraw_negligence_case", null)
  answer("commission_set_negligence_rates", null)
  return calls
}
