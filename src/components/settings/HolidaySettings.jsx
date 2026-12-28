import { useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Plus, Trash2 } from "lucide-react";
import toast from "react-hot-toast";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { SelectField } from "@/components/ui/SelectField";
import ConfirmDialog from "@/components/ui/ConfirmDialog";
import PageLoading from "@/components/ui/PageLoading";
import { useAuth } from "@/context/AuthContext";
import { holidayService } from "@/services/holidayService";
import { HOLIDAY_KINDS } from "@/utils/holidays";
import SettingsCard from "./SettingsCard";

// The same key ApplyLeaveModal reads the list under.
const HOLIDAYS_QUERY_KEY = ["companyHolidays"];

const KIND_OPTIONS = Object.entries(HOLIDAY_KINDS).map(([value, label]) => ({ value, label }));

const formatDay = (date) =>
  new Date(`${date}T00:00:00`).toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric" });

const thisYear = () => Number(new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Manila" }).slice(0, 4));

/**
 * Settings > HR & Schedule > Holidays: the company holiday list. A leave range skips the days the
 * whole office is closed, and every holiday shows on the Calendar. HR and Super Admin keep it.
 */
export default function HolidaySettings() {
  const { user } = useAuth();
  const queryClient = useQueryClient();
  const [year, setYear] = useState(() => thisYear() + 1);
  const [form, setForm] = useState({ holidayDate: "", name: "", kind: "REGULAR", region: "" });
  const [removing, setRemoving] = useState(null);

  const { data: holidays = [], isLoading } = useQuery({
    queryKey: HOLIDAYS_QUERY_KEY,
    queryFn: () => holidayService.getHolidays(),
  });

  const years = useMemo(() => {
    const found = new Set([thisYear(), thisYear() + 1, year]);
    holidays.forEach((h) => found.add(Number(h.holiday_date.slice(0, 4))));
    return [...found].sort((a, b) => a - b).map((y) => ({ value: String(y), label: String(y) }));
  }, [holidays, year]);

  const shown = holidays.filter((h) => h.holiday_date.startsWith(`${year}-`));

  const change = useMutation({
    mutationFn: (run) => run(),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: HOLIDAYS_QUERY_KEY });
      queryClient.invalidateQueries({ queryKey: ["calendar-entries"] });
    },
    onError: (err) => toast.error(err.message),
  });

  const canAdd = form.holidayDate && form.name.trim() && !change.isPending;

  const add = (e) => {
    e.preventDefault();
    if (!canAdd) return;
    change.mutate(async () => {
      await holidayService.addHoliday(form, user?.id);
      setYear(Number(form.holidayDate.slice(0, 4)));
      setForm({ holidayDate: "", name: "", kind: form.kind, region: "" });
      toast.success("Holiday added.");
    });
  };

  return (
    <SettingsCard
      title="Holidays"
      description="Leave filed over several days skips the days the whole office is closed. Every holiday shows on the Calendar. A special working day and a regional holiday are shown, but not skipped."
      action={<SelectField options={years} value={String(year)} onChange={(v) => setYear(Number(v))} size="sm" aria-label="Year" />}
    >
      <div className="p-5 space-y-4">
        <form onSubmit={add} className="grid gap-2 sm:grid-cols-[9rem_1fr_13rem_10rem_auto] sm:items-center">
          <Input
            type="date"
            value={form.holidayDate}
            onChange={(e) => setForm({ ...form, holidayDate: e.target.value })}
            aria-label="Holiday date"
          />
          <Input
            value={form.name}
            onChange={(e) => setForm({ ...form, name: e.target.value })}
            placeholder="Holiday name"
            aria-label="Holiday name"
          />
          <SelectField options={KIND_OPTIONS} value={form.kind} onChange={(kind) => setForm({ ...form, kind })} aria-label="Kind of holiday" />
          <Input
            value={form.region}
            onChange={(e) => setForm({ ...form, region: e.target.value })}
            placeholder="Place (optional)"
            aria-label="Place, for a regional holiday"
          />
          <Button type="submit" disabled={!canAdd}>
            <Plus size={14} /> Add
          </Button>
        </form>

        {isLoading ? (
          <PageLoading label="holidays" className="py-6" />
        ) : shown.length === 0 ? (
          <p className="rounded-lg border border-dashed border-border px-4 py-6 text-sm text-muted-foreground">No holidays for {year} yet.</p>
        ) : (
          <ul className="divide-y divide-border border border-border rounded-xl">
            {shown.map((h) => (
              <li key={h.id} className="flex items-center gap-3 p-3">
                <span className="w-28 shrink-0 text-sm font-semibold tabular-nums text-foreground">{formatDay(h.holiday_date)}</span>
                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm text-foreground">{h.name}</p>
                  <p className="text-xs text-muted-foreground">
                    {HOLIDAY_KINDS[h.kind] ?? h.kind}
                    {h.region ? ` · ${h.region} only` : ""}
                  </p>
                </div>
                <Button
                  variant="ghost"
                  size="icon"
                  aria-label={`Remove ${h.name}`}
                  disabled={change.isPending}
                  onClick={() => setRemoving(h)}
                >
                  <Trash2 size={14} />
                </Button>
              </li>
            ))}
          </ul>
        )}
      </div>
      <ConfirmDialog
        open={Boolean(removing)}
        onOpenChange={(open) => !open && setRemoving(null)}
        title={`Remove ${removing?.name ?? ""}?`}
        description="Leave already filed stays as it is. New leave over this day will count it as a working day."
        confirmLabel="Remove"
        cancelLabel="Keep it"
        tone="destructive"
        onConfirm={() => {
          const holiday = removing;
          change.mutate(async () => {
            await holidayService.removeHoliday(holiday, user?.id);
            toast.success("Holiday removed.");
          });
        }}
      />
    </SettingsCard>
  );
}
