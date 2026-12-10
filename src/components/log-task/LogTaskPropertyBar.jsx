import React from "react";
import { Clock, ChevronDown } from "lucide-react";
import DatePicker from "react-datepicker";
import { formatTaskDateTime } from "../../utils/formatDate";
import Dropdown from "../ui/Dropdown";
import CategoryDropdown from "../dropdowns/CategoryDropdown";
import PriorityDropdown from "../dropdowns/PriorityDropdown";
import PropertyPill from "../ui/PropertyPill";
import { Button } from "../ui/button";
import { Input } from "@/components/ui/input";
import { FieldBox } from "@/components/ui/FieldBox";

export default function LogTaskPropertyBar({
  formData,
  setFormData,
  categories, // Pass the filtered array without the text-search applied
  isLoadingData,
  categoryRef,
  priorityRef,
  endTimeRef,
  setCommitteeRole,
  setOthersRemarks,
  openPopover,
  onTogglePopover,
  mode = "normal",
}) {
  return (
    <div className="flex flex-wrap items-center gap-1.5 sm:gap-2 py-2.5 border-t border-mauve-3/40 animate-content-in stagger-3 relative z-20">
      {/* Category Dropdown */}
      <div className="relative z-popover" ref={categoryRef}>
        <CategoryDropdown
          isOpen={openPopover === "category"}
          onToggle={() => onTogglePopover("category")}
          onClose={() => onTogglePopover(null)}
          usePortal
          value={formData.categoryId}
          onChange={(newCategoryId) => {
            setFormData((p) => ({ ...p, categoryId: newCategoryId }));
          }}
          categories={categories}
          isLoading={isLoadingData}
          disabled={!formData.loggedById}
          triggerClassName={`property-pill whitespace-nowrap ${openPopover === "category" || formData.categoryId ? "active" : ""}`}
          onResetOthers={() => {
            setCommitteeRole("");
            setOthersRemarks("");
          }}
        />
      </div>

      {/* Priority Dropdown */}
      <div className="relative z-popover" ref={priorityRef}>
        <PriorityDropdown
          isOpen={openPopover === "priority"}
          onToggle={() => onTogglePopover("priority")}
          onClose={() => onTogglePopover(null)}
          usePortal
          value={formData.priority}
          onChange={(newPriority) => {
            setFormData((p) => ({ ...p, priority: newPriority }));
          }}
          triggerClassName={`property-pill whitespace-nowrap ${openPopover === "priority" || (formData.priority && formData.priority !== "NORMAL") ? "active" : ""}`}
        />
      </div>

      {/* Time Dropdown */}
      <div className="relative z-popover" ref={endTimeRef}>
        <Dropdown
          isOpen={openPopover === "endTime"}
          onToggle={() => onTogglePopover("endTime")}
          onClose={() => onTogglePopover(null)}
          usePortal
          placement="bottom-end"
          className="z-popover"
          popoverClassName="absolute top-full mt-1.5 bg-muted border border-border rounded-xl shadow-2xl z-popover p-4 popover-enter"
          trigger={({ isOpen }) => (
            <PropertyPill
              isActive={mode === "automation" ? formData.dueOffsetDays !== undefined && formData.dueOffsetDays !== "" : !!formData.endAt}
              isOpen={isOpen}
              icon={Clock}
              className="whitespace-nowrap"
            >
              {mode === "automation"
                ? formData.dueOffsetDays !== undefined && formData.dueOffsetDays !== ""
                  ? `Due in ${formData.dueOffsetDays} day(s)`
                  : "Set Target Due"
                : formData.endAt
                ? formatTaskDateTime(formData.endAt)
                : "Set End Time"}
            </PropertyPill>
          )}
        >
          {({ close }) => (
            <>
              <FieldBox label={mode === "automation" ? "Target Due Date" : "End Date & Time"} className="block mb-4" />
              <div className="w-full py-1">
                {mode === "automation" ? (
                  <div className="px-1">
                    <p className="text-xs text-muted-foreground mb-3">
                      How many days after the deal enters this stage should this task be due?
                    </p>
                    <Input
                      type="number"
                      min="0"
                      value={formData.dueOffsetDays || ""}
                      onChange={(e) =>
                        setFormData((p) => ({ ...p, dueOffsetDays: e.target.value }))
                      }
                      containerClassName="w-full"
                      placeholder="e.g. 3"
                    />
                  </div>
                ) : (
                  <DatePicker
                    selected={formData.endAt ? new Date(formData.endAt) : null}
                    onChange={(date) =>
                      setFormData((p) => ({
                        ...p,
                        endAt: date ? date.toISOString() : "",
                      }))
                    }
                    inline
                    showTimeSelect
                    timeIntervals={15}
                    timeCaption="Time"
                    dateFormat="Pp"
                  />
                )}
              </div>
              <div className="flex justify-end mt-3 pt-2 border-t border-border">
                <Button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    close();
                  }}
                  style={{ backgroundColor: "var(--primary)" }}
                  className="h-auto px-4 py-1.5 text-primary-foreground rounded-lg text-[11px] font-bold hover:opacity-90 transition-all shadow-sm"
                >
                  Done
                </Button>
              </div>
            </>
          )}
        </Dropdown>
      </div>
    </div>
  );
}
