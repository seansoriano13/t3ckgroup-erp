import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ChevronDown, ChevronUp, Plus, Trash2 } from "lucide-react";
import toast from "react-hot-toast";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import ConfirmDialog from "@/components/ui/ConfirmDialog";
import { useAuth } from "@/context/AuthContext";
import { meetingRequestService } from "@/services/meetingRequestService";
import PageLoading from "@/components/ui/PageLoading";
import SettingsCard from "./SettingsCard";

/** Settings > Venues (#626): add, rename, reorder, switch off or on, and delete a Venue that has no requests. */
export default function VenueManager() {
  const { user } = useAuth();
  const queryClient = useQueryClient();
  const [newName, setNewName] = useState("");
  const [deleting, setDeleting] = useState(null); // the Venue the question is about

  const { data: venues = [], isLoading } = useQuery({
    queryKey: ["calendar-venues", "all"],
    queryFn: () => meetingRequestService.listVenues({ includeInactive: true }),
  });

  const refresh = () => queryClient.invalidateQueries({ queryKey: ["calendar-venues"] });
  const onError = (err) => toast.error(err.message);
  const change = useMutation({ mutationFn: (run) => run(), onSuccess: refresh, onError });

  const add = (e) => {
    e.preventDefault();
    if (!newName.trim()) return;
    change.mutate(async () => {
      await meetingRequestService.addVenue(newName, user?.id);
      setNewName("");
      toast.success("Venue added.");
    });
  };

  const move = (index, step) => {
    const next = [...venues];
    const [item] = next.splice(index, 1);
    next.splice(index + step, 0, item);
    change.mutate(() => meetingRequestService.reorderVenues(next, user?.id));
  };

  // An empty or unchanged name puts the saved name back in the box, so the page shows what is stored.
  const rename = (venue, input) => {
    const name = input.value.trim();
    if (!name || name === venue.name) {
      input.value = venue.name;
      return;
    }
    change.mutate(() => meetingRequestService.renameVenue(venue, name, user?.id));
  };

  return (
    <SettingsCard
      title="Venues"
      description="A Venue that is switched off is not offered in the Activity form and has no column in the day view. It still shows on its existing meetings. A Venue that has any request can only be switched off, not deleted."
    >
      <div className="p-5 space-y-4">
        {/* items-center keeps Add level with the taller name box. */}
        <form onSubmit={add} className="flex items-center gap-2">
          <Input value={newName} onChange={(e) => setNewName(e.target.value)} placeholder="New Venue name" aria-label="New Venue name" />
          <Button type="submit" disabled={!newName.trim() || change.isPending}>
            <Plus size={14} /> Add
          </Button>
        </form>
        {isLoading ? <PageLoading label="venues" className="py-6" /> : venues.length === 0 ? (
          // An empty list says so, like the IPAS lists, instead of drawing an empty box that reads as a stray line.
          <p className="rounded-lg border border-dashed border-border px-4 py-6 text-sm text-muted-foreground">No Venues yet.</p>
        ) : (
          <ul className="divide-y divide-border border border-border rounded-xl">
            {venues.map((venue, i) => (
              <li key={venue.id} className="flex items-center gap-2 p-3">
                <div className="flex flex-col">
                  <Button variant="ghost" size="icon" className="h-5 w-6" disabled={i === 0 || change.isPending} onClick={() => move(i, -1)} aria-label={`Move ${venue.name} up`}>
                    <ChevronUp size={14} />
                  </Button>
                  <Button variant="ghost" size="icon" className="h-5 w-6" disabled={i === venues.length - 1 || change.isPending} onClick={() => move(i, 1)} aria-label={`Move ${venue.name} down`}>
                    <ChevronDown size={14} />
                  </Button>
                </div>
                <Input
                  key={venue.name}
                  defaultValue={venue.name}
                  aria-label={`Name of ${venue.name}`}
                  onBlur={(e) => rename(venue, e.target)}
                  onKeyDown={(e) => e.key === "Enter" && e.currentTarget.blur()}
                  className="flex-1"
                />
                {/* On a phone the switch alone shows On or Off, so the name has room. */}
                <span className="text-xs text-muted-foreground w-10 text-right max-sm:hidden">{venue.active ? "On" : "Off"}</span>
                <Switch
                  checked={venue.active}
                  disabled={change.isPending}
                  aria-label={`${venue.name} is on`}
                  onCheckedChange={(on) => change.mutate(() => meetingRequestService.setVenueActive(venue, on, user?.id))}
                />
                <Button
                  variant="ghost"
                  size="icon"
                  aria-label={`Delete ${venue.name}`}
                  disabled={change.isPending}
                  onClick={() => setDeleting(venue)}
                >
                  <Trash2 size={14} />
                </Button>
              </li>
            ))}
          </ul>
        )}
      </div>
      <ConfirmDialog
        open={Boolean(deleting)}
        onOpenChange={(open) => !open && setDeleting(null)}
        title={`Delete ${deleting?.name ?? ""}?`}
        description="This cannot be undone."
        confirmLabel="Delete"
        cancelLabel="Keep it"
        tone="destructive"
        onConfirm={() => {
          const venue = deleting;
          change.mutate(async () => {
            await meetingRequestService.deleteVenue(venue, user?.id);
            toast.success("Venue deleted.");
          });
        }}
      />
    </SettingsCard>
  );
}
