/** #1961 — In now, Out today and the green dot, as the person looking sees them. */
import { Profiler } from "react"
import { act, screen, within } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { afterEach, describe, expect, it, vi } from "vitest"
import WhosIn from "./WhosIn.jsx"
import Avatar from "../Avatar"
import AvatarGroup from "../AvatarGroup"
import { whosInStore } from "../../lib/whosIn"
import { renderWithProviders } from "@/test/support"
import { stubRpc } from "@/test/msw/postgrest"
import { employeeService } from "../../services/employeeService"

vi.mock("@/context/AuthContext", () => ({ useAuth: () => ({ user: { id: "me" } }) }))

const PEOPLE = [
  { id: "e1", name: "Ana Sample" },
  { id: "e2", name: "Ben Sample" },
]

const show = () => {
  vi.spyOn(employeeService, "getAllEmployees").mockResolvedValue(PEOPLE)
  return renderWithProviders(<WhosIn />)
}
const region = (name) => screen.getByRole("region", { name })

describe("WhosIn", () => {
  afterEach(() => {
    act(() => whosInStore.reset())
    localStorage.clear()
  })

  it("says so when nobody is there, and that it isn't attendance", async () => {
    stubRpc("who_is_out_today", [])
    show()
    act(() => whosInStore.setPresent(new Set()))

    expect(within(region("In now")).getByText("Nobody is showing as in.")).toBeInTheDocument()
    expect(await within(region("Out today")).findByText("Nobody is out today.")).toBeInTheDocument()
    expect(screen.getByText("Shows who has the ERP open. It isn't attendance.")).toBeInTheDocument()
  })

  it("lists who is in with the dot, and who is out with nothing about the leave", async () => {
    stubRpc("who_is_out_today", [{ employee_id: "e2" }])
    show()
    act(() => whosInStore.setPresent(new Set(["e1"])))

    const inNow = region("In now")
    expect(await within(inNow).findByText("Ana Sample")).toBeInTheDocument()
    expect(within(inNow).getByText("In now", { selector: ".sr-only" })).toBeInTheDocument()
    const out = region("Out today")
    expect(await within(out).findByText("Ben Sample")).toBeInTheDocument()
    expect(out.textContent).not.toMatch(/SIL|LWOP|Offset|sick|vacation/i)
  })

  it("keeps Don't show me on the device", async () => {
    stubRpc("who_is_out_today", [])
    show()
    const toggle = screen.getByRole("switch", { name: "Don't show me" })

    await userEvent.click(toggle)

    expect(toggle).toBeChecked()
    expect(localStorage.getItem("erp_whos_in_hidden_me")).toBe("1")
  })
})

describe("the green dot", () => {
  afterEach(() => act(() => whosInStore.reset()))

  it("is on the pictures of people who are in, and words come with it", () => {
    renderWithProviders(
      <>
        <Avatar employeeId="e1" name="Ana Sample" />
        <AvatarGroup people={[PEOPLE[1]]} />
      </>,
    )
    expect(screen.queryByText("In now")).toBeNull()

    act(() => whosInStore.setPresent(new Set(["e1", "e2"])))

    expect(screen.getByTitle("Ana Sample, in now")).toBeInTheDocument()
    expect(screen.getByRole("img", { name: "Ben Sample, in now" })).toBeInTheDocument()
  })

  it("re-renders only the avatar of the person who came or went", () => {
    const renders = vi.fn()
    renderWithProviders(
      <>
        {PEOPLE.map((p) => (
          <Profiler key={p.id} id={p.id} onRender={renders}>
            <Avatar employeeId={p.id} name={p.name} />
          </Profiler>
        ))}
      </>,
    )
    renders.mockClear()

    act(() => whosInStore.setPresent(new Set(["e1"])))

    expect(renders.mock.calls.map(([id]) => id)).toEqual(["e1"])
  })
})
