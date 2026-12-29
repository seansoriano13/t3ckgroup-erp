/**
 * References on a chat message (#1958), driven through a record chat (the Transmittal's). What a
 * person may see of a record is the database's answer (chat_reference_cards), stubbed here.
 */
import { beforeEach, describe, expect, it, vi } from "vitest"
import { screen, waitFor } from "@testing-library/react"
import { MemoryRouter } from "react-router"
import { renderWithProviders, setupUser } from "@/test/support"
import { db } from "@/test/db/store"
import { makeEmployee, makeOpportunity } from "@/test/factories"
import { stubRpc } from "@/test/msw/server"
import TransmittalChat from "@/components/transmittals/TransmittalChat"
import { findRecordLink } from "@/services/chatReferenceService"

let authUser
vi.mock("@/context/AuthContext", () => ({ useAuth: () => ({ user: authUser }) }))

const OPEN_ID = "11111111-1111-4111-8111-111111111111"
const SHUT_ID = "22222222-2222-4222-8222-222222222222"
const GONE_ID = "33333333-3333-4333-8333-333333333333"

let buyer, slipId

const card = (kind, id, over) => ({ kind, record_id: id, number: null, title: null, status: null, item_statuses: null, ...over })
const CARDS = {
  [OPEN_ID]: card("IPAS", OPEN_ID, { state: "open", number: "TGIPAS_900", title: "Demo ropes", status: "cancelled" }),
  [SHUT_ID]: card("MEMO", SHUT_ID, { state: "no_access" }),
  [GONE_ID]: card("TASK", GONE_ID, { state: "gone" }),
}
let cardCalls

beforeEach(() => {
  buyer = makeEmployee({ name: "Ben Cruz", accessRights: { purchasing: "full" } })
  slipId = db.seed("transmittals", {
    number: "TG03-1",
    origin: "purchasing",
    priority: "high",
    entity: "T3ck Trading",
    prepared_by: buyer.id,
    state: "draft",
  }).id
  authUser = { id: buyer.id, name: "Ben Cruz" }
  cardCalls = []
  stubRpc("transmittal_chat_people", () => [])
  stubRpc("chat_reference_cards", ({ p_refs }) => {
    cardCalls.push(p_refs)
    return p_refs.map((r) => CARDS[r.id]).filter(Boolean)
  })
})

const seedMessage = (recordRefs, at) =>
  db.seed("transmittal_messages", {
    transmittal_id: slipId,
    author_id: buyer.id,
    content: "",
    metadata: { recordRefs },
    created_at: at,
  })

const openChat = () =>
  renderWithProviders(
    <MemoryRouter>
      <TransmittalChat transmittalId={slipId} />
    </MemoryRouter>,
  )

describe("reference cards", () => {
  it("shows an open record, a private one and a deleted one, read in one call", async () => {
    seedMessage([{ kind: "IPAS", id: OPEN_ID }], "2026-11-01T00:00:00Z")
    seedMessage([{ kind: "MEMO", id: SHUT_ID }, { kind: "TASK", id: GONE_ID }], "2026-11-02T00:00:00Z")
    openChat()

    expect(await screen.findByText("TGIPAS_900")).toBeInTheDocument()
    expect(screen.getByText("Cancelled")).toBeInTheDocument()
    expect(screen.getByRole("link", { name: /TGIPAS_900/ })).toHaveAttribute("href", `/purchasing/ipas/${OPEN_ID}`)
    expect(screen.getByText("You can't open this one")).toBeInTheDocument()
    expect(screen.getByText("This record is gone.")).toBeInTheDocument()
    expect(cardCalls).toHaveLength(1)
    expect(cardCalls[0]).toHaveLength(3)
  })

  it("attaches a record found by search and sends it with no text, keeping only kind and id", async () => {
    const sor = makeOpportunity({ opportunity_no: "SOR-DEMO-7", project_title: "Demo harness" })
    const user = setupUser()
    openChat()

    await user.click(await screen.findByRole("button", { name: "Attach reference" }))
    await user.type(screen.getByLabelText("Number or title"), "harness")
    await user.click(await screen.findByRole("button", { name: /SOR-DEMO-7/ }))
    expect(screen.getByRole("list", { name: "References to send" })).toHaveTextContent("Demo harness")
    await user.click(screen.getByRole("button", { name: /send/i }))

    await waitFor(() => expect(db.rows("transmittal_messages")).toHaveLength(1))
    expect(db.rows("transmittal_messages")[0]).toMatchObject({
      content: "",
      metadata: { recordRefs: [{ kind: "SOR", id: sor.id }] },
    })
  })

  it("offers to turn a pasted address into a reference, and takes it out of the text", async () => {
    const user = setupUser()
    openChat()
    const box = await screen.findByLabelText("Message")
    await user.click(box)
    await user.paste(`${window.location.origin}/purchasing/ipas/${OPEN_ID}`)

    await user.click(await screen.findByRole("button", { name: "Attach as reference" }))
    expect(screen.getByRole("list", { name: "References to send" })).toHaveTextContent("TGIPAS_900")
    expect(box).toHaveValue("")
  })

  it("makes no offer for a pasted record the person can't open", async () => {
    const user = setupUser()
    openChat()
    await user.click(await screen.findByLabelText("Message"))
    await user.paste(`${window.location.origin}/memos?record=${SHUT_ID}`)

    await waitFor(() => expect(cardCalls).toHaveLength(1))
    expect(screen.queryByRole("button", { name: "Attach as reference" })).not.toBeInTheDocument()
  })
})

describe("findRecordLink", () => {
  const at = "https://erp.example"

  it("knows the ERP's record addresses", () => {
    expect(findRecordLink(`see ${at}/tasks?open=task:${OPEN_ID} please`, at)).toMatchObject({ kind: "TASK", id: OPEN_ID })
    expect(findRecordLink(`${at}/sors?record=${OPEN_ID}`, at)).toMatchObject({ kind: "SOR" })
    expect(findRecordLink(`${at}/purchasing?open=pr:${OPEN_ID}`, at)).toMatchObject({ kind: "PURCHASE_REQUEST" })
    expect(findRecordLink(`${at}/purchasing/transmittals/${OPEN_ID}`, at)).toMatchObject({ kind: "TRANSMITTAL" })
  })

  it("ignores other sites and pages that are not a record", () => {
    expect(findRecordLink(`https://elsewhere.example/sors?record=${OPEN_ID}`, at)).toBeNull()
    expect(findRecordLink(`${at}/purchasing/ipas/settings`, at)).toBeNull()
    expect(findRecordLink("no address here", at)).toBeNull()
  })
})
