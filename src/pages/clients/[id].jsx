import { useState } from "react";
import { Navigate, useNavigate, useParams, useSearchParams } from "react-router";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { Briefcase, Plus } from "lucide-react";

import ProtectedRoute from "../../components/ProtectedRoute";
import ClientMerge from "../../components/client/ClientMerge";
import ClientSorList from "../../components/client/ClientSorList";
import { Button } from "../../components/ui/button";
import EmptyState from "../../components/ui/EmptyState";
import PageLoading from "../../components/ui/PageLoading";
import PageShell from "../../components/ui/PageShell";
import QueryError from "../../components/ui/QueryError";
import RecordNotFound from "../../components/ui/RecordNotFound";
import ReportFigure from "../../components/ui/ReportFigure";
import SectionHeader from "../../components/ui/SectionHeader";
import TabGroup from "../../components/ui/TabGroup";
import { TablePager } from "../../components/ui/TablePager";
import { formatPHP } from "../../constants/sor";
import { useAuth } from "../../context/AuthContext";
import { clientService } from "../../services/clientService";
import { clientHref } from "../../utils/clientPage";
import { formatManilaDate, manilaToday } from "@/lib/manilaDate";
import { canRegisterSor, getPermissionContext } from "../../utils/permissions";
import { isRecordId } from "../../utils/recordLink";

const SOR_TABS = [
  ["open", "Open"],
  ["won", "Won"],
  ["lost", "Lost"],
  ["delivered", "Delivered"],
];
const OWED = [
  ["deliveries", "Deliveries not finished"],
  ["collections", "Collections not in"],
  ["retention", "Retention money not in"],
];
const LISTS = [...SOR_TABS, ...OWED].map(([value]) => value);

const EMPTY = {
  open: "No open SORs",
  won: "No won SORs",
  lost: "No lost SORs",
  delivered: "Nothing delivered yet",
  deliveries: "No delivery is waiting",
  collections: "No collection is waiting",
  retention: "No retention money is waiting",
};

// The total of a list, over the SORs whose amount the reader sees.
function totalLine({ amount, hidden }) {
  if (amount == null) return null;
  const rest = hidden ? `, not counting ${hidden} with no amount you can see` : "";
  return `${formatPHP(amount)} in all${rest}`;
}

