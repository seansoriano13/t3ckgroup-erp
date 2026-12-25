import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ChevronDown, ChevronUp, Plus } from "lucide-react";
import toast from "react-hot-toast";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { FieldBox } from "@/components/ui/FieldBox";
import { Input } from "@/components/ui/input";
import { SelectField } from "@/components/ui/SelectField";
import { Switch } from "@/components/ui/switch";
import PageLoading from "@/components/ui/PageLoading";
import { facilitiesService } from "@/services/facilitiesService";
import { WEEKDAYS } from "@/utils/facilityStatus";
import SettingsCard from "./SettingsCard";

const SCHEDULES = [
  { value: "every", label: "Every day" },
  { value: "chosen", label: "Chosen weekdays" },
];

/** The rooms drawn on the area's floor; one another area holds is shown but not for picking. */
function RoomSelect({ area, areas, maps, disabled, onChange }) {
  const rooms = maps.find((m) => m.floor === area.floor)?.layout.rooms;
  if (!rooms || !area.active) return null;
  const holderOf = (key) => areas.find((a) => a.id !== area.id && a.active && a.floor === area.floor && a.map_room === key);
  const options = [
    { value: "", label: "Not on the map" },
    ...rooms.map((room) => {
      const holder = holderOf(room.key);
      return { value: room.key, label: holder ? `${room.name} (${holder.name})` : room.name, disabled: !!holder };
    }),
  ];
  return (
    <SelectField
      size="sm"
      aria-label={`Room on the map of ${area.name}`}
      className="w-56 max-w-full"
      options={options}
      value={rooms.some((r) => r.key === area.map_room) ? area.map_room : ""}
      disabled={disabled}
      onChange={(value) => onChange(value || null)}
    />
  );
}

