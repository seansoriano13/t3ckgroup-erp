import { beforeEach, describe, expect, it, vi } from "vitest"
import { screen } from "@testing-library/react"
import { renderWithProviders, setupUser } from "@/test/support"
import { confirmActionToast } from "@/components/ui/CustomToast"
import RateEmployeesModal from "./RateEmployeesModal"

vi.mock("@/components/ui/CustomToast", () => ({ confirmActionToast: vi.fn() }))

/** The rating form when a task was sent to its evaluator before everyone was done. */
const member = (id, name, status, grade) => ({ id, employee: { name }, task_description: "Count", status, grade })
const ratings = [
  { memberId: "m-1", grade: 4, gradeRemarks: "" },
  { memberId: "m-2", grade: 2, gradeRemarks: "" },
]

const open = (task) => {
  const onSubmit = vi.fn()
  renderWithProviders(<RateEmployeesModal isOpen onClose={vi.fn()} onSubmit={onSubmit} task={{ title: "Stock count", ...task }} />)
  return { onSubmit, button: screen.getByRole("button", { name: /Submit Ratings/ }) }
}

describe("RateEmployeesModal", () => {
  beforeEach(() => vi.clearAllMocks())

  it("submits at once when everyone is done and graded", async () => {
    const { onSubmit, button } = open({ status: "AWAITING_EVALUATION", members: [member("m-1", "Ana", "DONE", 4), member("m-2", "Ben", "DONE", 2)] })
    await setupUser().click(button)
    expect(onSubmit).toHaveBeenCalledWith(ratings)
    expect(confirmActionToast).not.toHaveBeenCalled()
  })

  it("asks first when a task sent early has a member who did not finish, then submits", async () => {
    const { onSubmit, button } = open({ status: "AWAITING_EVALUATION", members: [member("m-1", "Ana", "DONE", 4), member("m-2", "Ben", "PENDING", 2)] })
    await setupUser().click(button)

    expect(onSubmit).not.toHaveBeenCalled()
    const [title, message, , , confirm] = confirmActionToast.mock.calls[0]
    expect(title).toBe("Not everyone is done")
    expect(message).toBe("1 member did not finish. Submit the ratings anyway?")
    confirm()
    expect(onSubmit).toHaveBeenCalledWith(ratings)
  })

  it("names the missing grades too", async () => {
    const { button } = open({ status: "AWAITING_EVALUATION", members: [member("m-1", "Ana", "DONE", 0), member("m-2", "Ben", "PENDING", 0)] })
    await setupUser().click(button)
    expect(confirmActionToast.mock.calls[0][1]).toBe("1 member did not finish. 2 members have no grade. Submit the ratings anyway?")
  })

  it("stays shut on a task nobody sent", () => {
    const { button } = open({ status: "ACTIVE", members: [member("m-1", "Ana", "DONE", 4), member("m-2", "Ben", "PENDING", 2)] })
    expect(button).toBeDisabled()
    expect(screen.getByText("Cannot submit: Not all members are DONE")).toBeInTheDocument()
  })
})