function ClientPage() {
  const { id } = useParams();
  const navigate = useNavigate();
  const { user } = useAuth();
  const [searchParams, setSearchParams] = useSearchParams();
  const asked = searchParams.get("list");
  const list = LISTS.includes(asked) ? asked : "open";
  const [paging, setPaging] = useState({ key: "", page: 1, pageSize: 10 });
  const key = `${id}:${list}`;
  const page = paging.key === key ? paging.page : 1;

  const { data, isPending, isError, error, refetch } = useQuery({
    queryKey: ["clientPage", id, list, page, paging.pageSize],
    queryFn: () => clientService.getPage(id, { list, page, pageSize: paging.pageSize }),
    enabled: isRecordId(id),
    placeholderData: (previous, query) => (query?.queryKey[1] === id ? keepPreviousData(previous) : undefined),
  });

  if (!isRecordId(id) || data === null) {
    return (
      <PageShell title="Client">
        <RecordNotFound recordType="client" backLabel="Go to SORs" onBack={() => navigate("/sors")} />
      </PageShell>
    );
  }
  if (isError) {
    console.error(error);
    return (
      <PageShell title="Client">
        <QueryError title="Could not load this client" onRetry={refetch} />
      </PageShell>
    );
  }
  if (isPending) {
    return (
      <PageShell title="Client">
        <PageLoading label="client" />
      </PageShell>
    );
  }
  if (data.movedTo) return <Navigate replace to={clientHref(data.movedTo)} />;

  const { company, totals, rows, contacts, lastActivity } = data;
  const showList = (value) =>
    setSearchParams(
      (prev) => {
        const next = new URLSearchParams(prev);
        next.set("list", value);
        return next;
      },
      { replace: true },
    );
  const owes = OWED.some(([value]) => value === list);
  const total = totals[list];
  // "Not recorded" rows are listed without being counted as owed.
  const listed = total.count + (total.notRecorded || 0);
  const canRegister = canRegisterSor(getPermissionContext(user));

  return (
    <PageShell
      title={company.name}
      description={`${data.sorCount} ${data.sorCount === 1 ? "SOR" : "SORs"} you can open`}
      action={
        canRegister && (
          <Button
            onClick={() =>
              navigate("/sors", { state: { newSor: { client_name: company.name, odoo_partner_id: company.odooPartnerId } } })
            }
          >
            <Plus size={16} /> New SOR
          </Button>
        )
      }
    >
      <div className="space-y-6">
        <div className="grid gap-6 md:grid-cols-2">
          <section className="min-w-0 space-y-2">
            <SectionHeader title="Contacts" />
            {contacts.length === 0 ? (
              <p className="text-sm text-muted-foreground">No contact person written on these SORs.</p>
            ) : (
              <ul className="space-y-1">
                {contacts.map((contact) => (
                  <li key={contact.name} className="text-sm font-semibold break-words text-foreground">
                    {contact.name}
                    <span className="ml-2 text-xs font-normal text-muted-foreground">
                      {contact.sorCount} {contact.sorCount === 1 ? "SOR" : "SORs"}
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </section>
          <section className="min-w-0 space-y-2">
            <SectionHeader title="Last activity" />
            {lastActivity ? (
              <div className="text-sm">
                <p className="line-clamp-3 break-words text-foreground">{lastActivity.text}</p>
                <p className="mt-1 text-xs text-muted-foreground">
                  {[formatManilaDate(lastActivity.at), lastActivity.by, lastActivity.sorCode]
                    .filter(Boolean)
                    .join(" · ")}
                </p>
              </div>
            ) : (
              <p className="text-sm text-muted-foreground">Nothing on the timelines yet.</p>
            )}
          </section>
        </div>

        <section className="space-y-3">
          <SectionHeader title="Still owed" />
          <ReportFigure
            listClassName="grid-cols-1 sm:grid-cols-3 lg:grid-cols-3"
            stats={OWED.map(([value, label]) => ({
              label,
              value: totals[value].count,
              sub:
                [
                  totals[value].amount != null && formatPHP(totals[value].amount),
                  totals[value].notRecorded > 0 && `${totals[value].notRecorded} not recorded`,
                ]
                  .filter(Boolean)
                  .join(" · ") || undefined,
              onClick: () => showList(value),
            }))}
          />
        </section>

        <section className="space-y-3">
          {/* The lists of what is still owed are picked above; the open one joins the tabs. */}
          <TabGroup
            label="SORs"
            variant="underline"
            selectOnPhone
            tabs={[...SOR_TABS, ...OWED.filter(([value]) => value === list)].map(([value, label]) => ({ value, label: `${label} (${totals[value].count})` }))}
            activeTab={list}
            onChange={showList}
          />
          {totalLine(total) && (
            <p className="text-xs text-muted-foreground">
              {owes ? "Still to come: " : ""}
              {totalLine(total)}
            </p>
          )}
          {rows.length === 0 ? (
            <EmptyState icon={Briefcase} title={EMPTY[list]} />
          ) : (
            <div className="overflow-hidden rounded-xl border border-border bg-card">
              <ClientSorList rows={rows} list={list} today={manilaToday()} />
              <TablePager
                total={listed}
                page={page}
                pageSize={paging.pageSize}
                totalPages={Math.max(1, Math.ceil(listed / paging.pageSize))}
                setPage={(next) => setPaging({ key, page: next, pageSize: paging.pageSize })}
                setPageSize={(pageSize) => setPaging({ key, page: 1, pageSize })}
                noun="SORs"
              />
            </div>
          )}
        </section>

        {data.duplicates && <ClientMerge company={company} duplicates={data.duplicates} />}

        {data.history?.length > 0 && (
          <section className="space-y-2">
            <SectionHeader title="History" />
            <ul className="space-y-1">
              {data.history.map((line, index) => (
                <li key={`${line.at}:${index}`} className="text-xs break-words text-muted-foreground">
                  <span className="text-foreground">{line.content}</span>{" "}
                  {[formatManilaDate(line.at), line.by].filter(Boolean).join(" · ")}
                </li>
              ))}
            </ul>
          </section>
        )}
      </div>
    </PageShell>
  );
}

export default function ClientRoute() {
  return (
    <ProtectedRoute>
      <ClientPage />
    </ProtectedRoute>
  );
}
