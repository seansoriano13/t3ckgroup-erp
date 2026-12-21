import { describe, expect, it } from "vitest"
import { blendedRate, forexRate, landedCostBlankCharges, landedCostMarkLabel, landedCostOpenAsks, landedCostWhy, namesList, paymentPesos, paymentRate, pesosFromRate } from "./landedCost"

// What `ipas_landed_cost` returns, trimmed to what the marks read (#1643).
const reasons = (over = {}) => ({
  notMarkedFinal: false,
  paymentsWithoutPesos: 0,
  openAsks: { count: 0, countedCount: 0, leftOutCount: 0, items: [] },
  ...over,
})
const draft = (over = {}) => ({ status: "provisional", estimate: false, estimates: [], reasons: reasons(over) })
const final = { status: "final", estimate: false, estimates: [], reasons: reasons() }
const unavailable = { status: "unavailable", estimate: false, reason: "no_payments" }
const asks = (items) => ({
  openAsks: {
    count: items.length,
    countedCount: items.filter((i) => i.counted).length,
    leftOutCount: items.filter((i) => i.inPool !== false && !i.counted).length,
    items,
  },
})

describe("the mark Landed Cost carries (#1643, ADR 0059)", () => {
  it("reads only Draft, Final or Not available", () => {
    expect(landedCostMarkLabel(draft({ notMarkedFinal: true }))).toBe("Draft")
    expect(landedCostMarkLabel(draft(asks([{ kind: "Freight", counted: true }])))).toBe("Draft")
    expect(landedCostMarkLabel({ ...draft({ paymentsWithoutPesos: 1 }), estimate: true })).toBe("Draft")
    expect(landedCostMarkLabel(final)).toBe("Final")
    expect(landedCostMarkLabel(unavailable)).toBe("Not available")
    expect(landedCostMarkLabel(undefined)).toBe("Not available")
  })

  it("says why a Draft is still a Draft, one line, naming each ask (ADR 0060)", () => {
    expect(landedCostWhy(draft({ notMarkedFinal: true }))).toBe("Draft because it is not marked final yet.")
    expect(landedCostWhy(draft({ paymentsWithoutPesos: 1 }))).toBe("Draft because a payment has no pesos taken from the bank yet.")
    expect(landedCostWhy(draft({ paymentsWithoutPesos: 3 }))).toBe("Draft because 3 payments have no pesos taken from the bank yet.")
    expect(landedCostWhy(draft(asks([{ kind: "Freight", counted: true }])))).toBe("Draft because Freight is not paid yet and counted at the amount asked.")
    expect(landedCostWhy(draft(asks([{ kind: "Freight", counted: true }, { kind: "Brokerage Fee", counted: true }])))).toBe(
      "Draft because Freight and Brokerage Fee are not paid yet and counted at the amount asked.",
    )
    expect(landedCostWhy(draft(asks([{ kind: "Freight", counted: true }, { kind: "Freight", counted: true }])))).toBe(
      "Draft because Freight (2) are not paid yet and counted at the amount asked.",
    )
    expect(landedCostWhy(draft(asks([{ kind: "Freight", counted: false }])))).toBe("Draft because Freight is left out because there is no rate for its currency.")
    expect(landedCostWhy(draft(asks([{ kind: "Freight", counted: false }, { kind: "Duties", counted: false }])))).toBe(
      "Draft because Freight and Duties are left out because there is no rate for their currency.",
    )
  })

  it("says a supplier ask not paid yet keeps it a Draft, though it adds nothing to the pool", () => {
    expect(landedCostWhy(draft(asks([{ kind: "Down payment", counted: false, inPool: false }])))).toBe("Draft because the Down payment ask is not paid yet.")
    expect(landedCostWhy(draft(asks([{ kind: "Balance", counted: false, inPool: false }, { kind: "Down payment", counted: false, inPool: false }])))).toBe(
      "Draft because the Balance and Down payment asks are not paid yet.",
    )
    expect(landedCostOpenAsks(draft(asks([{ kind: "Balance", counted: false, inPool: false }])))).toMatchObject({ count: 1, counted: 0, leftOut: 0, supplier: 1 })
  })

  it("names up to three charges not asked yet, counts more, and counts them as zero (ADR 0060, ADR 0063)", () => {
    const blank = (kinds) => ({ blankCharges: { count: kinds.length, items: kinds.map((kind) => ({ chargeId: kind, kind })) } })
    expect(landedCostWhy(draft(blank(["Docs Stamp"])))).toBe("Draft because Docs Stamp is not asked yet and counted as zero.")
    expect(landedCostWhy(draft(blank(["Docs Stamp", "Delivery Fee", "Truck Rental"])))).toBe(
      "Draft because Docs Stamp, Delivery Fee and Truck Rental are not asked yet and counted as zero.",
    )
    expect(landedCostWhy(draft(blank(["Docs Stamp", "Delivery Fee", "Truck Rental", "Freight"])))).toBe(
      "Draft because 4 charges are not asked yet and counted as zero.",
    )
    // The record says which are really still to ask: a kind already asked for or paid is left out.
    expect(landedCostWhy(draft(blank(["Docs Stamp", "Truck Rental"])), ["Truck Rental"])).toBe("Draft because Truck Rental is not asked yet and counted as zero.")
    expect(landedCostWhy(draft(blank(["Docs Stamp"])), [])).toBeNull()
    expect(landedCostBlankCharges(draft(blank(["Docs Stamp", "Truck Rental"])))).toEqual({ count: 2, names: ["Docs Stamp", "Truck Rental"] })
    expect(landedCostBlankCharges(final)).toEqual({ count: 0, names: [] })
  })

  it("says the goods are at the Reference Rate while nothing is paid (ADR 0060)", () => {
    const lc = { ...draft({ noPaymentsYet: true }), currency: "USD", rate: { rate: 58.1, referenceRate: 58.1, rateDate: "2026-12-03", payments: 0 } }
    expect(landedCostWhy(lc)).toBe("Draft because nothing is paid yet, so the goods are converted at the USD Reference Rate of Dec 3, 2026.")
  })

  it("joins every reason that holds, asks first and not marked final last", () => {
    const why = landedCostWhy(
      draft({
        notMarkedFinal: true,
        paymentsWithoutPesos: 1,
        blankCharges: { count: 2, items: [{ kind: "Docs Stamp" }, { kind: "Truck Rental" }] },
        ...asks([{ kind: "Freight", counted: true }]),
      }),
    )
    expect(why).toBe(
      "Draft because Freight is not paid yet and counted at the amount asked; Docs Stamp and Truck Rental are not asked yet and counted as zero; a payment has no pesos taken from the bank yet; and it is not marked final yet.",
    )
  })

  it("says nothing of a Final figure or one that is not available", () => {
    expect(landedCostWhy(final)).toBeNull()
    expect(landedCostWhy(unavailable)).toBeNull()
    expect(landedCostWhy(null)).toBeNull()
  })

  it("lists names the way a person says them", () => {
    expect(namesList([])).toBe("")
    expect(namesList(["A"])).toBe("A")
    expect(namesList(["A", "B", "C"])).toBe("A, B and C")
    expect(namesList(["A", "A", "B"])).toBe("A (2) and B")
  })

  it("lists the open asks by kind, once each", () => {
    const lc = draft(asks([{ kind: "Freight", counted: true }, { kind: "Freight", counted: true }, { kind: "Duties", counted: false }]))
    expect(landedCostOpenAsks(lc)).toEqual({ count: 3, counted: 2, leftOut: 1, supplier: 0, names: ["Freight", "Duties"] })
    expect(landedCostOpenAsks(final)).toEqual({ count: 0, counted: 0, leftOut: 0, supplier: 0, names: [] })
  })
})

