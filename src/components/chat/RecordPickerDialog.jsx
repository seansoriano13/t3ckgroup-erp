import { useState } from "react";
import { useQuery } from "@tanstack/react-query";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import TabGroup from "@/components/ui/TabGroup";
import Spinner from "@/components/ui/Spinner";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";

/** A record's number (in monospace, as every record number is) and its title, with a dot between. */
export function RecordLine({ number, title, fallback }) {
  if (!number && !title) return <>{fallback}</>;
  return (
    <>
      {number && <span className="font-mono">{number}</span>}
      {number && title ? " · " : ""}
      {title}
    </>
  );
}

/**
 * Search one kind of record and pick one: Group Task References and chat references.
 * `search(kind, term)` answers `[{ recordId, number, title }]` with the viewer's own rights.
 */
export default function RecordPickerDialog({
  open,
  onOpenChange,
  title,
  description,
  kinds,
  search,
  queryKey,
  isTaken = () => false,
  onPick,
  busy = false,
}) {
  const [kind, setKind] = useState(kinds[0].value);
  const [term, setTerm] = useState("");
  const query = useQuery({
    queryKey: [queryKey, kind, term.trim()],
    queryFn: () => search(kind, term),
    enabled: open && term.trim().length >= 2,
  });
  const results = (query.data ?? []).filter((r) => !isTaken(kind, r.recordId));

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent layer="dialog-over" className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>{description}</DialogDescription>
        </DialogHeader>
        <TabGroup label="Kind of record" selectOnPhone={kinds.length > 4} tabs={kinds} activeTab={kind} onChange={setKind} />
        <Input
          autoFocus
          label="Number or title"
          placeholder="Type at least 2 letters or digits"
          value={term}
          onChange={(e) => setTerm(e.target.value)}
        />
        <div className="max-h-64 overflow-y-auto rounded-lg border border-border">
          {term.trim().length < 2 ? (
            <p className="p-3 text-sm text-muted-foreground">Search by number or title.</p>
          ) : query.isLoading ? (
            <div className="flex justify-center p-4">
              <Spinner />
            </div>
          ) : query.isError ? (
            <p className="p-3 text-sm text-destructive">Search failed. Try again.</p>
          ) : results.length === 0 ? (
            <p className="p-3 text-sm text-muted-foreground">Nothing found.</p>
          ) : (
            <ul className="divide-y divide-border">
              {results.map((r) => (
                <li key={r.recordId}>
                  <Button
                    type="button"
                    variant="ghost"
                    className="h-auto w-full justify-start rounded-none px-3 py-2 text-left"
                    disabled={busy}
                    onClick={() => onPick(kind, r)}
                  >
                    <span className="truncate">
                      <RecordLine number={r.number} title={r.title} fallback="Untitled" />
                    </span>
                  </Button>
                </li>
              ))}
            </ul>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}
