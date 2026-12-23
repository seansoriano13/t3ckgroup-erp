/**
 * The hidden-from-navigation editor (#133-135). The rule itself
 * (isNavEntryVisible, subtractive-only) is proven in src/utils/permissions.test.js
 * and src/constants/navigation.test.js — this file is the surface: does the
 * editor list only what the toggles above currently permit, does toggling a
 * switch update the saved payload, and does Clear All reset it.
 */
import { describe, expect, it } from "vitest"
import { render, screen } from "@testing-library/react"
import { setupUser } from "@/test/support"
import EmployeeForm from "./EmployeeForm"
import { accessGroups, groupIdOf } from "@/test/accessGroups"

async function renderForm(props = {}) {
  const submitted = []
  const onSubmit = (data) => submitted.push(data)
  render(
    <>
      <EmployeeForm formId="test-form" onSubmit={onSubmit} accessGroups={accessGroups} {...props} />
      <button type="submit" form="test-form">
        Save
      </button>
    </>,
  )

  // Required fields the browser's own validation would otherwise block
  // submission on — filled here so each test can focus on the override editor.
  const user = setupUser()
  await user.type(screen.getByPlaceholderText("Employee Full Name"), "Test Employee")
  await user.type(screen.getByPlaceholderText("e.g. juan@t3ckgroup.com"), "test@t3ckgroup.test")

  return { submitted, user }
}

describe("EmployeeForm hidden-from-navigation editor", () => {
  // "Retail" is the group's own switch; a second one is the menu entry it permits.
  const retailEntries = () => screen.getAllByText("Retail").length - 1

  it("only lists entries the current toggles permit", async () => {
    await renderForm()

    // No Retail group: the Retail entry isn't offered as a thing to hide.
    expect(retailEntries()).toBe(0)
    // Dashboard, My Leaves and the Commission Dashboard (#1618) are permitted unconditionally.
    expect(screen.getByText("Dashboard")).toBeInTheDocument()
    expect(screen.getByText("My Requests")).toBeInTheDocument()
    expect(screen.getByText("Commission Dashboard")).toBeInTheDocument()
  })

  it("adds an entry to the offered list live when a group that permits it is picked", async () => {
    const { user } = await renderForm()

    expect(retailEntries()).toBe(0)

    await user.click(screen.getByRole("switch", { name: "Retail" }))

    expect(retailEntries()).toBe(1)
  })

  it("reads the groups an employee is in, not the switches on their record", async () => {
    await renderForm({ initialData: { id: "e1", has_retail_access: false }, initialGroupIds: [groupIdOf("retail")] })

    expect(retailEntries()).toBe(1)
  })

  it("toggling an entry off includes its key in the saved hiddenNavKeys", async () => {
    const { submitted, user } = await renderForm({ initialData: {} })

    const dashboardRow = screen.getByText("Dashboard").closest("div[class*='cursor-pointer']")
    await user.click(dashboardRow)
    await user.click(screen.getByRole("button", { name: "Save" }))

    expect(submitted[0].hiddenNavKeys).toContain("workspace.dashboard")
  })

  it("Clear all resets every hidden entry", async () => {
    const { submitted, user } = await renderForm({ initialData: { hiddenNavKeys: ["workspace.dashboard"] } })

    expect(screen.getByText("Clear all")).toBeInTheDocument()
    await user.click(screen.getByText("Clear all"))
    await user.click(screen.getByRole("button", { name: "Save" }))

    expect(submitted[0].hiddenNavKeys).toEqual([])
  })

  it("saves an empty hiddenNavKeys for a new employee by default", async () => {
    const { submitted, user } = await renderForm()

    await user.click(screen.getByRole("button", { name: "Save" }))

    expect(submitted[0].hiddenNavKeys).toEqual([])
  })
})

const picked = (data) => data.groupIds.slice().sort()

