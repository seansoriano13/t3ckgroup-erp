import { QueryClient } from "@tanstack/react-query"
import { describe, expect, it } from "vitest"

import { accreditationKeys } from "@/components/accreditation/accreditationKeys"
import { refreshSupplierLinks } from "./refreshSupplierLinks"
import { supplierKeys } from "./supplierKeys"

describe("refreshSupplierLinks", () => {
    it("asks again for the Canvass's accreditation badges and history lines", () => {
        const client = new QueryClient()
        const keys = [accreditationKeys.canvass("c", "s:Acme"), supplierKeys.canvassHistory("c", "s:Acme")]
        for (const key of keys) client.setQueryData(key, [])
        refreshSupplierLinks(client)
        for (const key of keys) expect(client.getQueryState(key).isInvalidated).toBe(true)
    })
})
