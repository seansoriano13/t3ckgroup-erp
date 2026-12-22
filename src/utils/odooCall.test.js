import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

// The one door to Odoo (JSON-2): what is sent, and how each kind of refusal reads.
// odoo.ts reads Deno.env when it loads, so Deno is stubbed first.

let odoo;
let reply;
let sent;
let env;

function stubOdoo() {
  vi.stubGlobal("Deno", { env: { get: (k) => env[k] } });
  vi.stubGlobal("fetch", async (url, init) => {
    sent.push({ url, headers: init.headers, body: JSON.parse(init.body) });
    return reply();
  });
}

beforeAll(async () => {
  env = { ODOO_URL: "https://odoo.test/", ODOO_DB: "db", ODOO_API_KEY: "test-key" };
  stubOdoo();
  odoo = await import("../../supabase/functions/_shared/odoo.ts");
});

beforeEach(() => {
  sent = [];
  env = { ODOO_URL: "https://odoo.test/", ODOO_DB: "db", ODOO_API_KEY: "test-key" };
  stubOdoo();
});

describe("callOdoo", () => {
  it("sends the key, the database and named arguments, with no sign-in first", async () => {
    reply = () => new Response("[]");
    await odoo.callOdoo("sale.order", "search_read", { domain: [], fields: ["name"] });

    expect(sent).toHaveLength(1);
    expect(sent[0].url).toBe("https://odoo.test/json/2/sale.order/search_read");
    expect(sent[0].headers).toMatchObject({ Authorization: "bearer test-key", "X-Odoo-Database": "db" });
    expect(sent[0].body).toEqual({ domain: [], fields: ["name"] });
  });

  it("shows Odoo's own words when it refuses", async () => {
    reply = () => new Response(JSON.stringify({ name: "odoo.exceptions.AccessError", message: "Not allowed.", debug: "trace" }), { status: 403 });
    await expect(odoo.callOdoo("sale.order", "read", { ids: [1] })).rejects.toThrow("Not allowed.");
  });

  it("says so when the reply is not JSON", async () => {
    reply = () => new Response("<html>Busy</html>", { status: 502 });
    await expect(odoo.callOdoo("sale.order", "read", { ids: [1] })).rejects.toThrow("Odoo returned a non-JSON reply (HTTP 502).");
  });

  it("gives up in words after five busy answers", async () => {
    vi.useFakeTimers();
    try {
      reply = () => new Response("<html>Rate limit exceeded</html>", { status: 429 });
      const call = expect(odoo.callOdoo("sale.order", "read", { ids: [1] })).rejects.toThrow("rate-limiting");
      await vi.runAllTimersAsync();
      await call;
      expect(sent).toHaveLength(5);
    } finally {
      vi.useRealTimers();
    }
  });

  it("refuses a write on the local stack, before Odoo is asked, and still reads", async () => {
    env.SUPABASE_URL = "http://kong:8000";
    reply = () => new Response("[]");

    await expect(odoo.callOdoo("sale.order", "write", { ids: [1], vals: {} })).rejects.toThrow("refused on the local stack");
    expect(sent).toHaveLength(0);

    await odoo.readTree("sale.order", { domain: [], specification: {} }).catch(() => {});
    expect(sent).toHaveLength(1);
  });

  it("lets a write through on staging and prod", async () => {
    env.SUPABASE_URL = "https://example.supabase.co";
    reply = () => new Response("true");
    await odoo.callOdoo("sale.order", "write", { ids: [1], vals: { note: "x" } });
    expect(sent[0].body).toEqual({ ids: [1], vals: { note: "x" } });
  });
});
