import { describe, expect, it } from "vitest"
import { selectNeedsMe } from "@/utils/needsMe"

/**
 * "Needs me today" on the Dashboard is the sidebar's counts as one list: the same
 * entries, the same pages, only the ones with something waiting.
 */
const groups = [
  { key: "workspace", links: [{ key: "workspace.memos", link: "/memos", badgeKey: "memos" }] },
  { key: "purchasing", links: [{ key: "purchasing.ipas", link: "/purchasing/ipas", badgeKey: "ipasForPayment", badgeLink: "/purchasing/ipas?view=payment_forecast" }] },
  {
    key: "approvals",
    links: [
      { key: "approvals.all", link: "/approvals/all", badgeKey: "allApprovals" },
      { key: "approvals.tasks", link: "/approvals/tasks", badgeKey: "taskApprovals" },
      { link: "/approvals/leaves", badgeKey: "leaveApprovals" },
      { key: "approvals.plain", link: "/approvals/plain" },
    ],
  },
]

describe("selectNeedsMe", () => {
  it("lists only what has something waiting, in sidebar order, opening the badge's page", () => {
    const items = selectNeedsMe(groups, { memos: 2, ipasForPayment: 4, allApprovals: 9, taskApprovals: 0, leaveApprovals: 3 })

    expect(items.map((i) => [i.label, i.count, i.href])).toEqual([
      ["Memos to sign", 2, "/memos"],
      ["IPAS waiting for payment", 4, "/purchasing/ipas?view=payment_forecast"],
      ["Time off and overtime to approve", 3, "/approvals/leaves"],
    ])
  })

  it("drops All approvals when an approval page has its own count, so nothing is counted twice", () => {
    const items = selectNeedsMe(groups, { allApprovals: 5, taskApprovals: 5 })
    expect(items.map((i) => i.badgeKey)).toEqual(["taskApprovals"])
  })

  it("keeps All approvals when it is the only place the waiting shows", () => {
    const items = selectNeedsMe(groups, { allApprovals: 1 })
    expect(items.map((i) => [i.label, i.href])).toEqual([["Approvals waiting on you", "/approvals/all"]])
  })

  it("is empty when nothing waits", () => {
    expect(selectNeedsMe(groups, {})).toEqual([])
  })

  it("adds a count that has no sidebar link, opening its own page", () => {
    expect(selectNeedsMe(groups, { sorsToTryAgain: 2 })).toEqual([
      { key: "sorsToTryAgain", badgeKey: "sorsToTryAgain", group: "sales", label: "Lost SORs to try again", count: 2, href: "/sors?tryAgain=due" },
    ])
  })
})
