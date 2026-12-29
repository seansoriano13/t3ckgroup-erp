import { sorsHref } from "@/utils/listLinks";
import { useMemo, useState } from "react";
import { useNavigate } from "react-router";
import { useQuery } from "@tanstack/react-query";
import { useRecordParam } from "@/hooks/useRecordParam";
import { ResponsiveContainer, BarChart, Bar, XAxis, Tooltip } from "recharts";
import { AlertCircle, Download, Search, TrendingUp } from "lucide-react";
import { Button } from "../../ui/button";
import { Input } from "../../ui/input";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import Avatar from "../../Avatar";
import HighlightText from "../../HighlightText";
import { formatPHP } from "../../../constants/sor";
import { FULL_VIEW_WHO, HEAD_WHO, MASK, OWN_AMOUNTS_ONLY, TONE, compactPHP, downloadLedgerCsv, headNote, monthlyPool, ownAmount, paidIfRegular, projectTypeInfo, seenDepartments } from "./commissionView";
import { DealStageBadge, Pager } from "./parts";
import SplitBoard from "./SplitBoard";
import { poolSplit } from "./poolSplit";
import { poolZoom } from "./zoom/splitZoom";
import { commissionComputationService } from "../../../services/commissionComputationService";
import ReportFigure from "../../ui/ReportFigure";
import TabGroup from "../../ui/TabGroup";
import EmptyState from "../../ui/EmptyState";
import PageLoading from "../../ui/PageLoading";
import DealCommissionModal from "./DealCommissionModal";
import PersonPicker from "./PersonPicker";

const PAGE_SIZE = 10;

function ChartTooltip({ active, payload, canSee }) {
  if (!active || !payload?.length) return null;
  const month = payload[0].payload;
  return (
    <div className="rounded-lg border border-border bg-popover px-3 py-2 text-xs shadow-md">
      <p className="font-semibold text-foreground">{month.label}</p>
      <p className="mt-0.5 tabular-nums text-muted-foreground">
        {canSee ? formatPHP(month.pool) : MASK} · {month.count} SOR{month.count === 1 ? "" : "s"}
      </p>
    </div>
  );
}

/**
 * The pool at a glance — the figure, its trend, the left-to-right figure of where it goes by
 * Commission Department and Position — then every SOR and every salesperson behind it. A SOR row opens
 * its receipt. The open deal is `?record=<sor id>` (the SOR modal's
 * "view in Commission Dashboard" link).
 */
