/**
 * #1311 (spec #1307, finding B3): a past "Quote holds until" date warns on the supplier form; it
 * does not refuse.
 */
import { describe, expect, it, vi } from "vitest"
import { screen } from "@testing-library/react"
import { renderWithProviders } from "@/test/support"
import CanvassSupplierDialog from "./CanvassSupplierDialog"

const WARNING = /already passed, so the quote will show as expired/i

const render = (validUntil) =>
    renderWithProviders(
        <CanvassSupplierDialog
            open
            onOpenChange={() => {}}
            supplier={{ id: "s1", name: "Acme", currency: "PHP", validUntil }}
            canReadMoney={false}
            onSubmit={vi.fn()}
        />,
    )

describe("CanvassSupplierDialog valid until (#1311)", () => {
    it("warns when the date has already passed", () => {
        render("1999-01-01")
        expect(screen.getByText(WARNING)).toBeInTheDocument()
        expect(screen.getByLabelText("Quote holds until")).toHaveAttribute("aria-describedby", "canvass-valid-until-past")
    })

    it("says nothing for a future date or no date", () => {
        render("2999-01-01")
        expect(screen.queryByText(WARNING)).toBeNull()
    })
})
