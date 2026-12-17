import { useEffect, useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Megaphone, Plus, Timer } from "lucide-react";
import toast from "react-hot-toast";
import { useSearchParams } from "react-router";
import PageShell from "@/components/ui/PageShell";
import PageLoading from "@/components/ui/PageLoading";
import QueryError from "@/components/ui/QueryError";
import EmptyState from "@/components/ui/EmptyState";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { FieldBox } from "@/components/ui/FieldBox";
import { SortHead, Table, TableBody, TableCell, TableHeader, TableRow } from "@/components/ui/table";
import { TablePager } from "@/components/ui/TablePager";
import { usePaging } from "@/hooks/usePaging";
import { useRecordParam } from "@/hooks/useRecordParam";
import { useTableSort } from "@/hooks/useTableSort";
import { useAuth } from "@/context/AuthContext";
import { getPermissionContext } from "@/utils/permissions";
import { audienceLabel, memoService } from "@/services/memoService";
import MemoModal, { MemoMark } from "./_components/MemoModal";
import { formatWhen } from "./_components/memoFormat";
import NewMemoDialog from "./_components/NewMemoDialog";
import DefaultHoursDialog from "./_components/DefaultHoursDialog";

const MEMO_SORT = {
  number: (m) => m.number,
  subject: (m) => m.version?.subject,
  "posted-by": (m) => m.poster?.name,
  posted: (m) => new Date(m.posted_at).getTime(),
  status: (m) => (m.toSign ? 0 : 1),
};
const HEAD = "text-label font-bold uppercase tracking-wider";

function MemoRow({ memo, onOpen }) {
  return (
    <TableRow
      tabIndex={0}
      onClick={() => onOpen(memo.id)}
      onKeyDown={(e) => {
        if (e.key === "Enter" && e.target === e.currentTarget) {
          e.preventDefault();
          onOpen(memo.id);
        }
      }}
      className="cursor-pointer outline-none focus-visible:bg-muted"
    >
      <TableCell label="Number" className="whitespace-nowrap font-mono text-xs text-muted-foreground">{memo.number}</TableCell>
      {/* The subject takes the room the other columns leave and shortens with "…" (max-w-0 + w-full),
          so on tablets the table fits instead of pushing Posted by, Posted and Status off to the side. */}
      <TableCell phone="title" className="md:w-full md:max-w-0">
        <span className="block truncate text-sm font-semibold text-foreground">{memo.version?.subject}</span>
        <span className="block truncate text-xs text-muted-foreground">For {audienceLabel(memo)}</span>
      </TableCell>
      <TableCell label="Posted by" phone="hide" className="hidden max-w-[10rem] truncate whitespace-nowrap text-xs md:table-cell">{memo.poster?.name || "—"}</TableCell>
      <TableCell label="Posted" className="whitespace-nowrap text-xs text-muted-foreground">{formatWhen(memo.posted_at)}</TableCell>
      <TableCell phone="badge" className="text-right"><MemoMark memo={memo} /></TableCell>
    </TableRow>
  );
}

/**
 * Memos (#1581, spec #1580): every Memo the person may read, newest first, marked "To sign". The database decides
 * what is readable. HR and Super Admin also post a Memo and set the default pinned hours.
 */
export default function MemosPage() {
  const { user } = useAuth();
  const { isHr, isSuperAdmin } = getPermissionContext(user);
  const canPost = !!(isHr || isSuperAdmin);
  const { recordId, open, step, close } = useRecordParam();
  const [searchParams] = useSearchParams();
  // The slim reminder opens the list already filtered to what still needs a signature (#1585).
  const [onlyToSign, setOnlyToSign] = useState(searchParams.get("filter") === "to-sign");
  const [posting, setPosting] = useState(false);
  const [settingHours, setSettingHours] = useState(false);

  const { data: memos = [], isLoading, isError, refetch } = useQuery({
    queryKey: ["memos", user?.id],
    queryFn: () => memoService.list(user?.id),
    enabled: !!user?.id,
  });

  const unsorted = useMemo(() => (onlyToSign ? memos.filter((m) => m.toSign) : memos), [memos, onlyToSign]);
  const { sorted: shown, sort, toggle } = useTableSort(unsorted, MEMO_SORT);
  const paging = usePaging(shown);
  const index = shown.findIndex((m) => String(m.id) === recordId);
  const openMemo = index >= 0 ? shown[index] : memos.find((m) => String(m.id) === recordId) || null;

  // A link to a Memo this person cannot read (or that is gone) says so and clears the address.
  useEffect(() => {
    if (isLoading || isError || !recordId || openMemo) return;
    toast("This Memo could not be found.");
    close();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isLoading, isError, recordId, openMemo]);

  return (
    <>
      <PageShell
        title="Memos"
        description="Memos from HR that are meant for you."
        action={
          canPost && (
            <div className="flex items-center gap-2">
              <Button variant="outline" onClick={() => setSettingHours(true)}>
                <Timer size={14} /> Default pinned hours
              </Button>
              <Button variant="primary" onClick={() => setPosting(true)}>
                <Plus size={14} /> New Memo
              </Button>
            </div>
          )
        }
        toolbar={
          <FieldBox inline label="To sign" className="gap-2 text-xs font-medium normal-case tracking-normal text-muted-foreground">
            <Switch checked={onlyToSign} onCheckedChange={setOnlyToSign} />
            <span>To sign</span>
          </FieldBox>
        }
      >
        {isLoading && <PageLoading label="memos" />}
        {isError && <QueryError title="Memos could not be loaded." onRetry={refetch} />}
        {!isLoading && !isError && shown.length === 0 && (
          <EmptyState
            icon={Megaphone}
            title={onlyToSign ? "Nothing to sign" : "No Memos yet"}
            description={onlyToSign ? "You have signed every Memo meant for you." : "Memos meant for you show up here."}
            className="py-24"
          />
        )}
        {!isLoading && !isError && shown.length > 0 && (
          <div className="overflow-hidden rounded-xl border border-border bg-card">
            <Table stackOnPhone tableId="memos">
              <TableHeader>
                <TableRow className="bg-muted/40 hover:bg-muted/40">
                  {["Number", "Subject", "Posted by", "Posted", "Status"].map((heading) => {
                    const key = heading.toLowerCase().replace(/[^a-z0-9]+/g, "-");
                    return (
                      <SortHead
                        key={heading}
                        id={key}
                        sortKey={key === "subject" ? "subject" : key}
                        sort={sort}
                        onSort={toggle}
                        className={`${HEAD} ${heading === "Status" ? "text-right" : ""} ${heading === "Posted by" ? "hidden md:table-cell" : ""}`}
                      >
                        {heading}
                      </SortHead>
                    );
                  })}
                </TableRow>
              </TableHeader>
              <TableBody>
                {paging.rows.map((memo) => (
                  <MemoRow key={memo.id} memo={memo} onOpen={open} />
                ))}
              </TableBody>
            </Table>
            <TablePager {...paging} noun={shown.length === 1 ? "Memo" : "Memos"} />
          </div>
        )}
      </PageShell>

      <MemoModal
        memo={openMemo}
        index={Math.max(index, 0)}
        total={index >= 0 ? shown.length : 1}
        onStep={(delta) => {
          const next = shown[index + delta];
          if (next) step(next.id);
        }}
        onClose={close}
        canEdit={canPost}
      />
      {canPost && <NewMemoDialog open={posting} onOpenChange={setPosting} onPosted={(id) => open(id)} />}
      {canPost && <DefaultHoursDialog open={settingHours} onOpenChange={setSettingHours} employeeId={user?.id} />}
    </>
  );
}
