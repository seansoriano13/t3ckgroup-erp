import { useEffect, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { useNavigate, useSearchParams } from "react-router";
import { FolderOpen, Search } from "lucide-react";
import toast from "react-hot-toast";
import PageShell from "@/components/ui/PageShell";
import TabGroup from "@/components/ui/TabGroup";
import PageLoading from "@/components/ui/PageLoading";
import QueryError from "@/components/ui/QueryError";
import EmptyState from "@/components/ui/EmptyState";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { ExternalLink } from "@/components/ui/external-link";
import { SelectField } from "@/components/ui/SelectField";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { TablePager } from "@/components/ui/TablePager";
import { openRecordWindow } from "@/utils/recordLink";
import { formatBytes } from "@/utils/attachments";
import { formatDateWith } from "@/utils/formatDate";
import { FILE_MODULES, fileLibraryService, moduleLabel } from "@/services/fileLibraryService";
import { transmittalService } from "@/services/transmittalService";
import FormsTab from "./_components/FormsTab";

const HEAD = "text-label font-bold uppercase tracking-wider";
const ALL = "ALL";
const MODULE_OPTIONS = [{ value: ALL, label: "All modules" }, ...FILE_MODULES];

const formatWhen = (iso) =>
  formatDateWith(iso, { month: "short", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit" }, { time: true });

/** Opens the record a file sits on: a window for SORs, Purchase Requests and Group Tasks, a page for the rest. */
function openRecord(file, navigate) {
  const id = encodeURIComponent(file.recordId);
  if (file.module === "SOR") openRecordWindow({ id: file.recordId, type: "OPPORTUNITY" });
  else if (file.module === "PURCHASE_REQUEST") openRecordWindow({ id: file.recordId, type: "PURCHASE_REQUEST" });
  else if (file.module === "GROUP_TASK") openRecordWindow({ id: file.recordId, type: "GROUP_TASK" });
  else if (file.module === "IPAS") navigate(`/purchasing/ipas/${id}`);
  else if (file.module === "TRANSMITTAL") navigate(`/purchasing/transmittals/${id}`);
}

/** A file's name, opening the file in a new tab. A file in private storage asks for its link first. */
function FileName({ file }) {
  const [opening, setOpening] = useState(false);
  const className = "block max-w-full truncate text-left text-sm font-semibold text-foreground hover:underline";
  if (file.url) {
    return (
      <ExternalLink href={file.url} className={className} title={file.name}>
        {file.name}
      </ExternalLink>
    );
  }
  const openPrivate = async () => {
    setOpening(true);
    try {
      const link = await transmittalService.packingFileUrl(file.storagePath);
      window.open(link, "_blank", "noopener,noreferrer");
    } catch {
      toast.error("This file could not be opened.");
    } finally {
      setOpening(false);
    }
  };
  return (
    <Button type="button" variant="link" onClick={openPrivate} disabled={opening} className={`${className} h-auto justify-start p-0`} title={file.name}>
      {file.name}
    </Button>
  );
}

function FileRow({ file, onOpenRecord }) {
  return (
    <TableRow>
      <TableCell phone="title" className="max-w-[26rem]">
        <FileName file={file} />
        {file.bytes > 0 && <span className="block text-xs text-muted-foreground">{formatBytes(file.bytes)}</span>}
      </TableCell>
      <TableCell label="Module" className="whitespace-nowrap text-xs text-muted-foreground">{moduleLabel(file.module)}</TableCell>
      <TableCell label="Record" className="max-w-[16rem] text-xs">
        <Button
          type="button"
          variant="link"
          size="xs"
          className="h-auto max-w-full justify-start truncate p-0 text-xs"
          onClick={() => onOpenRecord(file)}
        >
          {file.recordLabel || "Open record"}
        </Button>
      </TableCell>
      <TableCell label="Put there by" phone="hide" className="hidden max-w-[10rem] truncate whitespace-nowrap text-xs md:table-cell">
        {file.uploadedBy?.name || "—"}
      </TableCell>
      <TableCell label="When" className="whitespace-nowrap text-xs text-muted-foreground">{formatWhen(file.uploadedAt)}</TableCell>
    </TableRow>
  );
}

const TABS = [
  { value: "files", label: "Files" },
  { value: "forms", label: "Forms", beta: true },
];

/**
 * Files (spec #1399, #1402): the files people attached, and on a second tab the company forms (#1841). The open tab
 * is in the address (`?tab=forms`).
 */
export default function FilesPage() {
  const [params, setParams] = useSearchParams();
  const tab = params.get("tab") === "forms" ? "forms" : "files";
  const tabs = (
    <TabGroup
      variant="underline"
      size="md"
      activeTab={tab}
      // The other params belong to the tab being left.
      onChange={(next) => setParams(next === "files" ? {} : { tab: next }, { replace: true })}
      tabs={TABS}
    />
  );
  return tab === "forms" ? <FormsTab tabs={tabs} /> : <AttachedFiles tabs={tabs} />;
}

/**
 * The files people attached in modules, newest first, opened from one place. Nothing is
 * copied here; the database lists only files from records the person can open.
 */
function AttachedFiles({ tabs }) {
  const navigate = useNavigate();
  const [text, setText] = useState("");
  const [query, setQuery] = useState("");
  const [module, setModule] = useState(ALL);
  const [pageSize, setPageSize] = useState(25);
  const [page, setPage] = useState(1);

  // Search as they type, after a short pause.
  useEffect(() => {
    const timer = setTimeout(() => {
      setQuery(text.trim());
      setPage(1);
    }, 300);
    return () => clearTimeout(timer);
  }, [text]);

  const { data, isLoading, isError, refetch } = useQuery({
    queryKey: ["fileLibrary", query, module, page, pageSize],
    queryFn: () =>
      fileLibraryService.list({
        query,
        module: module === ALL ? null : module,
        limit: pageSize,
        offset: (page - 1) * pageSize,
      }),
    placeholderData: (previous) => previous,
  });

  const files = data?.files ?? [];
  const total = data?.total ?? 0;
  const totalPages = Math.max(1, Math.ceil(total / pageSize));
  const filtered = query !== "" || module !== ALL;

  return (
    <PageShell
      title="Files"
      description="Files people attached across the app. You only see files from records you can open."
      tabs={tabs}
      toolbar={
        <div className="flex w-full min-w-0 items-center gap-2 sm:w-auto">
          <Input
            value={text}
            onChange={(e) => setText(e.target.value)}
            icon={Search}
            placeholder="Search by file name"
            aria-label="Search files by name"
            containerClassName="min-w-0 flex-1 sm:w-64 sm:flex-none"
            // 36px with rounded-lg, like the search box in every other page's toolbar.
            className="h-9 rounded-lg text-[13px] text-ellipsis"
          />
          <SelectField
            value={module}
            onChange={(next) => {
              setModule(next);
              setPage(1);
            }}
            options={MODULE_OPTIONS}
            aria-label="Module"
            size="sm"
            // 36px (the small select's own height), the same as the search box beside it.
            className="shrink-0"
          />
        </div>
      }
    >
      {isLoading && <PageLoading label="files" />}
      {isError && <QueryError title="Files could not be loaded." onRetry={refetch} />}
      {!isLoading && !isError && files.length === 0 && (
        <EmptyState
          icon={FolderOpen}
          title={filtered ? "No files match" : "No files yet"}
          description={filtered ? "Try another name or module." : "Files attached in a record show up here."}
          className="py-24"
        />
      )}
      {!isLoading && !isError && files.length > 0 && (
        <div className="overflow-hidden rounded-xl border border-border bg-card">
          <Table stackOnPhone tableId="files">
            <TableHeader>
              <TableRow className="bg-muted/40 hover:bg-muted/40">
                <TableHead id="name" className={HEAD}>File</TableHead>
                <TableHead id="module" className={HEAD}>Module</TableHead>
                <TableHead id="record" className={HEAD}>Record</TableHead>
                <TableHead id="by" className={`${HEAD} hidden md:table-cell`}>Put there by</TableHead>
                <TableHead id="when" className={HEAD}>When</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {files.map((file) => (
                <FileRow key={`${file.module}:${file.recordId}:${file.url ?? file.storagePath}`} file={file} onOpenRecord={(f) => openRecord(f, navigate)} />
              ))}
            </TableBody>
          </Table>
          <TablePager
            total={total}
            page={Math.min(page, totalPages)}
            pageSize={pageSize}
            totalPages={totalPages}
            setPage={setPage}
            setPageSize={(n) => {
              setPageSize(n);
              setPage(1);
            }}
            noun={total === 1 ? "file" : "files"}
          />
        </div>
      )}
    </PageShell>
  );
}
