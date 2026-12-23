import { describe, expect, it } from "vitest"
import { http, HttpResponse } from "msw"
import { supabase } from "./supabase"
import { server, stubEdgeFunction } from "@/test/msw/server"

const BASE_URL = import.meta.env.VITE_SUPABASE_URL

/**
 * The fetch wrapper every Supabase call in the app goes through.
 *
 * Its 20s timeout and its retry-on-failure are what keep a flaky connection
 * from surfacing as a dead UI. They are also what made S07813 — a quotation
 * with forty brochures merged into it — impossible to download: Odoo needs
 * minutes to render that, the client gave up at 20s, and the retry then
 * started the same render again while the first was still going.
 *
 * The way out is the caller's own AbortSignal. Bringing one means "I am
 * managing this deadline", and the wrapper stands aside — no default timeout
 * layered on top, and no going round again once it fires. Both halves are
 * pinned here, along with the ordinary behaviour they must not disturb.
 */
describe("supabase customFetch", () => {
  const holdFor = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

  it("lets a caller-supplied deadline outlast what it is given", async () => {
    let calls = 0
    stubEdgeFunction("slow", async () => {
      calls += 1
      await holdFor(40)
      return { ok: true }
    })

    const { error } = await supabase.functions.invoke("slow", {
      body: {},
      signal: AbortSignal.timeout(2000),
    })

    expect(error).toBeNull()
    expect(calls).toBe(1)
  })

  it("does not retry a request that already spent its whole deadline", async () => {
    let calls = 0
    stubEdgeFunction("stalled", async () => {
      calls += 1
      await holdFor(400)
      return { ok: true }
    })

    const { error } = await supabase.functions.invoke("stalled", {
      body: {},
      signal: AbortSignal.timeout(50),
    })

    expect(error).toBeTruthy()
    // The whole point: one attempt, not three. A second render stacked on the
    // first is what turned a slow S07813 download into a hopeless one.
    expect(calls).toBe(1)
  })

  it("still retries a transient failure on an ordinary read", async () => {
    let calls = 0
    server.use(
      http.get(`${BASE_URL}/rest/v1/retry_probe`, () => {
        calls += 1
        if (calls < 3) return new HttpResponse(null, { status: 503 })
        return HttpResponse.json([{ id: 1 }])
      }),
    )

    const { data, error } = await supabase.from("retry_probe").select("id")

    expect(error).toBeNull()
    expect(data).toEqual([{ id: 1 }])
    expect(calls).toBe(3)
  })

  /**
   * A save that got a 5xx or timed out may already be written: the gateway can
   * give up on the answer while Postgres finishes the insert. Sending it again
   * is how one "File leave" turned into two leave requests. Saves go out once.
   */
  describe("never sends a save twice", () => {
    it("an insert that gets a 503 is sent once", async () => {
      let calls = 0
      server.use(
        http.post(`${BASE_URL}/rest/v1/retry_probe`, () => {
          calls += 1
          return new HttpResponse(null, { status: 503 })
        }),
      )

      const { error } = await supabase.from("retry_probe").insert({ id: 1 })

      expect(error).toBeTruthy()
      expect(calls).toBe(1)
    })

    it("an update that gets a 504 is sent once", async () => {
      let calls = 0
      server.use(
        http.patch(`${BASE_URL}/rest/v1/retry_probe`, () => {
          calls += 1
          return new HttpResponse(null, { status: 504 })
        }),
      )

      const { error } = await supabase.from("retry_probe").update({ note: "x" }).eq("id", 1)

      expect(error).toBeTruthy()
      expect(calls).toBe(1)
    })

    it("an rpc whose connection drops is sent once", async () => {
      let calls = 0
      server.use(
        http.post(`${BASE_URL}/rest/v1/rpc/retry_probe`, () => {
          calls += 1
          return HttpResponse.error()
        }),
      )

      const { error } = await supabase.rpc("retry_probe", { p: 1 })

      expect(error).toBeTruthy()
      expect(calls).toBe(1)
    })

    it("an edge function call that gets a 503 is sent once", async () => {
      let calls = 0
      stubEdgeFunction("flaky", () => {
        calls += 1
        return new Response(null, { status: 503 })
      })

      const { error } = await supabase.functions.invoke("flaky", { body: {} })

      expect(error).toBeTruthy()
      expect(calls).toBe(1)
    })
  })

  it("honours a caller's cancellation, not just a timeout", async () => {
    stubEdgeFunction("cancelled", async () => {
      await holdFor(400)
      return { ok: true }
    })

    const controller = new AbortController()
    const invocation = supabase.functions.invoke("cancelled", {
      body: {},
      signal: controller.signal,
    })
    controller.abort()

    const { error } = await invocation
    expect(error).toBeTruthy()
  })
})
