/** "Compare" on the Canvass grid (#1999): two suppliers side by side, what is the same hidden. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { screen, within } from "@testing-library/react"
import { renderWithProviders, setupUser } from "@/test/support"
import { db } from "@/test/db/store"
import { makeEmployee } from "@/test/factories"
import { stubPurchaseRequestItemRpcs } from "@/test/stubs/purchaseRequestItemRpc"
import { stubCanvassMoneyRpc } from "@/test/stubs/canvassRpc"
import { SampleAuthProvider } from "@/context/AuthContext"
import CanvassGrid from "./CanvassGrid"

const REQUEST = { id: "11111111-1111-4111-8111-111111111111" }
let realMatchMedia
let buyer

beforeEach(() => {
    realMatchMedia = window.matchMedia
    buyer = makeEmployee({ name: "Test Buyer" })
    stubPurchaseRequestItemRpcs({ actorId: buyer.id, side: "purchasing" })
})
afterEach(() => {
    window.matchMedia = realMatchMedia
})

function seed() {
    db.seed("purchase_requests", { id: REQUEST.id, title: "Test request" })
    const items = ["Test chair", "Test table", "Test lamp"].map((name) =>
        db.seed("purchase_request_items", { request_id: REQUEST.id, name, quantity: 2, unit: "pc", source: "new", requested_by: buyer.id, status: "to_purchase" }),
    )
    const canvass = db.seed("request_canvasses", { request_id: REQUEST.id })
    const [a, b] = ["Acme Supply", "Birch Trading"].map((supplier_name, i) =>
        db.seed("request_canvass_suppliers", { canvass_id: canvass.id, supplier_name, currency: "PHP", lead_time_days: i ? 7 : 14 }),
    )
    const answer = (supplier, item, unit_price, brand) => {
        const quote = db.seed("request_canvass_quotes", { canvass_id: canvass.id, supplier_id: supplier.id, item_id: item.id, brand })
        db.seed("request_canvass_quote_prices", { quote_id: quote.id, unit_price })
    }
    answer(a, items[0], 100, "Redleaf")
    answer(b, items[0], 90, "Redleaf")
    answer(a, items[1], 500)
    answer(b, items[1], 500)
    answer(a, items[2], 40)
}

async function compare({ money = true } = {}) {
    stubCanvassMoneyRpc({ money })
    seed()
    const user = setupUser()
    renderWithProviders(
        <SampleAuthProvider user={{ ...buyer }}>
            <CanvassGrid request={REQUEST} />
        </SampleAuthProvider>,
    )
    await user.click(await screen.findByRole("button", { name: "Compare" }))
    return user
}

const line = (name) => screen.queryByRole("table", { name })

describe("Compare on the Canvass grid", () => {
    it("shows only what differs, the better price and shorter lead time marked, the total on top; Show all brings the rest back", async () => {
        const user = await compare()

        const total = screen.getByRole("group", { name: "Total difference" })
        expect(total).toHaveTextContent("Birch Trading is ₱20.00 cheaper on the 2 lines both quoted.")
        expect(total).toHaveTextContent("only Acme Supply quoted 1 line")

        const chair = line("Test chair")
        expect(within(chair).getByRole("cell", { name: "Price, Birch Trading" })).toHaveTextContent("Better price")
        expect(within(chair).queryByRole("cell", { name: "Brand, Acme Supply" })).not.toBeInTheDocument()
        expect(screen.getByRole("cell", { name: "Lead time, Birch Trading" })).toHaveTextContent("Shorter")
        expect(line("Test table")).not.toBeInTheDocument()
        expect(within(line("Test lamp")).getByRole("cell", { name: "Quoted, Birch Trading" })).toHaveTextContent("Not quoted")

        await user.click(screen.getByRole("button", { name: "Show all" }))
        expect(line("Test table")).toBeInTheDocument()
        expect(within(line("Test chair")).getByRole("cell", { name: "Brand, Acme Supply" })).toHaveTextContent("Redleaf")
        expect(screen.getByRole("cell", { name: "Quality note, Acme Supply" })).toBeInTheDocument()

        await user.click(screen.getByRole("button", { name: "Back to the grid" }))
        expect(screen.getByRole("grid", { name: "Canvass" })).toBeInTheDocument()
    })

    it("on a phone shows one line at a time", async () => {
        window.matchMedia = vi.fn().mockImplementation((query) => ({
            matches: query === "(max-width: 767px)",
            media: query,
            addEventListener: () => {},
            removeEventListener: () => {},
            addListener: () => {},
            removeListener: () => {},
        }))
        const user = await compare()

        expect(line("Test chair")).toBeInTheDocument()
        expect(line("Test lamp")).not.toBeInTheDocument()
        await user.click(screen.getByRole("button", { name: "Next line" }))
        expect(line("Test lamp")).toBeInTheDocument()
        expect(line("Test chair")).not.toBeInTheDocument()
    })

    it("shows no amounts to a reader who may not see money", async () => {
        await compare({ money: false })
        expect(screen.getByTestId("canvass-compare")).toHaveTextContent("Prices are not shown to you.")
        expect(screen.getByTestId("canvass-compare")).not.toHaveTextContent("₱")
    })
})
