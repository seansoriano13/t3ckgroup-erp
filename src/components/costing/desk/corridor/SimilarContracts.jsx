/**
 * Similar finished contracts (#1991), at the foot of the Bid decision card: up to five SORs we won and finished
 * that look like this bid, each with why, how long it took and what came back or was missing. It informs only.
 *
 * What is listed, and which amounts are sent, is the database's: only SORs the viewer may open. One can be marked
 * "Not similar" or added by hand, for this bid; both leave a history line and can be undone.
 */
import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Link } from "react-router";

import { Button } from "../../../ui/button";
import { Input } from "../../../ui/input";
import QueryError from "../../../ui/QueryError";
import { pesos } from "../../gridFormat";
import { costingKeys } from "../../costingKeys";
import { costingMatrixService } from "../../../../services/costingMatrixService";
import { formatDate } from "../../../../utils/formatDate";
import { sorHref } from "../../../../utils/sorLink";
import { SIMILAR_CHANGE, nothingWentWrong, similarReasons, similarRef, similarRepair, similarTiming } from "../../../../utils/similarContracts";

const SorLink = ({ sor }) => (
  <Link to={sorHref(sor.id)} className="font-mono text-xs font-semibold underline-offset-4 hover:underline">
    {similarRef(sor)}
  </Link>
);

function Item({ sor, busy, onMark }) {
  const reasons = similarReasons(sor.reasons);
  const added = sor.added;
  return (
    <li className="space-y-0.5 py-2.5" data-testid="similar-item">
      <div className="flex items-baseline justify-between gap-3">
        <SorLink sor={sor} />
        {sor.amount != null && <span className="shrink-0 text-xs font-semibold tabular-nums">{pesos(sor.amount)}</span>}
      </div>
      <p className="break-words text-sm font-medium">{sor.title}</p>
      <p className="break-words text-xs text-muted-foreground">{sor.client}</p>
      {added && (
        <p className="text-xs text-muted-foreground">
          Added by {added.by ?? "someone"}, {formatDate(added.at)}
        </p>
      )}
      {reasons.length > 0 && <p className="break-words text-xs">{reasons.join(" · ")}</p>}
      <p className="text-xs text-muted-foreground">{similarTiming(sor)}</p>
      {sor.came_back?.length > 0 && (
        <p className="break-words text-xs text-amber-11">Came back: {sor.came_back.map(similarRepair).join("; ")}</p>
      )}
      {sor.missing?.length > 0 && <p className="break-words text-xs text-amber-11">Was missing: {sor.missing.join("; ")}</p>}
      <div className="flex items-end justify-between gap-2">
        <p className="min-w-0 text-xs text-muted-foreground">{nothingWentWrong(sor) ? "Nothing came back or was missing." : ""}</p>
        <Button type="button" variant="ghost" size="xs" className="shrink-0" disabled={busy} aria-label={`${added ? "Remove" : "Not similar"}: ${similarRef(sor)}`} onClick={() => onMark(sor.id, added ? "removed" : "hidden")}>
          {added ? "Remove" : "Not similar"}
        </Button>
      </div>
    </li>
  );
}

