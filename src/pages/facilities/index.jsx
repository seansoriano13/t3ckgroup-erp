import { useEffect, useState } from "react";
import { useSearchParams } from "react-router";
import { SprayCan } from "lucide-react";
import toast from "react-hot-toast";
import PageShell from "@/components/ui/PageShell";
import PageLoading from "@/components/ui/PageLoading";
import QueryError from "@/components/ui/QueryError";
import EmptyState from "@/components/ui/EmptyState";
import ModalShell from "@/components/ui/ModalShell";
import AreaDetails from "@/components/facilities/AreaDetails";
import AreaList from "@/components/facilities/AreaList";
import DayNav from "@/components/facilities/DayNav";
import ExtraJobs from "@/components/facilities/ExtraJobs";
import FacilitiesLayout from "@/components/facilities/FacilitiesLayout";
import OfficeMap, { OfficeMapLoading } from "@/components/facilities/OfficeMap";
import { useAreaDay, useAreas, useMaps, useMark, useToday } from "@/components/facilities/useFacilities";
import { useOpenReports, useReportTick } from "@/components/facilities/useFacilityReports";
import { useAuth } from "@/context/AuthContext";
import { useMediaQuery } from "@/hooks/useMediaQuery";
import { useIsPhone } from "@/hooks/useScreenBand";
import { useRecordParam } from "@/hooks/useRecordParam";
import { manilaDate, parseManilaDate } from "@/lib/manilaDate";
import { getPermissionContext } from "@/utils/permissions";
import { areaOnDay, facilityStatus, statusWord } from "@/utils/facilityStatus";
import { supportsWebGL } from "@/utils/officeMap";

/** The address's day; today when it has none, or one that is not a date or has not come. */
function dayFromAddress(value, today) {
  if (!value || !/^\d{4}-\d{2}-\d{2}$/.test(value) || value > today) return today;
  const parsed = parseManilaDate(value);
  return !Number.isNaN(parsed.getTime()) && manilaDate(parsed) === value ? value : today;
}

const COUNTED = ["clean", "not_yet", "needs_cleaning", "skipped", "not_due"];

/** Facilities (spec #782): every employee sees which areas are clean; Facilities staff tick them. */
export default function FacilitiesPage() {
  const { user } = useAuth();
  const { isFacilities } = getPermissionContext(user);
  const wide = useMediaQuery("(min-width: 1024px)");
  const [params, setParams] = useSearchParams();
  const { recordId, open, close } = useRecordParam("area");
  const today = useToday();
  const date = dayFromAddress(params.get("date"), today);
  const past = date !== today;

  const areas = useAreas();
  const day = useAreaDay(date);
  const mark = useMark(user);
  const reports = useOpenReports();
  const tickOrClose = useReportTick(mark, date);
  const phone = useIsPhone();
  const maps = useMaps();
  const [canDraw, setCanDraw] = useState(supportsWebGL);

  const rows = new Map((day.data ?? []).map((r) => [r.area_id, r]));
  // A report is open now, so a past day does not show it.
  const reportOf = (area) => (past ? null : (reports.data?.find((r) => r.area_id === area.id) ?? null));
  const entryOf = (area) => {
    const row = rows.get(area.id) ?? null;
    const report = reportOf(area);
    return { area, row, report, status: facilityStatus(area, row, report, date) };
  };
  const entries = (areas.data ?? []).filter((a) => areaOnDay(a, date, rows.get(a.id))).map(entryOf);
  const found = (areas.data ?? []).find((a) => String(a.id) === recordId);
  // The window keeps its area while it closes, so it does not empty first.
  const [lastFound, setLastFound] = useState(found);
  if (found && found !== lastFound) setLastFound(found);
  const loading = areas.isLoading || day.isLoading || reports.isLoading;
  const failed = areas.isError || day.isError || reports.isError;

  // A link to an area that is gone says so and clears the address.
  useEffect(() => {
    if (!areas.isSuccess || !recordId || found) return;
    toast("That area could not be found.");
    close();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [areas.isSuccess, recordId, found]);

  const goTo = (next) =>
    setParams(
      (prev) => {
        const out = new URLSearchParams(prev);
        if (next === today) out.delete("date");
        else out.set("date", next);
        return out;
      },
      { replace: true },
    );

  // Only today can be ticked, and not a retired area.
  const actions = (area) => ({
    past,
    canTick: isFacilities && !past && area.active,
    onTick: (a, on) => tickOrClose(a, on, rows.get(a.id), reportOf(a)),
    onSkip: (a, reason) => mark({ area: a, date, act: "skip", reason }),
    onUnskip: (a) => mark({ area: a, date, act: "unskip" }),
  });

  const detailsOf = (area) =>
    area && !loading && !failed && <AreaDetails key={area.id} {...entryOf(area)} {...actions(area)} />;
  const details = detailsOf(found);
  const areaList = loading ? (
    <PageLoading label="areas" />
  ) : failed ? (
    <QueryError title="Facilities could not be loaded." onRetry={() => { areas.refetch(); day.refetch(); reports.refetch(); }} />
  ) : entries.length === 0 ? (
    <EmptyState icon={SprayCan} title="No areas" description={past ? "No areas were listed that day." : "Areas added in Settings show up here."} />
  ) : (
    <AreaList entries={entries} rowProps={(area) => ({ ...actions(area), selected: area === found, onOpen: open })} />
  );
  const list = (
    <div className="space-y-6">
      {areaList}
      {!loading && !failed && <ExtraJobs key={date} date={date} past={past} staff={isFacilities} />}
    </div>
  );
  // No 3D, or no floor drawn: there is simply no map and the list takes its place.
  const mapReady = canDraw && !loading && !failed;
  const map = mapReady && maps.isLoading ? <OfficeMapLoading /> : mapReady && maps.data?.length > 0 && (
    <OfficeMap
      maps={maps.data}
      entries={entries}
      past={past}
      selected={found}
      onPick={open}
      onUnavailable={() => setCanDraw(false)}
    />
  );

  return (
    <PageShell
      title="Facilities"
      description="Which areas are clean."
      toolbar={
        <>
          <DayNav date={date} today={today} onChange={goTo} />
          {!loading && !failed && (
            <ul aria-label="Areas by status" data-toolbar-no-stretch className="flex flex-wrap gap-x-4 gap-y-1 text-sm text-muted-foreground md:ml-auto">
              {COUNTED.map((status) => {
                const count = entries.filter((e) => e.status === status).length;
                return count > 0 && (
                  <li key={status}>
                    <span className="font-semibold text-foreground">{count}</span> {statusWord(status, { past })}
                  </li>
                );
              })}
            </ul>
          )}
        </>
      }
    >
      <FacilitiesLayout wide={wide} phone={phone} map={map || null} list={list} details={details} onBack={close} />
      <ModalShell
        open={!wide && !!details}
        onOpenChange={(next) => !next && close()}
        badge={<SprayCan size={11} />}
        crumbs={["Facilities", lastFound?.name ?? ""]}
        escLabel="to close"
        cancelLabel="Close"
      >
        {!wide && detailsOf(lastFound)}
      </ModalShell>
    </PageShell>
  );
}
