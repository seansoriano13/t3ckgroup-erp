/**
 * The backup supplier on screen (#1998): the grid marks one and says why it lost, and the request
 * offers "Use the backup" on a line that can't be sourced or whose P0 is cancelled. Using it is the
 * ordinary winner pick. The database's rules are proven by the policy tier (1998-canvass-backup).
 */
import { beforeEach, describe, expect, it } from "vitest"
import { screen, waitFor, within } from "@testing-library/react"
import { renderWithProviders, setupUser } from "@/test/support"
import { db } from "@/test/db/store"
import { makeEmployee } from "@/test/factories"
import { stubPurchaseRequestItemRpcs } from "@/test/stubs/purchaseRequestItemRpc"
import { stubCanvassMoneyRpc } from "@/test/stubs/canvassRpc"
import { SampleAuthProvider } from "@/context/AuthContext"
import CanvassGrid from "./CanvassGrid"
import BackupOffers from "./BackupOffers"

const REQUEST = { id: "11111111-1111-4111-8111-111111111111" }
let buyer
let names

beforeEach(() => {
    buyer = makeEmployee({ name: "Test Buyer" })
    stubCanvassMoneyRpc(true)
    stubPurchaseRequestItemRpcs({ actorId: buyer.id, side: "purchasing" })
    names = ["Acme Supply", "Birch Trading", "Cedar Works"]
})

function seed({ status = "to_purchase", validUntil = "2020-01-05", backup = true, po = null } = {}) {
    db.seed("purchase_requests", { id: REQUEST.id, title: "Test request" })
    const item = db.seed("purchase_request_items", { request_id: REQUEST.id, name: "Test chair", quantity: 1, unit: "pc", source: "new", requested_by: buyer.id, status, po_number: po })
    const canvass = db.seed("request_canvasses", { request_id: REQUEST.id })
    const suppliers = names.map((supplier_name, i) =>
        db.seed("request_canvass_suppliers", { canvass_id: canvass.id, supplier_name, currency: "PHP", valid_until: i === 1 ? validUntil : null }),
    )
    for (const s of suppliers) db.seed("request_canvass_quotes", { canvass_id: canvass.id, supplier_id: s.id, item_id: item.id })
    db.seed("request_canvass_winners", { item_id: item.id, supplier_id: suppliers[0].id, reason: "Cheapest" })
    if (backup) db.seed("request_canvass_backups", { item_id: item.id, supplier_id: suppliers[1].id, reason: "Slower to deliver" })
    return { item, suppliers }
}

const render = (ui) => renderWithProviders(<SampleAuthProvider user={{ ...buyer }}>{ui}</SampleAuthProvider>)
const offers = (items) => render(<BackupOffers request={REQUEST} items={items} actor={{ side: "purchasing" }} />)

describe("the backup on the Canvass grid", () => {
    it("marks a quoted supplier that did not win, with why it lost, and says its quote has expired", async () => {
        const user = setupUser()
        const { item, suppliers } = seed({ backup: false })
        render(<CanvassGrid request={REQUEST} />)

        expect(screen.queryByRole("button", { name: /Mark Acme Supply as backup/ })).not.toBeInTheDocument()
        await user.click(await screen.findByRole("button", { name: "Mark Birch Trading as backup on Test chair" }))
        const dialog = await screen.findByRole("dialog")
        expect(dialog).toHaveTextContent("Its quote expired: it held until Jan 5, 2020")
        await user.type(within(dialog).getByRole("textbox", { name: "Why it lost" }), "Slower to deliver")
        await user.click(within(dialog).getByRole("button", { name: "Mark backup" }))

        const liner = await screen.findByTestId("backup-liner")
        expect(liner).toHaveTextContent("Birch Trading")
        expect(liner).toHaveTextContent("Quote expired")
        expect(db.rows("request_canvass_backups")).toEqual([
            expect.objectContaining({ item_id: item.id, supplier_id: suppliers[1].id, reason: "Slower to deliver" }),
        ])
    })
})

describe("Use the backup on the request", () => {
    it("on a line that can't be sourced, picks the backup as winner with its reason, saying the quote expired", async () => {
        const user = setupUser()
        const { item, suppliers } = seed({ status: "cannot_source" })
        offers([item])

        const offer = await screen.findByRole("group", { name: "Backup for Test chair" })
        expect(offer).toHaveTextContent("Birch Trading")
        expect(offer).toHaveTextContent("Lost because: Slower to deliver")
        expect(offer).toHaveTextContent("Quote expired")
        await user.click(within(offer).getByRole("button", { name: "Use the backup" }))
        const dialog = await screen.findByRole("dialog")
        expect(dialog).toHaveTextContent("it held until Jan 5, 2020")
        await user.type(within(dialog).getByRole("textbox", { name: "Why this supplier" }), "First choice has no stock")
        await user.click(within(dialog).getByRole("button", { name: "Use the backup" }))

        await waitFor(() =>
            expect(db.rows("request_canvass_winners")).toEqual([
                expect.objectContaining({ item_id: item.id, supplier_id: suppliers[1].id, reason: "First choice has no stock" }),
            ]),
        )
    })

    it("on a line whose P0 Odoo cancelled", async () => {
        const { item } = seed({ po: "P00001", validUntil: "2999-01-05" })
        db.seed("ipas", [{ number: "IPAS-0001", priority: "medium", source: "local", purpose: "supplies", po_number: "P00001", odoo_copy: { po: { state: "cancel" } } }])
        offers([item])
        const offer = await screen.findByRole("group", { name: "Backup for Test chair" })
        expect(offer).toHaveTextContent("P0 P00001 cancelled")
        expect(offer).toHaveTextContent("Quote holds until Jan 5, 2999")
    })

    it("is not offered while the order stands, nor on a cancelled line", async () => {
        const { item } = seed({ po: "P00001" })
        db.seed("ipas", [{ number: "IPAS-0001", priority: "medium", source: "local", purpose: "supplies", po_number: "P00001", odoo_copy: { po: { state: "purchase" } } }])
        offers([item, { ...item, id: "22222222-2222-4222-8222-222222222222", status: "cancelled" }])
        await new Promise((resolve) => setTimeout(resolve, 300))
        expect(screen.queryByRole("button", { name: "Use the backup" })).not.toBeInTheDocument()
    })
})

describe("why the backup lost, edited in the line", () => {
    it("says plainly that a reason over 200 characters is too long, and saves nothing", async () => {
        const user = setupUser()
        seed()
        render(<CanvassGrid request={REQUEST} />)

        const box = await screen.findByRole("textbox", { name: "Why the backup lost, Test chair" })
        await user.clear(box)
        await user.click(box)
        await user.paste("x".repeat(201))
        await user.tab()

        expect(await screen.findByText("Keep the reason to 200 characters or fewer.")).toBeInTheDocument()
        expect(db.rows("request_canvass_backups")[0].reason).toBe("Slower to deliver")
    })
})
