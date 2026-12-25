/**
 * "Super Admin" is a level of access, not a department (#1851): the employee and
 * category forms offer Executive instead. People still in the old department keep
 * it until HR moves them.
 */
import { describe, expect, it } from "vitest"
import { render, screen } from "@testing-library/react"
import { setupUser } from "@/test/support"
import EmployeeForm from "./EmployeeForm"
import CategoryForm from "./CategoryForm"

const rawCategories = [{ department: "SUPER ADMIN" }, { department: "ADMIN" }]
const rawEmployees = [{ department: "SUPER ADMIN" }, { department: "ADMIN" }]

async function renderForm(Form, props = {}) {
  const submitted = []
  render(
    <>
      <Form formId="dept-form" onSubmit={(d) => submitted.push(d)} rawCategories={rawCategories} rawEmployees={rawEmployees} {...props} />
      <button type="submit" form="dept-form">
        Save
      </button>
    </>,
  )
  return { submitted, user: setupUser() }
}

const openDepartments = (user) => user.click(screen.getByText("Set Department"))

async function fillRequired(user, Form) {
  if (Form === EmployeeForm) {
    await user.type(screen.getByPlaceholderText("Employee Full Name"), "Test Employee")
    await user.type(screen.getByPlaceholderText("e.g. juan@t3ckgroup.com"), "test@t3ckgroup.test")
  }
}

describe.each([
  ["EmployeeForm", EmployeeForm],
  ["CategoryForm", CategoryForm],
])("%s departments", (_name, Form) => {
  it("offers Executive and not Super Admin", async () => {
    const { user } = await renderForm(Form)

    await openDepartments(user)

    expect(screen.getByText("EXECUTIVE")).toBeInTheDocument()
    expect(screen.queryByText("SUPER ADMIN")).not.toBeInTheDocument()
  })

  it("saves a typed Super Admin as Executive", async () => {
    const { user, submitted } = await renderForm(Form, { initialData: { department: "", categoryId: "C-1", description: "d" } })
    await fillRequired(user, Form)

    await openDepartments(user)
    await user.click(screen.getByRole("button", { name: "+ Add New Department" }))
    await user.type(screen.getByPlaceholderText("e.g. LOGISTICS"), "super admin")
    await user.click(screen.getByRole("button", { name: "Save" }))

    expect(submitted[0].department).toBe("EXECUTIVE")
  })

  it("leaves a person or category not yet moved as it was", async () => {
    const { user, submitted } = await renderForm(Form, { initialData: { name: "N", email: "n@t3ckgroup.test", department: "SUPER ADMIN", categoryId: "C-1", description: "d" } })

    await user.click(screen.getByRole("button", { name: "Save" }))

    expect(submitted[0].department).toBe("SUPER ADMIN")
  })
})
