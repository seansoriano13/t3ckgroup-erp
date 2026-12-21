import { Columns3 } from "lucide-react";

import Dropdown from "@/components/ui/Dropdown";
import { Checkbox } from "@/components/ui/checkbox";
import { FieldBox } from "@/components/ui/FieldBox";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

/**
 * The Columns picker, as the IPAS list draws it: an icon button with the count
 * of hidden columns, and a checkbox per column. A `locked` column stays on.
 * `hidden` is a list of column keys; `onToggle(key)` flips one. The trigger is
 * the outline toolbar button ExportButton draws (36px, `icon-lg`), so the two sit as a
 * pair; with a count it widens to the 36px `lg` size.
 */
export default function ColumnsMenu({ columns, hidden, onToggle, className }) {
  return (
    <Dropdown
      usePortal
      placement="bottom-end"
      matchTriggerWidth={false}
      className={cn("w-auto shrink-0", className)}
      trigger={({ isOpen }) => (
        <Button
          type="button"
          size={hidden.length > 0 ? "lg" : "icon-lg"}
          variant="outline"
          aria-haspopup="dialog"
          aria-expanded={isOpen}
          aria-label={hidden.length > 0 ? `Columns, ${hidden.length} hidden` : "Columns"}
          title="Columns"
        >
          <Columns3 size={14} />
          {hidden.length > 0 && <span className="text-[12px] tabular-nums">{hidden.length}</span>}
        </Button>
      )}
    >
      {() => (
        <div className="flex max-h-[min(60dvh,24rem)] w-56 flex-col gap-1 overflow-y-auto overscroll-contain p-2" role="group" aria-label="Columns shown">
          {columns.map((column) => (
            <FieldBox inline key={column.key} className="rounded-md px-1.5 py-1 text-[13px] hover:bg-muted">
              <Checkbox
                checked={column.locked || !hidden.includes(column.key)}
                disabled={column.locked}
                onCheckedChange={() => onToggle(column.key)}
                aria-label={column.label}
              />
              {column.label}
            </FieldBox>
          ))}
        </div>
      )}
    </Dropdown>
  );
}