/** Settings > Facilities (#1854): add, rename, reorder, retire and restore areas, and set each one's floor and schedule. */
export default function FacilityAreaManager() {
  const queryClient = useQueryClient();
  const [newName, setNewName] = useState("");
  const { data: areas = [], isLoading } = useQuery({ queryKey: ["facilities", "areas"], queryFn: facilitiesService.listAreas });

  // The drawn floors (#1816), for each area's "Room on the map".
  const { data: maps = [] } = useQuery({ queryKey: ["facilities", "maps"], queryFn: facilitiesService.listMaps });

  const change = useMutation({
    mutationFn: (run) => run(),
    onError: (err) => toast.error(err.message),
    // Also after a refusal, so the boxes show what is stored.
    onSettled: () => queryClient.invalidateQueries({ queryKey: ["facilities"] }),
  });
  const save = (area, patch) => change.mutate(() => facilitiesService.saveArea({ ...area, ...patch }));

  const add = (e) => {
    e.preventDefault();
    if (!newName.trim()) return;
    change.mutate(async () => {
      await facilitiesService.saveArea({ name: newName.trim() });
      setNewName("");
      toast.success("Area added.");
    });
  };

  const move = (index, step) => {
    const ids = areas.map((a) => a.id);
    const [id] = ids.splice(index, 1);
    ids.splice(index + step, 0, id);
    change.mutate(() => facilitiesService.reorderAreas(ids));
  };

  // An empty or unchanged name puts the saved name back in the box.
  const rename = (area, input) => {
    const name = input.value.trim();
    if (!name || name === area.name) {
      input.value = area.name;
      return;
    }
    save(area, { name });
  };

  const setFloor = (area, input) => {
    const floor = input.value.trim() === "" ? null : Number(input.value);
    if (floor !== null && !(Number.isInteger(floor) && floor >= 1 && floor <= 50)) {
      toast.error("The floor is a number from 1 to 50.");
      input.value = area.floor ?? "";
      return;
    }
    // A room belongs to a floor, so a new floor leaves it.
    if (floor !== area.floor) save(area, { floor, map_room: null });
  };

  const setDay = (area, day, on) => {
    const weekdays = on ? [...area.weekdays, day].sort() : area.weekdays.filter((d) => d !== day);
    if (!weekdays.length) {
      toast.error("Choose at least one weekday.");
      return;
    }
    save(area, { weekdays });
  };

  const blurOnEnter = (e) => e.key === "Enter" && e.currentTarget.blur();

  return (
    <SettingsCard
      title="Facilities"
      description="The areas that get cleaned. One that is switched off is retired: it leaves the list from that day and keeps its history."
    >
      <div className="space-y-4 p-5">
        <form onSubmit={add} className="flex items-center gap-2">
          <Input value={newName} onChange={(e) => setNewName(e.target.value)} placeholder="New area name" aria-label="New area name" />
          <Button type="submit" disabled={!newName.trim() || change.isPending}>
            <Plus size={14} /> Add
          </Button>
        </form>
        {isLoading ? <PageLoading label="areas" className="py-6" /> : areas.length === 0 ? (
          <p className="rounded-lg border border-dashed border-border px-4 py-6 text-sm text-muted-foreground">No areas yet.</p>
        ) : (
          <ul className="divide-y divide-border rounded-xl border border-border">
            {areas.map((area, i) => (
              <li key={area.id} aria-label={area.name} className="flex items-start gap-2 p-3">
                <div className="flex flex-col">
                  <Button variant="ghost" size="icon" className="h-5 w-6" disabled={i === 0 || change.isPending} onClick={() => move(i, -1)} aria-label={`Move ${area.name} up`}>
                    <ChevronUp size={14} />
                  </Button>
                  <Button variant="ghost" size="icon" className="h-5 w-6" disabled={i === areas.length - 1 || change.isPending} onClick={() => move(i, 1)} aria-label={`Move ${area.name} down`}>
                    <ChevronDown size={14} />
                  </Button>
                </div>
                <div className="min-w-0 flex-1 space-y-2">
                  <div className="flex items-center gap-2">
                    <Input
                      key={area.name}
                      defaultValue={area.name}
                      aria-label={`Name of ${area.name}`}
                      onBlur={(e) => rename(area, e.target)}
                      onKeyDown={blurOnEnter}
                      containerClassName="min-w-0 flex-1"
                    />
                    <span className="w-10 text-right text-xs text-muted-foreground max-sm:hidden">{area.active ? "On" : "Off"}</span>
                    <Switch
                      checked={area.active}
                      disabled={change.isPending}
                      aria-label={`${area.name} is on`}
                      onCheckedChange={(on) => change.mutate(() => facilitiesService.setAreaActive(area.id, on))}
                    />
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <Input
                      key={area.floor ?? "none"}
                      type="number"
                      min={1}
                      max={50}
                      defaultValue={area.floor ?? ""}
                      placeholder="Floor"
                      aria-label={`Floor of ${area.name}`}
                      onBlur={(e) => setFloor(area, e.target)}
                      onKeyDown={blurOnEnter}
                      containerClassName="w-20"
                    />
                    <SelectField
                      size="sm"
                      aria-label={`Schedule of ${area.name}`}
                      className="w-44"
                      options={SCHEDULES}
                      value={area.weekdays ? "chosen" : "every"}
                      disabled={change.isPending}
                      // Chosen weekdays starts at Monday to Friday, to be adjusted.
                      onChange={(value) => save(area, { weekdays: value === "every" ? null : [1, 2, 3, 4, 5] })}
                    />
                    <RoomSelect
                      area={area}
                      areas={areas}
                      maps={maps}
                      disabled={change.isPending}
                      onChange={(map_room) => save(area, { map_room })}
                    />
                  </div>
                  {area.weekdays && (
                    <div className="flex flex-wrap gap-x-3 gap-y-1">
                      {WEEKDAYS.map((day) => (
                        <FieldBox key={day.value} inline label={day.label} className="min-h-8 gap-1.5 text-xs font-medium normal-case tracking-normal text-foreground">
                          <Checkbox
                            tone="neutral"
                            checked={area.weekdays.includes(day.value)}
                            disabled={change.isPending}
                            onCheckedChange={(on) => setDay(area, day.value, on)}
                          />
                          <span>{day.label}</span>
                        </FieldBox>
                      ))}
                    </div>
                  )}
                </div>
              </li>
            ))}
          </ul>
        )}
      </div>
    </SettingsCard>
  );
}
