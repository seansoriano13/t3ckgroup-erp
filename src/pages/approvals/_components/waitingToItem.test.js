import { describe, expect, it } from "vitest";
import { waitingToItem } from "./approvalTypes";

const row = (type_key) => ({
  approval_id: `a-${type_key}`, type_key, type_label: type_key, record_id: "ipas-1",
  step_key: "approve", step_word: "Approve", ref: "TGIPAS_049", title: "TGIPAS_049", person_id: "p1", person_name: "Asker",
  opened_at: "2026-10-14T00:00:00Z",
});

describe("a record waiting under two types", () => {
  it("gives each type its own row, and keeps the record for the engine", () => {
    const order = waitingToItem(row("ipas_order"));
    const payments = waitingToItem(row("ipas_payments"));
    expect(order.id).not.toBe(payments.id);
    expect(order.recordId).toBe("ipas-1");
    expect(payments.recordId).toBe("ipas-1");
  });
});
