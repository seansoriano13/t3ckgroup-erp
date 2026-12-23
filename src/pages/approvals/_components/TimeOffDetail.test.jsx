import { beforeEach, describe, expect, it, vi } from "vitest";
import { screen } from "@testing-library/react";
import { renderWithProviders } from "@/test/support";
import { APPROVAL_TYPES } from "./approvalTypes";

const reads = vi.hoisted(() => ({ timeOff: vi.fn() }));
vi.mock("../../../services/approvalService", () => ({ approvalService: { timeOffDetail: reads.timeOff } }));

/**
 * What a department head sees before approving time off. The engine's card said only "4 hrs SIL leave" and a date;
 * the panel reads the request itself for the reason, the times, the files and the balance.
 */
beforeEach(() => {
  reads.timeOff.mockReset();
});

const Slot = (typeKey) => APPROVAL_TYPES[typeKey].Slot;

describe("Time off review panel", () => {
  it("shows a SIL request's day and times, reason, files and balance", async () => {
    reads.timeOff.mockResolvedValue({
      reason: "Family errand in the morning.",
      category: "Personal",
      hours: 4,
      days: [{ date: "2027-01-05", start_time: "08:00:00", end_time: "12:00:00", hours: 4 }],
      attachments: [{ url: "https://example.com/note.pdf", name: "note.pdf", type: "application/pdf", bytes: 10 }],
      balance: { balance: 14, other_pending: 0, available: 14, after: 10 },
    });
    const SilSlot = Slot("sil_leave");
    renderWithProviders(<SilSlot item={{ typeKey: "sil_leave", recordId: "g1", title: "4 hrs SIL leave", ref: "5 Jan 2027" }} />);

    expect(await screen.findByText("Family errand in the morning.")).toBeInTheDocument();
    expect(screen.getByText("Tue, Jan 5, 2027")).toBeInTheDocument();
    expect(screen.getByText(/8:00 AM - 12:00 PM/)).toBeInTheDocument();
    expect(screen.getByText("Personal")).toBeInTheDocument();
    expect(screen.getByText("note.pdf")).toBeInTheDocument();
    expect(screen.getByText("14 hrs")).toBeInTheDocument();
    expect(screen.getByText("10 hrs")).toBeInTheDocument();
    expect(reads.timeOff).toHaveBeenCalledWith("sil_leave", "g1");
  });

  it("lists each day of a range, and marks a balance that would go short", async () => {
    reads.timeOff.mockResolvedValue({
      reason: "Trip",
      hours: 16,
      days: [
        { date: "2027-01-13", start_time: "08:00:00", end_time: "17:00:00", hours: 8 },
        { date: "2027-01-14", start_time: "08:00:00", end_time: "17:00:00", hours: 8 },
      ],
      attachments: [],
      balance: { balance: 10, other_pending: 4, available: 6, after: -10 },
    });
    const OffsetSlot = Slot("offset_leave");
    renderWithProviders(<OffsetSlot item={{ typeKey: "offset_leave", recordId: "g2", title: "16 hrs Offset", ref: "13 Jan to 14 Jan 2027" }} />);

    expect(await screen.findByText("Days · 2")).toBeInTheDocument();
    expect(screen.getByText("Wed, Jan 13, 2027")).toBeInTheDocument();
    expect(screen.getByText("Thu, Jan 14, 2027")).toBeInTheDocument();
    expect(screen.getByText("4 hrs")).toBeInTheDocument();
    expect(screen.getByText("-10 hrs (short)")).toBeInTheDocument();
  });

  it("shows overtime's times and reason, with no balance", async () => {
    reads.timeOff.mockResolvedValue({
      reason: "Month-end count",
      hours: 2,
      days: [{ date: "2027-01-06", start_time: "18:00:00", end_time: "20:00:00", hours: 2 }],
      attachments: [],
    });
    const OtSlot = Slot("overtime");
    renderWithProviders(<OtSlot item={{ typeKey: "overtime", recordId: "o1", title: "2 hrs Overtime", ref: "6 Jan 2027" }} />);

    expect(await screen.findByText("Month-end count")).toBeInTheDocument();
    expect(screen.getByText(/6:00 PM - 8:00 PM/)).toBeInTheDocument();
    expect(screen.queryByText("Balance")).not.toBeInTheDocument();
  });

  it("shows undertime's usual shift beside the hours asked for", async () => {
    reads.timeOff.mockResolvedValue({
      reason: null,
      hours: 1,
      days: [{ date: "2027-01-07", start_time: "08:00:00", end_time: "16:00:00", hours: 1, shift_start: "08:00:00", shift_end: "17:00:00" }],
      attachments: [],
    });
    const UtSlot = Slot("undertime");
    renderWithProviders(<UtSlot item={{ typeKey: "undertime", recordId: "u1", title: "1 hrs Undertime", ref: "7 Jan 2027" }} />);

    expect(await screen.findByText("Usual shift")).toBeInTheDocument();
    expect(screen.getByText("No reason given.")).toBeInTheDocument();
  });

  it("still shows the hours and the date, and says where to look, when the details cannot be read", async () => {
    reads.timeOff.mockRejectedValue(new Error("You cannot see this request."));
    const SilSlot = Slot("sil_leave");
    renderWithProviders(<SilSlot item={{ typeKey: "sil_leave", recordId: "g3", title: "4 hrs SIL leave", ref: "5 Jan 2027" }} />);

    expect(await screen.findByText("The reason, times and files could not be loaded. Open the request to see them.")).toBeInTheDocument();
    expect(screen.getByText("4 hrs SIL leave")).toBeInTheDocument();
    expect(screen.getByText("5 Jan 2027")).toBeInTheDocument();
  });
});
