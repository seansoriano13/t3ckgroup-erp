/**
 * The Your move panel's Files line: folded to one summary line with the missing names, a tap
 * opens the grouped list, and each file opens from its name. Nothing to upload or remove here.
 */
import { beforeEach, describe, expect, it } from "vitest";
import { screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import { renderWithProviders } from "@/test/support";
import { db } from "@/test/db/store";
import { makeEmployee } from "@/test/factories";
import YourMoveFiles from "./YourMoveFiles";

let ipas;
const digest = { docs: { missingByPart: { purchasing: ["Bill of Lading"], finance: [], costing: [], filing: [] } } };

beforeEach(() => {
  const poster = makeEmployee({ name: "Fe Lim" });
  const row = db.seed("ipas", { number: "TGIPAS_301", po_number: "P03000", priority: "high", source: "local", purpose: "inventory", odoo_copy: {}, created_by: poster.id });
  db.seed("ipas_messages", {
    ipas_id: row.id,
    author_id: poster.id,
    content: "Invoice",
    metadata: { attachments: [{ url: "https://files.test/chat-invoice.pdf", name: "chat-invoice.pdf", type: "application/pdf" }] },
    created_at: "2026-11-05T00:00:00Z",
  });
  ipas = {
    id: row.id,
    source: "local",
    documents: [{ id: "d1", label: "Packing List", files: [{ id: "f1", url: "https://files.test/pl.pdf", fileName: "packing-list.pdf", at: "2026-10-09T00:00:00Z", by: "Ben Cruz" }] }],
    payments: [],
    charges: [],
  };
});

describe("the Your move Files line", () => {
  it("starts folded: the counts and the missing names, with the list shut", async () => {
    renderWithProviders(<YourMoveFiles ipas={ipas} digest={digest} />);
    const summary = await screen.findByRole("button", { name: /Files: 2 attached, 1 missing/ });
    expect(summary).toHaveAttribute("aria-expanded", "false");
    expect(within(screen.getByRole("list", { name: "Missing files" })).getAllByRole("listitem").map((item) => item.textContent)).toEqual(["Bill of Lading"]);
    expect(screen.queryByRole("region", { name: "Documents" })).not.toBeInTheDocument();
  });

  it("opens the grouped list on a tap, each file a link with who added it and when", async () => {
    renderWithProviders(<YourMoveFiles ipas={ipas} digest={digest} />);
    await userEvent.click(await screen.findByRole("button", { name: /Files: 2 attached/ }));
    const documents = screen.getByRole("region", { name: "Documents" });
    const file = within(documents).getByRole("link", { name: /packing-list\.pdf/ });
    expect(file).toHaveAttribute("href", "https://files.test/pl.pdf");
    expect(within(documents).getByTestId("ipas-move-file")).toHaveTextContent(/Packing List · Ben Cruz · Oct 9, 2026/);
    expect(within(documents).getByTestId("ipas-move-file-missing")).toHaveTextContent("Bill of LadingMissing");
    expect(screen.getByRole("region", { name: "Chat" })).toHaveTextContent("chat-invoice.pdf");
    // Display only.
    expect(screen.queryByRole("button", { name: /Attach|Remove/ })).not.toBeInTheDocument();
  });
});
