import { useEffect, useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { FileText, Plus, Search } from "lucide-react";
import toast from "react-hot-toast";
import PageShell from "@/components/ui/PageShell";
import PageLoading from "@/components/ui/PageLoading";
import QueryError from "@/components/ui/QueryError";
import EmptyState from "@/components/ui/EmptyState";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import StatusBadge from "@/components/StatusBadge";
import { Input } from "@/components/ui/input";
import { SortHead, Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { TablePager } from "@/components/ui/TablePager";
import { usePaging } from "@/hooks/usePaging";
import { useRecordParam } from "@/hooks/useRecordParam";
import { useTableSort } from "@/hooks/useTableSort";
import { useAuth } from "@/context/AuthContext";
import { getPermissionContext } from "@/utils/permissions";
import { companyFormsService } from "@/services/companyFormsService";
import FormDialog from "./FormDialog";
import FormDownload from "./FormDownload";

const HEAD = "text-label font-bold uppercase tracking-wider";
const NEW = "new";
const SORT = {
  name: (f) => f.name,
  code: (f) => f.code,
  revision: (f) => f.revision,
  department: (f) => f.department,
};

const orNotSet = (value) => value || <span className="text-muted-foreground">Not set</span>;

function FormRow({ form, onOpen }) {
  const openable = onOpen
    ? {
        tabIndex: 0,
        onClick: () => onOpen(form.id),
        onKeyDown: (e) => {
          if (e.key === "Enter" && e.target === e.currentTarget) {
            e.preventDefault();
            onOpen(form.id);
          }
        },
        className: "cursor-pointer outline-none focus-visible:bg-muted",
      }
    : {};
  return (
    <TableRow {...openable}>
      <TableCell phone="title" className="text-sm font-semibold text-foreground">
        {form.name}
        {form.retired_at && <StatusBadge theme="mauve" label="Retired" className="ml-2" />}
      </TableCell>
      <TableCell label="Code" className="whitespace-nowrap font-mono text-xs">{orNotSet(form.code)}</TableCell>
      <TableCell label="Revision" className="whitespace-nowrap text-xs">{orNotSet(form.revision)}</TableCell>
      <TableCell label="Department" className="text-xs">{orNotSet(form.department)}</TableCell>
      {/* The card shows three label lines at most, so on a phone the file sits top right. */}
      <TableCell phone="badge" label="Blank form" className="whitespace-nowrap text-right text-xs">
        {form.file_path ? <FormDownload file={form} label={`Download ${form.name}`} /> : orNotSet(null)}
      </TableCell>
    </TableRow>
  );
}

/**
 * The Forms tab of the Files page (#1841): every company form, its code, revision and blank file. HR and Super
 * Admin can also show the retired ones, which open read-only.
 */
export default function FormsTab({ tabs }) {
  const { user } = useAuth();
  const { isHr, isSuperAdmin } = getPermissionContext(user);
  const canKeep = !!(isHr || isSuperAdmin);
  const { recordId, open, close } = useRecordParam("form");
  const [text, setText] = useState("");
  const [showRetired, setShowRetired] = useState(false);

  const { data: forms = [], isLoading, isError, refetch } = useQuery({
    queryKey: ["companyForms", user?.id, canKeep],
    // Keepers load the retired ones too, so a link to one opens with "Show retired" off.
    queryFn: () => companyFormsService.list({ retired: canKeep }),
  });

  const found = useMemo(() => {
    const listed = showRetired ? forms : forms.filter((f) => !f.retired_at);
    const needle = text.trim().toLowerCase();
    if (!needle) return listed;
    return listed.filter((f) => [f.name, f.code, f.department].some((v) => v?.toLowerCase().includes(needle)));
  }, [forms, text, showRetired]);
  const { sorted, sort, toggle } = useTableSort(found, SORT);
  const paging = usePaging(sorted);

  const opened = canKeep && recordId && recordId !== NEW ? forms.find((f) => f.id === recordId) : null;

  // A link to a form that is gone says so and clears the address.
  useEffect(() => {
    if (isLoading || isError || !canKeep || !recordId || recordId === NEW || opened) return;
    toast("This form could not be found.");
    close();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isLoading, isError, recordId, opened]);

  return (
    <>
      <PageShell
        title="Files"
        description="Blank copies of company forms, with their current code and revision."
        tabs={tabs}
        action={
          canKeep && (
            <Button variant="primary" onClick={() => open(NEW)}>
              <Plus size={14} /> Add form
            </Button>
          )
        }
        toolbar={
          <div className="flex w-full flex-wrap items-center gap-x-4 gap-y-2">
            <Input
              value={text}
              onChange={(e) => {
                setText(e.target.value);
                paging.setPage(1);
              }}
              icon={Search}
              placeholder="Search by name, code or department"
              aria-label="Search forms"
              containerClassName="w-full sm:w-72"
              className="h-9 rounded-lg text-[13px] text-ellipsis"
            />
            {canKeep && (
              <div className="flex items-center gap-2 text-sm font-medium">
                <span aria-hidden>Show retired</span>
                <Switch
                  checked={showRetired}
                  onCheckedChange={(on) => {
                    setShowRetired(on);
                    paging.setPage(1);
                  }}
                  aria-label="Show retired"
                />
              </div>
            )}
          </div>
        }
      >
        {isLoading && <PageLoading label="forms" />}
        {isError && <QueryError title="Forms could not be loaded." onRetry={refetch} />}
        {!isLoading && !isError && sorted.length === 0 && (
          <EmptyState
            icon={FileText}
            title={text.trim() ? "No forms match" : "No forms yet"}
            description={text.trim() ? "Try another name or code." : "Company forms show up here."}
            className="py-24"
          />
        )}
        {!isLoading && !isError && sorted.length > 0 && (
          <div className="overflow-hidden rounded-xl border border-border bg-card">
            <Table stackOnPhone tableId="company-forms">
              <TableHeader>
                <TableRow className="bg-muted/40 hover:bg-muted/40">
                  {Object.keys(SORT).map((key) => (
                    <SortHead key={key} id={key} sortKey={key} sort={sort} onSort={toggle} className={HEAD}>
                      {key === "name" ? "Form" : key[0].toUpperCase() + key.slice(1)}
                    </SortHead>
                  ))}
                  <TableHead id="file" className={`${HEAD} text-right`}>Blank form</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {paging.rows.map((form) => (
                  <FormRow key={form.id} form={form} onOpen={canKeep ? open : undefined} />
                ))}
              </TableBody>
            </Table>
            <TablePager {...paging} noun={sorted.length === 1 ? "form" : "forms"} />
          </div>
        )}
      </PageShell>

      {canKeep && recordId === NEW && <FormDialog onClose={close} />}
      {opened && <FormDialog key={opened.id} form={opened} onClose={close} />}
    </>
  );
}