export default function PoolTab({ access, departments }) {
  const navigate = useNavigate();
  const { dashboard, rates, user, canViewAllFinancials } = access;
  const [list, setList] = useState("deals");
  const [search, setSearch] = useState("");
  const [page, setPage] = useState(0);
  // The open deal is `?record=<sor id>`, so a refresh reopens it.
  const { recordId: openDealId, open: openDealRecord, close: closeDealRecord } = useRecordParam();
  const setOpenDealId = (id) => (id == null ? closeDealRecord() : openDealRecord(id));

  const ledger = useMemo(() => dashboard.dealLedger || [], [dashboard]);
  const months = useMemo(() => monthlyPool(ledger), [ledger]);
  const needle = search.trim().toLowerCase();
  const deals = ledger.filter(
    (d) => !needle || [d.sorCode, d.opportunityNo, d.clientName, d.projectTitle, d.participants?.dealOwner?.name].filter(Boolean).some((v) => String(v).toLowerCase().includes(needle)),
  );
  const people = (dashboard.salesEmployees || []).filter((e) => !needle || e.name?.toLowerCase().includes(needle));
  const rows = list === "deals" ? deals : people;
  const lastPage = Math.max(0, Math.ceil(rows.length / PAGE_SIZE) - 1);
  const safePage = Math.min(page, lastPage);
  const pageRows = rows.slice(safePage * PAGE_SIZE, (safePage + 1) * PAGE_SIZE);
  const openDeal = ledger.find((d) => d.id === openDealId);

  // Without the full view: the total of the viewer's own Commission Department(s), and who they head.
  const ownDepartments = canViewAllFinancials ? [] : seenDepartments(departments);
  const heads = headNote(ownDepartments);

  const unrated = dashboard.unratedDeals || [];
  const { data: setUp, error: setUpError } = useQuery({ queryKey: ["commissionComputationDepartments"], queryFn: () => commissionComputationService.getDepartments() });
  const split = useMemo(
    () => poolSplit({ totals: departments, total: dashboard.totalCommissionPool, ledger, setUp: setUp ?? [], fullView: canViewAllFinancials }),
    [departments, dashboard, ledger, setUp, canViewAllFinancials],
  );
  const zoom = useMemo(() => poolZoom(split, { ledger, rates }), [split, ledger, rates]);

  return (
    <div className="space-y-8">
      {unrated.length > 0 && (
        <p role="status" className="rounded-md border border-border bg-muted px-3 py-2 text-sm text-muted-foreground">
          {unrated.length} SOR{unrated.length === 1 ? " is" : "s are"} left out of these figures: no Commission Rate was set yet on{" "}
          {unrated.length === 1 ? "its" : "their"} Contract Date. Add an earlier rate on the Formula tab to count{" "}
          {unrated.length === 1 ? "it" : "them"}.
        </p>
      )}
      {!canViewAllFinancials && (
        <p className="text-sm text-muted-foreground">
          <span title={FULL_VIEW_WHO}>{OWN_AMOUNTS_ONLY}</span>
          {heads && <> <span title={HEAD_WHO}>{heads}</span></>}
        </p>
      )}
      <ReportFigure
        label="Commission Pool"
        figure={canViewAllFinancials ? formatPHP(dashboard.totalCommissionPool) : MASK}
        note={`An estimate · ${rates.pool}% of ${canViewAllFinancials ? compactPHP(dashboard.totalCommissionableRevenue) : "Commissionable Revenue"}`}
        stats={[
          ...(ownDepartments.length > 0
            ? ownDepartments.map((d) => ({ label: `${d.name} total`, value: formatPHP(d.amount) }))
            : [{ label: "Sales fund", value: canViewAllFinancials ? formatPHP(dashboard.salesDeptTotal) : MASK }]),
          {
            label: "With a Contract Date",
            value: (
              <>
                {dashboard.wonDealsCount ?? 0} <span className="text-sm font-normal text-muted-foreground">of {dashboard.totalDealsCount ?? 0}</span>
              </>
            ),
          },
        ]}
        chart={
          // #1420 UB4: no bars can be drawn when amounts are hidden, so no empty chart band.
          canViewAllFinancials && (months.length === 0 ? (
            // No bars: a short note, not a tall empty chart band that pushes the page down.
            <EmptyState icon={TrendingUp} title="No SORs in this period" className="min-w-0 py-2 lg:h-full lg:py-6" />
          ) : (
          <div className="h-[120px] min-w-0 md:h-[200px] laptop:h-[160px]">
              <ResponsiveContainer width="100%" height="100%" initialDimension={{ width: 600, height: 200 }}>
                {/* #1047 S12: bars, so two months do not read as a falling line. */}
                <BarChart data={months} margin={{ top: 8, right: 4, left: 4, bottom: 0 }}>
                  <XAxis dataKey="label" tickLine={false} axisLine={false} interval="preserveStartEnd" tick={{ fontSize: 11, fill: "var(--mauve-10)" }} />
                  <Tooltip content={<ChartTooltip canSee={canViewAllFinancials} />} cursor={{ fill: "var(--mauve-4)", opacity: 0.5 }} />
                  <Bar dataKey="pool" fill="var(--blue-9)" radius={[4, 4, 0, 0]} maxBarSize={48} />
                </BarChart>
              </ResponsiveContainer>
          </div>
          ))
        }
      />

      <section>
        <h3 className="mb-3 text-sm font-semibold text-foreground">Where the pool goes</h3>
        {departments.length === 0 ? (
          <p className="text-sm text-muted-foreground">No Commission Departments share the pool yet. Add them on the Formula tab.</p>
        ) : setUpError ? (
          <EmptyState icon={AlertCircle} title="Couldn't load the Positions" description={setUpError.message} />
        ) : !setUp ? (
          <PageLoading />
        ) : (
          <SplitBoard split={split} model={zoom} />
        )}
      </section>

      <section>
        <div className="mb-3 flex flex-wrap items-center justify-between gap-3 laptop:flex-nowrap">
          <TabGroup
            variant="pill"
            tabs={[
              { value: "deals", label: `SORs ${deals.length}` },
              { value: "people", label: `People ${people.length}` },
            ]}
            activeTab={list}
            onChange={(v) => {
              setList(v);
              setPage(0);
            }}
          />
          <div className="flex w-full items-center gap-2 sm:w-auto">
            {canViewAllFinancials && <PersonPicker />}
            <div className="relative flex-1 sm:w-80">
              <Search size={14} className="absolute left-2.5 top-1/2 -translate-y-1/2 text-muted-foreground" aria-hidden />
              <Input
                type="text"
                value={search}
                onChange={(e) => {
                  setSearch(e.target.value);
                  setPage(0);
                }}
                placeholder={list === "deals" ? "Search SORs, companies, owners…" : "Search people…"}
                aria-label="Search"
                className="h-8 rounded-lg border border-border bg-card pl-8 pr-3 text-sm text-ellipsis outline-none"
              />
            </div>
            {/* On a phone Export CSV shrinks to its icon, so the search has room for its whole hint.
                It is 32px tall like the search box beside it. */}
            {canViewAllFinancials && (
              <Button type="button" variant="outline" size="sm" className="h-8" onClick={() => downloadLedgerCsv(deals)} title="Export CSV">
                <Download aria-hidden="true" />
                <span className="max-sm:sr-only">Export CSV</span>
              </Button>
            )}
          </div>
        </div>

        {list === "deals" ? (
          <Table stackOnPhone>
            <TableHeader>
              <TableRow>
                <TableHead phone="title">SOR</TableHead>
                <TableHead phone="badge">Stage</TableHead>
                <TableHead className="md:max-lg:hidden">Deal Owner</TableHead>
                {canViewAllFinancials ? (
                  <>
                    <TableHead className="text-right">Contract Value</TableHead>
                    <TableHead className="text-right">Pool</TableHead>
                  </>
                ) : (
                  <>
                    <TableHead className="text-right">Your department</TableHead>
                    <TableHead className="text-right" title={paidIfRegular()}>Your commission</TableHead>
                  </>
                )}
                <TableHead className="text-right md:max-lg:hidden" phone="hide">Contract Date</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {pageRows.length === 0 ? (
                <TableRow>
                  <TableCell colSpan={6} className="py-10 text-center text-muted-foreground">No SORs match.</TableCell>
                </TableRow>
              ) : (
                pageRows.map((d) => (
                  <TableRow key={d.id} onClick={() => setOpenDealId(d.id)} className="cursor-pointer">
                    <TableCell>
                      <p className="font-medium text-foreground max-md:truncate"><HighlightText text={d.clientName} search={search} /></p>
                      <p className="text-xs text-muted-foreground max-md:truncate">
                        <span className="font-mono font-semibold text-foreground"><HighlightText text={d.sorCode || d.opportunityNo} search={search} /></span>
                        {d.projectTitle ? <> · <span><HighlightText text={d.projectTitle} search={search} /></span></> : null} · {projectTypeInfo(d.projectType)?.label ?? d.projectType}
                      </p>
                    </TableCell>
                    <TableCell><DealStageBadge deal={d} /></TableCell>
                    <TableCell className="text-muted-foreground md:max-lg:hidden">{d.participants?.dealOwner?.name ?? "—"}</TableCell>
                    {canViewAllFinancials ? (
                      <>
                        <TableCell className="text-right tabular-nums text-foreground">{formatPHP(d.contractValue)}</TableCell>
                        <TableCell className="text-right font-medium tabular-nums text-foreground">{formatPHP(d.commissionPool)}</TableCell>
                      </>
                    ) : (
                      <>
                        <TableCell className="text-right tabular-nums text-foreground" title={seenDepartments(d.departmentShares).map((s) => s.name).join(", ") || undefined}>
                          {formatPHP(seenDepartments(d.departmentShares).reduce((sum, s) => sum + s.amount, 0))}
                        </TableCell>
                        <TableCell className="text-right font-medium tabular-nums text-foreground">{formatPHP(ownAmount([...d.salesRoleShares, ...(d.positionShares ?? [])], user?.id))}</TableCell>
                      </>
                    )}
                    <TableCell className="text-right tabular-nums text-muted-foreground md:max-lg:hidden">{d.contractDate ?? "—"}</TableCell>
                  </TableRow>
                ))
              )}
            </TableBody>
          </Table>
        ) : (
          <Table stackOnPhone>
            <TableHeader>
              <TableRow>
                <TableHead phone="title">Person</TableHead>
                <TableHead className="text-right">Won</TableHead>
                {canViewAllFinancials && <TableHead>Share of the Sales fund</TableHead>}
                <TableHead className="text-right" phone="badge" title={paidIfRegular(!canViewAllFinancials)}>Commission</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {pageRows.length === 0 ? (
                <TableRow>
                  <TableCell colSpan={canViewAllFinancials ? 4 : 3} className="py-10 text-center text-muted-foreground">No one is credited in this period.</TableCell>
                </TableRow>
              ) : (
                pageRows.map((e) => {
                  const isMe = e.employeeId === user?.id;
                  // The Sales fund is shared by Sales roles only, not by what someone holds through a Position.
                  const share = dashboard.salesDeptTotal ? ((e.salesCommissionShare ?? e.totalCommissionShare) / dashboard.salesDeptTotal) * 100 : 0;
                  return (
                    <TableRow key={e.employeeId} onClick={() => navigate(canViewAllFinancials ? `/sors/commission/${e.employeeId}` : sorsHref({ employee: e.employeeId }))} className="cursor-pointer">
                      <TableCell>
                        <span className="flex items-center gap-2.5">
                          <Avatar employeeId={e.employeeId} name={e.name} src={e.avatarPath} size="sm" />
                          <span className="font-medium text-foreground">{e.name}</span>
                          {isMe && <span className="rounded bg-muted px-1.5 text-[10px] font-semibold text-muted-foreground">You</span>}
                        </span>
                      </TableCell>
                      <TableCell className="text-right tabular-nums text-muted-foreground">{e.wonDealsCount}</TableCell>
                      {canViewAllFinancials && (
                        <TableCell>
                          <span className="flex items-center gap-3">
                            <span className="h-1.5 w-32 overflow-hidden rounded-full bg-muted">
                              <span className="block h-full rounded-full" style={{ width: `${share}%`, background: TONE.sales.solid }} />
                            </span>
                            <span className="text-xs tabular-nums text-muted-foreground">{share.toFixed(1)}%</span>
                          </span>
                        </TableCell>
                      )}
                      <TableCell className="text-right font-medium tabular-nums text-foreground">
                        {formatPHP(e.totalCommissionShare)}
                      </TableCell>
                    </TableRow>
                  );
                })
              )}
            </TableBody>
          </Table>
        )}
        <Pager page={safePage} pageSize={PAGE_SIZE} total={rows.length} onPage={setPage} />
      </section>

      <DealCommissionModal deal={openDeal} onClose={() => setOpenDealId(null)} access={access} />
    </div>
  );
}
