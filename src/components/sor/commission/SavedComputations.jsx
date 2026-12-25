import { useState } from "react";
import { Search } from "lucide-react";
import { formatPHP } from "../../../constants/sor";
import { usePaging } from "../../../hooks/usePaging";
import { computationNumber, computeCommission } from "../../../utils/commissionComputation";
import StatusBadge from "../../StatusBadge";
import { Input } from "../../ui/input";
import { TablePager } from "../../ui/TablePager";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "../../ui/table";
import { computationState, formatContractDate } from "./commissionView";

const words = (c) => [computationNumber(c.number), c.clientName, c.projectTitle, ...c.departments.flatMap((d) => d.parts.flatMap((p) => p.names))].join(" ").toLowerCase();

/** Every saved Commission Computation, newest first. A row opens it in the form above. */
export default function SavedComputations({ saved, openId, onOpen }) {
  const [search, setSearch] = useState("");
  const wanted = search.trim().toLowerCase();
  const rows = wanted ? saved.filter((c) => words(c).includes(wanted)) : saved;
  const paging = usePaging(rows, { initialPageSize: 10 });

  return (
    <section aria-label="Saved computations" className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="text-sm font-semibold text-foreground">Saved computations</h2>
        {saved.length > 0 && (
          <Input
            icon={Search}
            type="search"
            aria-label="Search saved computations"
            placeholder="Client, project or name"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            containerClassName="w-full sm:w-64"
            className="h-8 text-xs"
          />
        )}
      </div>
      {rows.length === 0 ? (
        <p className="text-sm text-muted-foreground">{saved.length === 0 ? "Nothing saved yet." : "Nothing matches."}</p>
      ) : (
        <>
          <Table stackOnPhone>
            <TableHeader>
              <TableRow>
                <TableHead phone="title">Client</TableHead>
                <TableHead>Number</TableHead>
                <TableHead className="text-right">Contract value</TableHead>
                <TableHead className="text-right">Commission Pool</TableHead>
                <TableHead>Collected</TableHead>
                <TableHead>State</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {paging.rows.map((c) => (
                <TableRow key={c.id} aria-selected={c.id === openId} onClick={() => onOpen(c.id)} className="cursor-pointer aria-selected:bg-muted/60">
                  <TableCell>
                    <p className="font-medium text-foreground">{c.clientName}</p>
                    {c.projectTitle && <p className="text-xs text-muted-foreground">{c.projectTitle}</p>}
                  </TableCell>
                  <TableCell className="tabular-nums text-muted-foreground">{computationNumber(c.number)}</TableCell>
                  <TableCell className="text-right tabular-nums text-muted-foreground">{formatPHP(c.contractValue)}</TableCell>
                  <TableCell className="text-right font-medium tabular-nums text-foreground">{formatPHP(computeCommission(c).pool)}</TableCell>
                  <TableCell className="tabular-nums text-muted-foreground">{formatContractDate(c.collectedOn) ?? "—"}</TableCell>
                  <TableCell>
                    <StatusBadge {...computationState(c)} />
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
          <TablePager {...paging} noun="computations" />
        </>
      )}
    </section>
  );
}
