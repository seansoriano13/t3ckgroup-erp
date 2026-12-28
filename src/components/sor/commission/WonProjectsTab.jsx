import { useEffect, useState } from "react";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { Briefcase, Search } from "lucide-react";
import { cn } from "@/lib/utils";
import { commissionService } from "../../../services/commissionService";
import { formatPHP } from "../../../constants/sor";
import HighlightText from "../../HighlightText";
import EmptyState from "../../ui/EmptyState";
import { Input } from "../../ui/input";
import PageLoading from "../../ui/PageLoading";
import QueryError from "../../ui/QueryError";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "../../ui/table";
import { TablePager } from "../../ui/TablePager";
import { Tooltip } from "../../ui/Tooltip";
import { formatContractDate, lateReason, paidIfRegular } from "./commissionView";
import { openSorWindow } from "./openSorWindow";
import { ReleaseName } from "./ReleaseFacts";
import { alreadyPaid, paidInAll } from "./warrantyView";

const LIST_HELP = "Every project with a PO date. Open one to see its commission. Your own amount is the only one shown to you.";
const FULL_HELP = "Every project with a PO date. Open one to see its commission.";

/** The viewer's own amount on one project: what is left of it after any cut. */
function OwnAmount({ mine, unrated }) {
  if (unrated) return <span className="text-muted-foreground" title="There is no Commission Rate for its PO date yet.">No rate yet</span>;
  if (!mine) return <span className="text-muted-foreground">No share</span>;
  // With a part kept back for the warranty (#1912), both parts together.
  const { warranty } = mine;
  const paid = paidInAll(mine);
  const cut = Math.abs(paid - mine.amount) >= 0.005;
  const toCome = warranty && !warranty.settled ? warranty.paid - alreadyPaid(warranty) : 0;
  const later = toCome >= 0.005 ? `${formatPHP(toCome)} of it comes later, from the part kept back for the warranty.` : "";
  return (
    <span className="font-medium text-foreground tabular-nums" title={[cut ? `${formatPHP(mine.amount)} before it was lowered. Open the project to see why.` : paidIfRegular(), later].filter(Boolean).join(" ")}>
      {formatPHP(paid)}
    </span>
  );
}

const dateOr = (date) => (date ? formatContractDate(date) : "Not yet");

/**
 * The projects the company has won (#1905), for every employee: the SORs with a Contract Date. A row opens
 * the SOR window. The database pages and searches the list, and leaves out what this viewer may not see.
 */
export default function WonProjectsTab() {
  const [typed, setTyped] = useState("");
  const [asked, setAsked] = useState({ search: "", page: 1, pageSize: 25 });
  useEffect(() => {
    const search = typed.trim();
    const timer = setTimeout(() => setAsked((now) => (now.search === search ? now : { ...now, search, page: 1 })), 300);
    return () => clearTimeout(timer);
  }, [typed]);

  const { data, error, refetch, isPlaceholderData } = useQuery({
    queryKey: ["commissionWonProjects", asked],
    queryFn: () => commissionService.getWonProjects(asked),
    placeholderData: keepPreviousData,
  });

  if (error) return <QueryError title="Couldn't load the won projects" onRetry={refetch} />;
  if (!data) return <PageLoading />;
  const { rows, total, fullView } = data;

  return (
    <section aria-label="Won projects" className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <Tooltip content={fullView ? FULL_HELP : LIST_HELP}>
          <h2 tabIndex={0} className="w-fit rounded-sm text-sm font-semibold text-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring/50">
            Won projects
          </h2>
        </Tooltip>
        <Input
          aria-label="Find a project"
          placeholder="Find a project, client or SOR"
          icon={Search}
          value={typed}
          onChange={(e) => setTyped(e.target.value)}
          containerClassName="w-full sm:w-72"
          className="h-9"
        />
      </div>

      {rows.length === 0 ? (
        <EmptyState icon={Briefcase} title={asked.search ? "No won project matches" : "No project has a PO date yet"} />
      ) : (
        <>
          <Table stackOnPhone className={cn("transition-opacity", isPlaceholderData && "opacity-60")}>
            <TableHeader>
              <TableRow>
                <TableHead phone="title">Project</TableHead>
                <TableHead phone="hide">Stage</TableHead>
                <TableHead>PO date</TableHead>
                <TableHead>Client paid</TableHead>
                <TableHead>Release</TableHead>
                {fullView && (
                  <>
                    <TableHead phone="hide" className="text-right md:max-lg:hidden">Contract value</TableHead>
                    <TableHead phone="hide" className="text-right md:max-lg:hidden">Pool</TableHead>
                  </>
                )}
                <TableHead className="text-right" phone="badge">Your amount</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.map((row) => (
                <TableRow
                  key={row.id}
                  tabIndex={0}
                  onClick={() => openSorWindow(row.id)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" && e.target === e.currentTarget) {
                      e.preventDefault();
                      openSorWindow(row.id);
                    }
                  }}
                  className="cursor-pointer outline-none focus-visible:bg-muted"
                >
                  <TableCell className="whitespace-normal">
                    <p className="font-medium text-foreground max-md:truncate"><HighlightText text={row.projectTitle} search={asked.search} /></p>
                    <p className="text-xs font-normal text-muted-foreground max-md:truncate">
                      <span className="font-mono font-semibold text-foreground"><HighlightText text={row.sorNo} search={asked.search} /></span>
                      {" · "}
                      <HighlightText text={row.clientName} search={asked.search} />
                    </p>
                    {/* A phone card has room for three lines below: the Stage goes up here. */}
                    <p className="text-xs font-normal text-foreground md:hidden">{row.stage}</p>
                  </TableCell>
                  <TableCell className="whitespace-normal text-foreground">{row.stage}</TableCell>
                  <TableCell className="whitespace-nowrap text-muted-foreground tabular-nums">{formatContractDate(row.contractDate)}</TableCell>
                  <TableCell className="whitespace-nowrap text-muted-foreground tabular-nums">{dateOr(row.collectedOn)}</TableCell>
                  <TableCell className="whitespace-normal text-foreground" title={row.schedule?.release && !row.schedule.onRelease ? "The release it joins if nothing changes." : undefined}>
                    <div className="min-w-0">
                      <ReleaseName schedule={row.schedule} expected />
                      {lateReason(row.schedule) && <p className="text-xs font-normal text-muted-foreground">{lateReason(row.schedule)}</p>}
                    </div>
                  </TableCell>
                  {fullView && (
                    <>
                      <TableCell className="text-right text-foreground tabular-nums md:max-lg:hidden">{formatPHP(row.contractValue)}</TableCell>
                      <TableCell className="text-right text-foreground tabular-nums md:max-lg:hidden">{row.commissionPool == null ? "—" : formatPHP(row.commissionPool)}</TableCell>
                    </>
                  )}
                  <TableCell className="text-right"><OwnAmount mine={row.mine} unrated={row.unrated} /></TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
          <TablePager
            total={total}
            page={asked.page}
            pageSize={asked.pageSize}
            totalPages={Math.ceil(total / asked.pageSize) || 1}
            setPage={(page) => setAsked((now) => ({ ...now, page }))}
            setPageSize={(pageSize) => setAsked((now) => ({ ...now, pageSize, page: 1 }))}
            noun="projects"
          />
        </>
      )}
    </section>
  );
}