describe("the rate of a payment, and the blend of several (#708)", () => {
  // P01714: a down payment at 58.73 and a full payment at 60.70.
  const p01714 = [
    { amount: 11038.3, forex_rate: 58.73 },
    { amount: 4730.7, forex_rate: 60.7 },
  ]

  it("blends P01714's two rates by how much each payment paid", () => {
    const pesos = 11038.3 * 58.73 + 4730.7 * 60.7
    expect(blendedRate(p01714)).toBeCloseTo(pesos / 15769, 8)
    expect(blendedRate(p01714)).toBeCloseTo(59.32, 2)
    // Not the plain average of the two rates.
    expect(blendedRate(p01714)).not.toBeCloseTo((58.73 + 60.7) / 2, 2)
  })

  it("works an old payment's rate out from its pesos, and leaves out a payment with none", () => {
    expect(paymentRate({ amount: 640, php_debited: 36160 })).toBe(56.5)
    expect(paymentRate({ amount: 640, php_debited: null })).toBeNull()
    expect(blendedRate([...p01714, { amount: 100, php_debited: null }])).toBeCloseTo(blendedRate(p01714), 10)
    expect(blendedRate([])).toBeNull()
  })

  it("reads typed pesos with no stored rate as pesos / amount, and costs the payment at those pesos (#1278)", () => {
    const typed = { amount: 21679.75, forex_rate: null, php_debited: 468642.36 }
    expect(paymentRate(typed)).toBeCloseTo(468642.36 / 21679.75, 10)
    expect(paymentPesos(typed)).toBe(468642.36)
    expect(forexRate([typed], "USD").estimate).toBe(false)
  })

  it("works pesos out as amount x rate, to the centavo", () => {
    expect(pesosFromRate(11038.3, 58.73)).toBe(648279.36)
    expect(pesosFromRate(100, null)).toBeNull()
    // M6: halves round up exactly, as round(amount * rate, 2) does in the database.
    expect(pesosFromRate(0.36, 56.125)).toBe(20.21)
    expect(pesosFromRate(6.52, 58.875)).toBe(383.87)
    expect(pesosFromRate(11, 49.995)).toBe(549.95)
  })
})

describe("forexRate (#1212)", () => {
  const two = [
    { amount: 300, forex_rate: 50, php_debited: 15000 },
    { amount: 700, forex_rate: 51, php_debited: 35700 },
  ]
  it("shows the blended rate: 300 at 50 and 700 at 51 is 50.70", () => {
    expect(forexRate(two, "USD")).toMatchObject({ text: "50.70", estimate: false })
  })
  it("marks an estimate while a payment has blank pesos", () => {
    const blank = [two[0], { amount: 700, forex_rate: null, php_debited: null }]
    expect(forexRate(blank, "USD")).toMatchObject({ estimate: true, text: "50.00 (estimate)" })
  })
  it("marks an estimate when a rate is typed but the bank pesos are still blank", () => {
    const typed = [two[0], { amount: 700, forex_rate: 51, php_debited: null }]
    expect(forexRate(typed, "USD")).toMatchObject({ estimate: true, text: "50.70 (estimate)" })
    expect(forexRate([{ amount: 700, forex_rate: 51, php_debited: "" }], "USD")).toMatchObject({ estimate: true })
  })
  it("shows none for a PHP IPAS or without a rate", () => {
    expect(forexRate(two, "PHP")).toBeNull()
    expect(forexRate([], "USD")).toBeNull()
  })
})
