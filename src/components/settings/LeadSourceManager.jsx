import { useState } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { leadSourceService } from "../../services/leadSourceService";
import { Plus } from "lucide-react";
import toast from "react-hot-toast";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { FieldBox } from "@/components/ui/FieldBox";
import PageLoading from "@/components/ui/PageLoading";
import SettingsCard from "./SettingsCard";

export default function LeadSourceManager() {
  const queryClient = useQueryClient();
  const [newValue, setNewValue] = useState("");
  const [newLabel, setNewLabel] = useState("");
  const [isAdding, setIsAdding] = useState(false);

  const { data: leadSources, isLoading } = useQuery({
    queryKey: ["leadSources", "all"],
    queryFn: () => leadSourceService.getAllLeadSources(),
  });

  const addMutation = useMutation({
    mutationFn: (payload) => leadSourceService.addLeadSource(payload),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["leadSources"] });
      toast.success("Lead source added successfully!");
      setNewValue("");
      setNewLabel("");
      setIsAdding(false);
    },
    onError: (err) => toast.error(err.message),
  });

  const toggleMutation = useMutation({
    mutationFn: ({ value, isActive }) =>
      leadSourceService.toggleLeadSource(value, isActive),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["leadSources"] });
      toast.success("Lead source updated!");
    },
    onError: (err) => toast.error(err.message),
  });

  const handleAdd = (e) => {
    e.preventDefault();
    if (!newValue.trim() || !newLabel.trim()) return;
    addMutation.mutate({ value: newValue, label: newLabel });
  };

  return (
    <SettingsCard
      title="Lead sources"
      action={
        !isAdding && (
          <Button variant="ghost" onClick={() => setIsAdding(true)}>
            <Plus size={14} /> Add New
          </Button>
        )
      }
    >
      <div className="p-5">
        {isAdding && (
          <form
            onSubmit={handleAdd}
            className="flex flex-col sm:flex-row sm:items-end gap-3 mb-6 p-4 rounded-xl border border-border bg-muted/20"
          >
            <div className="flex-1 space-y-1">
              <FieldBox label="Value (ID)" required />
              <Input
                type="text"
                value={newValue}
                onChange={(e) => setNewValue(e.target.value.toUpperCase())}
                placeholder="e.g. LINKEDIN"
                containerClassName="w-full" className="uppercase"
                required
              />
            </div>
            <div className="flex-1 space-y-1">
              <FieldBox label="Display Label" required />
              <Input
                type="text"
                value={newLabel}
                onChange={(e) => setNewLabel(e.target.value)}
                placeholder="e.g. LinkedIn"
                containerClassName="w-full"
                required
              />
            </div>
            {/* sm:mb-1 centres the buttons on the 40px boxes beside them. */}
            <div className="flex items-center gap-2 sm:mb-1">
              <Button
                type="button"
                variant="outline"
                onClick={() => setIsAdding(false)}
              >
                Cancel
              </Button>
              <Button
                type="submit"
                disabled={addMutation.isPending}
              >
                Save
              </Button>
            </div>
          </form>
        )}

        {isLoading ? (
          <PageLoading label="lead sources" className="py-6" />
        ) : leadSources?.length === 0 ? (
          // The same dashed empty box as the other Settings lists.
          <p className="rounded-lg border border-dashed border-border px-4 py-6 text-sm text-muted-foreground">
            No lead sources found.
          </p>
        ) : (
          // One liner list, as on Venues: a long label wraps and the switch stays in its row.
          <ul className="divide-y divide-border rounded-xl border border-border">
            {leadSources?.map((source) => (
              <li key={source.value} className={`flex items-center gap-3 px-3 py-2 ${source.is_active ? "" : "bg-muted/20"}`}>
                <div className="min-w-0 flex-1">
                  <p className={`text-sm font-semibold break-words ${source.is_active ? "text-foreground" : "text-muted-foreground"}`}>{source.label}</p>
                  <p className="mt-0.5 text-label font-mono break-all text-muted-foreground">{source.value}</p>
                </div>
                <span className="w-8 shrink-0 text-right text-xs text-muted-foreground">{source.is_active ? "On" : "Off"}</span>
                <Switch
                  checked={source.is_active}
                  disabled={toggleMutation.isPending}
                  aria-label={`${source.label} is on`}
                  onCheckedChange={(on) => toggleMutation.mutate({ value: source.value, isActive: on })}
                />
              </li>
            ))}
          </ul>
        )}
      </div>
    </SettingsCard>
  );
}
