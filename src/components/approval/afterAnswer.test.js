import { describe, expect, it } from "vitest";
import { QueryClient } from "@tanstack/react-query";
import { refreshAfterAnswer, refreshApprovalQueue } from "./afterAnswer";
import { approvalWaitingKey } from "./approvalKeys";
import { ipasKey, ipasListKey, ipasPendingKey } from "../ipas/ipasKeys";
import { transmittalKeys } from "../transmittals/transmittalKeys";

const seeded = (...keys) => {
  const client = new QueryClient();
  for (const key of keys) client.setQueryData(key, { seeded: true });
  return client;
};
const stale = (client, key) => client.getQueryState(key)?.isInvalidated === true;

describe("refreshAfterAnswer (I1)", () => {
  it("marks the answered IPAS, its list and the sign-off queue out of date", () => {
    const other = ipasKey("ipas-2");
    const client = seeded(ipasKey("ipas-1"), other, ipasListKey, ipasPendingKey("me"), approvalWaitingKey("me"));
    refreshAfterAnswer(client, { typeKey: "ipas_order", recordId: "ipas-1" });
    expect(stale(client, ipasKey("ipas-1"))).toBe(true);
    expect(stale(client, ipasListKey)).toBe(true);
    expect(stale(client, ipasPendingKey("me"))).toBe(true);
    expect(stale(client, approvalWaitingKey("me"))).toBe(true);
    expect(stale(client, other)).toBe(false);
  });

  it("marks the answered Transmittal and the Transmittals list out of date", () => {
    const client = seeded(transmittalKeys.detail("t-1"), transmittalKeys.list);
    refreshAfterAnswer(client, { typeKey: "transmittal", recordId: "t-1" });
    expect(stale(client, transmittalKeys.detail("t-1"))).toBe(true);
    expect(stale(client, transmittalKeys.list)).toBe(true);
  });

  it("leaves IPAS and Transmittals alone for a leave answer", () => {
    const client = seeded(ipasKey("x"), transmittalKeys.list);
    refreshAfterAnswer(client, { typeKey: "leave", recordId: "x" });
    expect(stale(client, ipasKey("x"))).toBe(false);
    expect(stale(client, transmittalKeys.list)).toBe(false);
  });
});

describe("refreshApprovalQueue (I1)", () => {
  it("marks the Approval Center list and sidebar counts out of date", () => {
    const client = seeded(approvalWaitingKey("me"));
    refreshApprovalQueue(client);
    expect(stale(client, approvalWaitingKey("me"))).toBe(true);
  });
});
