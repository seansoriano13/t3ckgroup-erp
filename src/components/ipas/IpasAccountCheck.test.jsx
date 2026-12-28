import { describe, expect, it, vi, beforeEach } from "vitest"
import { screen, waitFor } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { renderWithProviders } from "@/test/support"

const mocks = vi.hoisted(() => ({ recordCall: vi.fn(), confirm: vi.fn(), reject: vi.fn(), user: null }))

vi.mock("@/services/ipasAccountCheckService", () => ({
  ipasAccountCheckService: { recordCall: mocks.recordCall, confirm: mocks.confirm, reject: mocks.reject },
}))
vi.mock("@/context/AuthContext", () => ({ useAuth: () => ({ user: mocks.user }) }))

import IpasAccountCheck from "./IpasAccountCheck"

const buyer = { id: "buyer", accessRights: { purchasing: "full" } }
const payer = { id: "payer", accessRights: { finance: "full" } }
const called = { id: "c1", status: "called", spoke_to: "Ana", called_on: "2026-01-05", number_source: "an old quote", called_by: "buyer", called_by_name: "Bea" }
const show = (user, accountCheck, extra = {}) => {
  mocks.user = user
  return renderWithProviders(<IpasAccountCheck ipas={{ id: "i1", state: "open", canReadBankDetails: true, accountCheck, ...extra }} />)
}

describe("IpasAccountCheck", () => {
  beforeEach(() => {
    mocks.recordCall.mockReset().mockResolvedValue(null)
    mocks.confirm.mockReset().mockResolvedValue(null)
    mocks.reject.mockReset().mockResolvedValue(null)
  })

  it("says payment is stopped and takes the call from Purchasing", async () => {
    const user = userEvent.setup()
    show(buyer, { reason: "waiting", last4: "7890", check: null })
    expect(screen.getByText("Payment is stopped until this account is checked")).toBeInTheDocument()
    expect(screen.queryByRole("button", { name: "Confirmed" })).not.toBeInTheDocument()

    await user.click(screen.getByRole("button", { name: "Write down the call" }))
    expect(screen.getByRole("form", { name: "Write down the call" })).toHaveTextContent("never one from the message")
    await user.type(screen.getByLabelText(/Who you spoke to/), "Ana")
    await user.type(screen.getByLabelText(/Where the number came from/), "an old quote")
    await user.click(screen.getByRole("button", { name: "Save the call" }))
    await waitFor(() => expect(mocks.recordCall).toHaveBeenCalledWith("i1", expect.objectContaining({ spokeTo: "Ana", numberSource: "an old quote" })))
  })

  it("lets Finance confirm a call someone else wrote down", async () => {
    const user = userEvent.setup()
    show(payer, { reason: "called", last4: "7890", check: called })
    await user.click(screen.getByRole("button", { name: "Confirmed" }))
    await waitFor(() => expect(mocks.confirm).toHaveBeenCalledWith("c1"))
  })

  it("offers no confirm to the person who wrote down the call", () => {
    show({ ...payer, id: "buyer" }, { reason: "called", last4: "7890", check: called })
    expect(screen.queryByRole("button", { name: "Confirmed" })).not.toBeInTheDocument()
    expect(screen.getByText(/someone else in Finance confirms it/)).toBeInTheDocument()
  })

  it("asks before locking an account that isn't theirs", async () => {
    const user = userEvent.setup()
    show(payer, { reason: "waiting", last4: "7890", check: null })
    await user.click(screen.getByRole("button", { name: "This isn't their account" }))
    await user.click(await screen.findByRole("button", { name: "Lock the account" }))
    await waitFor(() => expect(mocks.reject).toHaveBeenCalled())
  })

  it("shows no banner when payment is open", () => {
    show(buyer, { reason: null, last4: "7890", check: null })
    expect(screen.queryByTestId("account-check-banner")).not.toBeInTheDocument()
  })
})
