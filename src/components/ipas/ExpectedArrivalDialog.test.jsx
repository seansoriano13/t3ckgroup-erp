import { describe, expect, it, vi } from "vitest";
import { fireEvent, screen, waitFor } from "@testing-library/react";

import { renderWithProviders, setupUser } from "@/test/support";
import { manilaToday } from "@/lib/manilaDate.js";
import ExpectedArrivalDialog from "./ExpectedArrivalDialog";

const inDays = (n) => new Date(Date.parse(`${manilaToday()}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

const show = (props = {}) => {
  const onSave = vi.fn().mockResolvedValue();
  const onSkip = vi.fn().mockResolvedValue();
  renderWithProviders(<ExpectedArrivalDialog open onClose={() => {}} number="TGIPAS_001" onSave={onSave} onSkip={onSkip} {...props} />);
  return { onSave, onSkip };
};

describe("ExpectedArrivalDialog", () => {
  it("asks when it is expected, offers Odoo's date and can be skipped", async () => {
    const user = setupUser();
    const { onSave, onSkip } = show({ odooDay: inDays(5) });
    expect(screen.getAllByText("When do you expect it here?").length).toBeGreaterThan(0);
    expect(screen.getByRole("button", { name: "Save date" })).toBeDisabled();
    await user.click(screen.getByRole("button", { name: /Use Odoo's date/ }));
    await user.click(screen.getByRole("button", { name: "Save date" }));
    await waitFor(() => expect(onSave).toHaveBeenCalledWith(inDays(5), ""));
    expect(onSkip).not.toHaveBeenCalled();
  });

  it("skips without a date", async () => {
    const user = setupUser();
    const { onSkip, onSave } = show();
    await user.click(screen.getByRole("button", { name: "Skip" }));
    await waitFor(() => expect(onSkip).toHaveBeenCalled());
    expect(onSave).not.toHaveBeenCalled();
  });

  it("wants a reason before changing a day", async () => {
    const user = setupUser();
    const { onSave } = show({ current: inDays(2), onSkip: null });
    expect(screen.queryByRole("button", { name: "Skip" })).toBeNull();
    fireEvent.change(screen.getByLabelText("Expected on"), { target: { value: inDays(9) } });
    expect(screen.getByRole("button", { name: "Save date" })).toBeDisabled();
    await user.type(screen.getByLabelText("Why did the date change?"), "Vessel delayed");
    await user.click(screen.getByRole("button", { name: "Save date" }));
    await waitFor(() => expect(onSave).toHaveBeenCalledWith(inDays(9), "Vessel delayed"));
  });
});
