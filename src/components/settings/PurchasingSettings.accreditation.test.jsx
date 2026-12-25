import { describe, it, expect } from "vitest"
import { screen } from "@testing-library/react"
import { MemoryRouter } from "react-router"
import { renderWithProviders } from "@/test/support"
import PurchasingSettings from "./PurchasingSettings"

describe("Accreditation settings on the Purchasing tab", () => {
  it("shows Purchasing the papers, not the group access", async () => {
    renderWithProviders(<MemoryRouter><PurchasingSettings /></MemoryRouter>)

    expect(await screen.findByTestId("accreditation-documents")).toBeInTheDocument()
    expect(screen.queryByTestId("accreditation-access")).not.toBeInTheDocument()
  })

  it("shows a Super Admin both", async () => {
    renderWithProviders(<MemoryRouter><PurchasingSettings isSuperAdmin /></MemoryRouter>)

    expect(await screen.findByTestId("accreditation-access")).toBeInTheDocument()
  })

  it("shows neither to someone who only reads the IPAS", async () => {
    renderWithProviders(<MemoryRouter><PurchasingSettings readOnly /></MemoryRouter>)

    expect(await screen.findByTestId("purchasing-settings")).toBeInTheDocument()
    expect(screen.queryByTestId("accreditation-documents")).not.toBeInTheDocument()
  })
})
