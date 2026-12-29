import { describe, it, expect } from "vitest";
import { screen, waitFor } from "@testing-library/react";

import { renderWithProviders, setupUser } from "@/test/support";
import { stubRpc } from "@/test/msw/server";
import { makeEmployee, makeOpportunity } from "@/test/factories";
import InchargeSelects from "./InchargeSelects";
import { useInchargeOptions } from "./useCostingWrites";

/** The Compliance Officer picker lists the Position Holders first, under their own heading (#1595). */
function Picker({ opportunity }) {
  const { complianceOfficerOptions } = useInchargeOptions(opportunity);
  return (
    <InchargeSelects salesOptions={[]} purchasingOptions={[]} complianceOfficerOptions={complianceOfficerOptions} canComplianceOfficer onSave={() => {}} />
  );
}

describe("Compliance Officer picker", () => {
  const openPicker = async (holderNames, expected) => {
    let answered = false;
    const staff = ["Ana", "Ben", "Cora"].map((name) => makeEmployee({ name, sub_department: "Admin" }));
    const outsider = makeEmployee({ name: "Dan", sub_department: "Technical" });
    const deal = makeOpportunity({ registered_by: staff[0].id, deal_owner_id: staff[0].id });
    stubRpc("costing_compliance_officer_holders", (args) => {
      expect(args).toEqual({ p_opportunity_id: deal.id });
      answered = true;
      return [...staff, outsider].filter((e) => holderNames.includes(e.name)).map((e) => e.id);
    });
    renderWithProviders(<Picker opportunity={deal} />);
    await screen.findByRole("combobox", { name: "Compliance Officer" });
    await waitFor(() => expect(answered).toBe(true));
    await setupUser().click(screen.getByRole("combobox", { name: "Compliance Officer" }));
    await waitFor(() => expect(screen.getAllByRole("option").map((o) => o.textContent)).toEqual(expected));
  };

  it("puts the holders first and marks them", async () => {
    await openPicker(["Cora"], ["Not set", "Cora", "Ana", "Ben"]);
    expect(screen.getByRole("group", { name: "Position Holder" })).toHaveTextContent("Cora");
    expect(screen.getByRole("group", { name: "Others in Admin" })).toHaveTextContent("Ana");
  });

  it("is a plain list with no holder, and never offers one who is not in Admin", async () => {
    await openPicker(["Dan"], ["Not set", "Ana", "Ben", "Cora"]);
    expect(screen.queryByText("Position Holder")).not.toBeInTheDocument();
  });
});
