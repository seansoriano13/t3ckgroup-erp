import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import Avatar from "../Avatar";
import DontShowMe from "./DontShowMe.jsx";
import { useInNow } from "../../hooks/useWhosIn";
import { useEmployeeAvatarMap } from "../../hooks/useEmployeeAvatarMap";
import { employeeService } from "../../services/employeeService";
import { calendarService } from "../../services/calendarService";
import { manilaToday } from "@/lib/manilaDate";

// Faces shown before "Show all", so a full office does not push the Dashboard down.
const FIRST = 12;

/** Names and faces for a list of ids, from the employee list the app already has. */
function usePeople(ids) {
  const { data: employees = [] } = useQuery({
    queryKey: ["employees"],
    queryFn: () => employeeService.getAllEmployees(),
  });
  const wanted = new Set(ids);
  return employees.filter((e) => wanted.has(e.id)).sort((a, b) => a.name.localeCompare(b.name));
}

/** In now and Out today (#1961), under the work that waits on you. */
export default function WhosIn() {
  const { ids, status } = useInNow();
  const inNow = usePeople(ids);

  // Keyed by the Manila day, so a tab left open overnight reads the new day.
  const today = manilaToday();
  const outQuery = useQuery({
    queryKey: ["outToday", today],
    queryFn: () => calendarService.fetchOutToday(),
    refetchInterval: 5 * 60_000,
  });
  const out = usePeople(outQuery.data ?? []);

  const inNote =
    inNow.length > 0
      ? null
      : status === "connecting"
        ? "Connecting…"
        : status === "lost"
          ? "Can't see who's in right now."
          : "Nobody is showing as in.";
  const outNote = out.length > 0 ? null : outQuery.isError ? "Couldn't load who is out." : outQuery.isPending ? "Loading…" : "Nobody is out today.";

  return (
    <div className="border-t border-border px-4 py-3 md:px-6">
      <div className="grid gap-x-6 gap-y-4 md:grid-cols-2">
        <People title="In now" people={inNow} note={inNote} />
        <People title="Out today" people={out} note={outNote} />
      </div>
      <div className="mt-2 flex flex-wrap items-center justify-between gap-x-4 gap-y-1">
        <p className="text-xs text-muted-foreground">Shows who has the ERP open. It isn&apos;t attendance.</p>
        <DontShowMe />
      </div>
    </div>
  );
}

function People({ title, people, note }) {
  const [all, setAll] = useState(false);
  const avatarMap = useEmployeeAvatarMap();
  const shown = all ? people : people.slice(0, FIRST);
  return (
    <section aria-label={title} className="min-w-0">
      <h3 className="mb-2 text-sm font-semibold text-foreground">
        {title}
        {people.length > 0 && <span className="ml-1.5 font-normal tabular-nums text-muted-foreground">{people.length}</span>}
      </h3>
      {note ? (
        <p className="text-sm text-muted-foreground">{note}</p>
      ) : (
        <ul className="flex flex-wrap items-center gap-x-4 gap-y-2">
          {shown.map((person) => (
            <li key={person.id} className="flex min-w-0 items-center gap-2">
              <Avatar
                employeeId={person.id}
                name={person.name}
                src={avatarMap.get(person.id) ?? undefined}
                size="sm"
                className="rounded-full"
              />
              <span className="max-w-40 truncate text-sm text-foreground">{person.name}</span>
            </li>
          ))}
          {people.length > FIRST && (
            <li>
              <Button type="button" variant="link" className="h-auto min-h-6 p-0 text-sm" onClick={() => setAll((v) => !v)}>
                {all ? "Show fewer" : `Show all ${people.length}`}
              </Button>
            </li>
          )}
        </ul>
      )}
    </section>
  );
}