describe("EmployeeForm Access Groups", () => {
  it("shows the group picker in place of the switches, keeping Department Head as a switch", async () => {
    const { submitted, user } = await renderForm()

    expect(screen.getByTestId("access-group-picker")).toBeInTheDocument()
    await user.click(screen.getByText("Department Head"))
    await user.click(screen.getByRole("button", { name: "Save" }))

    expect(submitted[0].isHead).toBe(true)
  })

  it("starts a new employee in Task Flow only", async () => {
    const { submitted, user } = await renderForm()

    await user.click(screen.getByRole("button", { name: "Save" }))

    expect(picked(submitted[0])).toEqual([groupIdOf("task_flow")])
  })

  it("picks Retail for SALES and Bug Reports for IT, and either can be turned off", async () => {
    const rawCategories = [{ department: "OPERATIONS", subDepartment: "IT" }]
    const { submitted, user } = await renderForm({ rawCategories })
    const choose = async (current, option) => {
      await user.click(screen.getByText(current))
      await user.click(await screen.findByRole("button", { name: option }))
    }

    await choose("Set Department", "SALES")
    expect(screen.getByRole("switch", { name: "Retail" })).toBeChecked()

    await choose("SALES", "OPERATIONS")
    await choose("Set Sub-Dept", "IT")
    expect(screen.getByRole("switch", { name: "Bug Reports" })).toBeChecked()

    await user.click(screen.getByRole("switch", { name: "Retail" }))
    await user.click(screen.getByRole("button", { name: "Save" }))

    expect(picked(submitted[0])).toEqual([groupIdOf("bug_reports"), groupIdOf("task_flow")].sort())
  })

  it("sends what was added and removed for an existing employee", async () => {
    const { submitted, user } = await renderForm({ initialData: { id: "e1" }, initialGroupIds: [groupIdOf("sales")] })

    await user.click(screen.getByRole("switch", { name: "Sales" }))
    await user.click(screen.getByRole("switch", { name: "Finance" }))
    await user.click(screen.getByRole("button", { name: "Save" }))

    expect(submitted[0].addGroupIds).toEqual([groupIdOf("finance")])
    expect(submitted[0].removeGroupIds).toEqual([groupIdOf("sales")])
  })

  it("shows a group that may not be given as locked, with the reason, and leaves it as it was", async () => {
    const reason = "Only a Super Admin gives or takes Super Admin, leave management or Flow editor access."
    const { submitted, user } = await renderForm({
      initialData: { id: "e1" },
      initialGroupIds: [groupIdOf("flow_editor")],
      groupRefusals: { [groupIdOf("flow_editor")]: reason },
    })

    const locked = screen.getByRole("switch", { name: "Flow editor" })
    expect(locked).toHaveAttribute("aria-disabled", "true")
    expect(screen.getByRole("img", { name: `Locked: ${reason}` })).toHaveAttribute("tabindex", "0")
    await user.click(screen.getByText("Flow editor"))
    await user.click(screen.getByRole("button", { name: "Save" }))

    expect(submitted[0].groupIds).toContain(groupIdOf("flow_editor"))
    expect(submitted[0].removeGroupIds).toEqual([])
  })
})

describe("EmployeeForm Call Sign", () => {
  const callSignInput = () => screen.getByPlaceholderText("e.g. 101 (unique, optional)")

  it("saves the call sign typed beside the role", async () => {
    const { submitted, user } = await renderForm({ initialData: {} })

    await user.type(callSignInput(), "1203")
    await user.click(screen.getByRole("button", { name: "Save" }))

    expect(submitted[0].call_sign).toBe("1203")
  })

  it("shows the call sign an employee already has", async () => {
    await renderForm({ initialData: { call_sign: "101" } })
    expect(callSignInput()).toHaveValue("101")
  })

  it("starts a new employee with no call sign, and a null one reads as blank", async () => {
    const { submitted, user } = await renderForm({ initialData: { call_sign: null } })
    expect(callSignInput()).toHaveValue("")

    await user.click(screen.getByRole("button", { name: "Save" }))

    expect(submitted[0].call_sign ?? "").toBe("")
  })
})

describe("EmployeeForm defaults when a starting group changed (#1837)", () => {
  it("leaves out a group that was removed or no longer gives its own right", async () => {
    const changed = accessGroups
      .filter((g) => g.key !== "task_flow")
      .map((g) => (g.key === "retail" ? { ...g, rights: [] } : g))
    const { submitted, user } = await renderForm({ accessGroups: changed })

    await user.click(screen.getByText("Set Department"))
    await user.click(await screen.findByRole("button", { name: "SALES" }))
    await user.click(screen.getByRole("button", { name: "Save" }))

    expect(picked(submitted[0])).toEqual([])
  })
})
