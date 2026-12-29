import { useState } from "react";
import { useQuery } from "@tanstack/react-query";

import { Button } from "@/components/ui/button";
import { FieldBox } from "@/components/ui/FieldBox";
import { Input } from "@/components/ui/input";
import ModalShell from "@/components/ui/ModalShell";
import { Textarea } from "@/components/ui/textarea";
import { repairService } from "@/services/repairService";

import NextFields from "./NextFields";
import { repairKeys } from "./repairKeys";
import { useRepairAction } from "./useRepairAction";

const sorName = (sor) => [sor.sales_reference, sor.project_title].filter(Boolean).join(" · ") || "An SOR";

/** The SOR the item is for. Left empty, it is held for stock. */
function SorChoice({ value, onChange }) {
  const [term, setTerm] = useState("");
  const { data: found = [] } = useQuery({
    queryKey: repairKeys.sors(term.trim()),
    queryFn: () => repairService.searchSors(term.trim()),
    enabled: !value && term.trim().length >= 2,
  });

  if (value) {
    return (
      <div className="flex items-center justify-between gap-2 text-sm">
        <span className="min-w-0 break-words font-medium">{sorName(value)}</span>
        <Button type="button" variant="ghost" size="sm" onClick={() => onChange(null)}>
          Change
        </Button>
      </div>
    );
  }
  return (
    <div className="space-y-1">
      <Input aria-label="SOR" placeholder="Search an SOR, or leave empty for stock" value={term} onChange={(e) => setTerm(e.target.value)} />
      {found.map((sor) => (
        <Button key={sor.id} type="button" variant="ghost" size="sm" className="h-auto w-full justify-start whitespace-normal py-1.5 text-left" onClick={() => onChange(sor)}>
          {sorName(sor)}
        </Button>
      ))}
    </div>
  );
}

/** An item that didn't come from a Transmittal rating. */
export default function AddRepairDialog({ onClose }) {
  const [product, setProduct] = useState("");
  const [fault, setFault] = useState("");
  const [quantity, setQuantity] = useState("1");
  const [unit, setUnit] = useState("");
  const [sor, setSor] = useState(null);
  const [next, setNext] = useState({ holderId: null, nextStep: "", nextDate: "" });
  const { busy, run } = useRepairAction();
  const ready = product.trim() && fault.trim() && Number(quantity) > 0;

  const submit = async (e) => {
    e.preventDefault();
    if (!ready) return;
    const { ok } = await run(
      () =>
        repairService.add({
          product: product.trim(),
          fault: fault.trim(),
          quantity: Number(quantity),
          unit: unit.trim() || null,
          opportunityId: sor?.id ?? null,
          ...next,
        }),
      "Item added.",
    );
    if (ok) onClose();
  };

  return (
    <ModalShell
      open
      onOpenChange={(open) => !open && onClose()}
      crumbs={["Repairs", "Add item"]}
      title="Add item"
      onSubmit={submit}
      dirty={Boolean(product || fault)}
      discardWhat="item"
      actions={
        <Button type="submit" disabled={!ready || busy}>
          Add item
        </Button>
      }
    >
      <div className="space-y-4">
        <FieldBox label="Item" required bare>
          <Input aria-label="Item" value={product} onChange={(e) => setProduct(e.target.value)} />
        </FieldBox>
        <FieldBox label="What is wrong" required bare>
          <Textarea aria-label="What is wrong" rows={2} value={fault} onChange={(e) => setFault(e.target.value)} />
        </FieldBox>
        <div className="grid grid-cols-2 gap-3">
          <FieldBox label="Quantity" bare>
            <Input type="number" min="0" step="any" aria-label="Quantity" value={quantity} onChange={(e) => setQuantity(e.target.value)} />
          </FieldBox>
          <FieldBox label="Unit" hint="optional" bare>
            <Input aria-label="Unit" value={unit} onChange={(e) => setUnit(e.target.value)} />
          </FieldBox>
        </div>
        <FieldBox label="For SOR" hint="optional" bare>
          <SorChoice value={sor} onChange={setSor} />
        </FieldBox>
        <NextFields value={next} onChange={setNext} />
      </div>
    </ModalShell>
  );
}