function AddByHand({ opportunityId, listed, busy, onAdd, onCancel }) {
  const [term, setTerm] = useState("");
  const words = term.trim();
  const { data, error, refetch, isFetching } = useQuery({
    queryKey: costingKeys.similarSearch(opportunityId, words),
    queryFn: () => costingMatrixService.searchSimilar(opportunityId, words),
    enabled: words.length >= 2,
  });
  const found = (data ?? []).filter((sor) => !listed.includes(sor.id));
  return (
    <div className="space-y-1.5">
      <div className="flex items-center gap-2">
        <Input aria-label="Find a finished SOR to add" placeholder="SOR number, title or client" value={term} onChange={(e) => setTerm(e.target.value)} containerClassName="min-w-0 flex-1" autoFocus />
        <Button type="button" variant="ghost" size="sm" onClick={onCancel}>
          Cancel
        </Button>
      </div>
      {error && <QueryError error={error} onRetry={refetch} />}
      {words.length >= 2 && !error && found.length === 0 && <p className="text-xs text-muted-foreground">{isFetching ? "Looking…" : "No finished SOR you can open matches."}</p>}
      {found.length > 0 && (
        <ul className="divide-y divide-border">
          {found.map((sor) => (
            <li key={sor.id} className="flex items-center justify-between gap-3 py-1.5">
              <div className="min-w-0">
                <p className="truncate font-mono text-xs font-semibold">{similarRef(sor)}</p>
                <p className="truncate text-xs text-muted-foreground">
                  {sor.title} · {sor.client}
                </p>
              </div>
              <Button type="button" variant="outline" size="xs" className="shrink-0" disabled={busy} aria-label={`Add ${similarRef(sor)}`} onClick={() => onAdd(sor.id)}>
                Add
              </Button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function Changes({ hidden, history, busy, onMark }) {
  return (
    <div className="space-y-2">
      {hidden.length > 0 && (
        <ul className="divide-y divide-border" aria-label="Marked not similar">
          {hidden.map((sor) => (
            <li key={sor.id} className="flex items-center justify-between gap-3 py-1.5">
              <div className="min-w-0">
                <SorLink sor={sor} />
                <p className="truncate text-xs text-muted-foreground">{sor.title}</p>
              </div>
              <Button type="button" variant="ghost" size="xs" className="shrink-0" disabled={busy} aria-label={`Show again: ${similarRef(sor)}`} onClick={() => onMark(sor.id, "shown")}>
                Show again
              </Button>
            </li>
          ))}
        </ul>
      )}
      <ul className="space-y-0.5 text-xs text-muted-foreground" aria-label="Changes to this list">
        {history.map((line) => (
          <li key={line.id}>
            {SIMILAR_CHANGE[line.action]}: {similarRef(line)}. {line.by ?? "Someone"}, {formatDate(line.at)}
          </li>
        ))}
      </ul>
    </div>
  );
}

export default function SimilarContracts({ opportunityId, writes }) {
  const [adding, setAdding] = useState(false);
  const [showChanges, setShowChanges] = useState(false);
  const { data, error, refetch } = useQuery({
    queryKey: costingKeys.similar(opportunityId),
    queryFn: () => costingMatrixService.similarContracts(opportunityId),
  });

  if (error) {
    return (
      <div className="border-t border-border px-4 py-3">
        <QueryError error={error} onRetry={refetch} />
      </div>
    );
  }
  if (!data) return null;

  const { items, hidden, history } = data;
  const onMark = (id, action) =>
    writes.run(async () => {
      await costingMatrixService.markSimilar(opportunityId, id, action);
      setAdding(false);
    });

  return (
    <section className="space-y-1 border-t border-border px-4 py-3" aria-label="Similar finished contracts" data-testid="similar-contracts">
      <h4 className="text-sm font-semibold">Similar finished contracts</h4>
      {items.length === 0 ? (
        <p className="text-sm text-muted-foreground">No finished contract looks like this one.</p>
      ) : (
        <ul className="divide-y divide-border">
          {items.map((sor) => (
            <Item key={sor.id} sor={sor} busy={writes.busy} onMark={onMark} />
          ))}
        </ul>
      )}
      {adding ? (
        <AddByHand opportunityId={opportunityId} listed={items.map((sor) => sor.id)} busy={writes.busy} onAdd={(id) => onMark(id, "added")} onCancel={() => setAdding(false)} />
      ) : (
        <div className="flex flex-wrap items-center justify-between gap-2">
          <Button type="button" variant="ghost" size="xs" className="-ml-2" onClick={() => setAdding(true)}>
            Add a contract
          </Button>
          {history.length > 0 && (
            <Button type="button" variant="ghost" size="xs" aria-expanded={showChanges} onClick={() => setShowChanges((v) => !v)}>
              {showChanges ? "Hide changes" : "Show changes"}
            </Button>
          )}
        </div>
      )}
      {showChanges && history.length > 0 && <Changes hidden={hidden} history={history} busy={writes.busy} onMark={onMark} />}
    </section>
  );
}
