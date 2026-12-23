import { stubRpc } from "@/test/msw/server"

/**
 * The commission functions (#1612, ADR 0064) on the fake database: the test says what the database
 * answers, and gets back the arguments each call was made with. The figures and Privacy Masking are
 * proven on real Postgres in the policy tier (1612-commission-*.test.js), not here.
 */
export function stubCommissionRpc({ dashboard = null, breakdown = null } = {}) {
  const calls = []
  const answer = (name, value) =>
    stubRpc(name, (args) => {
      calls.push({ name, args })
      return value
    })
  answer("commission_dashboard", dashboard)
  answer("commission_sor_breakdown", breakdown)
  return calls
}
