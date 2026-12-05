import { beforeEach, describe, expect, it } from "vitest"
import { waitFor } from "@testing-library/react"
import { renderHookWithQuery } from "@/test/support"
import { makeCategory, makeEmployee, makeHead, makeTask } from "@/test/factories"
import { useProfileStats } from "@/pages/profile/useProfileStats"

describe("useProfileStats for a head", () => {
  let head, author

  beforeEach(() => {
    head = makeHead({ name: "Head" })
    author = makeEmployee({ name: "Author", department: head.department })
    makeCategory({ category_id: "IT-01", description: "Support" })
  })

  it("counts the tasks reported to them and the ones they graded", async () => {
    const base = { logged_by: author.id, category_id: "IT-01", reported_to: head.id }
    makeTask({ ...base, status: "AWAITING APPROVAL" })
    makeTask({ ...base, status: "INCOMPLETE" })
    makeTask({ ...base, status: "AWAITING APPROVAL", reported_to: author.id })
    makeTask({ ...base, status: "COMPLETED", evaluated_by: head.id })
    makeTask({ ...base, status: "COMPLETED", evaluated_by: author.id })

    const { result } = renderHookWithQuery(() => useProfileStats({ ...head, isHead: true }))

    await waitFor(() => expect(result.current.stats).toBeTruthy())
    expect(result.current.stats).toMatchObject({ primary: 2, secondary: 1 })
  })
})
