import { useEffect, useState } from 'react';
import { format } from 'date-fns';
import { ArrowLeft, CalendarDays, CalendarPlus, Maximize2, Minimize2 } from 'lucide-react';
import { toggleCalendarFullScreen, useCalendarFullScreenOn } from '@/lib/calendarFullScreen';
import { useQuery } from '@tanstack/react-query';
import { useLocation, useNavigate, useSearchParams } from 'react-router';
import { cn } from '@/lib/utils';
import PageLoading from '@/components/ui/PageLoading';
import QueryError from '@/components/ui/QueryError';
import { Button } from '@/components/ui/button';
import TabGroup from '@/components/ui/TabGroup';
import { useAuth } from '@/context/AuthContext';
import { calendarService } from '@/services/calendarService';
import { meetingRequestService } from '@/services/meetingRequestService';
import { getPermissionContext } from '@/utils/permissions';
import { manilaToday, parseManilaDate } from '@/lib/manilaDate.js';
import CalendarMonth from '@/components/calendar/CalendarMonth';
import CalendarAgenda from '@/components/calendar/CalendarAgenda';
import CalendarGantt from '@/components/calendar/CalendarGantt';
import CalendarDay from '@/components/calendar/CalendarDay';
import EntryDetail from '@/components/calendar/EntryDetail';
import { hasOpenRecord } from '@/utils/recordTrail';
import { KindKey, LayoutSwitch, NavArrows } from '@/components/calendar/calendarParts.jsx';
import CalendarFilters from '@/components/calendar/CalendarFilters';
import { NO_PEOPLE, filterByPeople, peopleOptions, selectedIds } from '@/components/calendar/peopleFilter.js';
import { DEFAULT_LAYERS, layersFor, visibleEntries } from '@/components/calendar/entryKinds.jsx';
import { isDueDate, isRestDueDate } from '@/components/calendar/dueDate.js';
import { withSpan } from '@/components/calendar/entrySpan.js';
import { GANTT_WEEKS, ganttDays, layoutRange, layoutTitle, parseCalendarParams, shiftDate } from '@/components/calendar/calendarNav.js';
import { useCalendarLayers } from '@/components/calendar/useCalendarLayers';
import { ENTRY_PARAM, entryAddress, findEntry, parseEntryAddress } from '@/components/calendar/entryAddress.js';
import { useMeetingRealtime } from '@/hooks/useMeetingRealtime';
import { useCalendarEntries } from '@/hooks/activityQueries';
import { useIsPhone } from "@/hooks/useScreenBand";

const LAYOUT_KEY = 'calendar.layout';

function rememberedLayout() {
  try {
    return window.localStorage.getItem(LAYOUT_KEY);
  } catch {
    return null;
  }
}

function WeeksSwitch({ weeks, onChange }) {
  return (
    <TabGroup
      label="Range"
      tabs={GANTT_WEEKS.map((n) => ({ value: String(n), label: `${n} weeks` }))}
      activeTab={String(weeks)}
      onChange={(value) => onChange(Number(value))}
    />
  );
}

/**
 * The Calendar (ADR 0037): one company-wide calendar. It reads the server's
 * `calendar_entries()` projection and draws each entry from the kind registry,
 * so a new kind of entry never changes this component. The Calendar page,
 * HR's Time Off & Overtime tab and My Requests all render it.
 *
 * Two layouts, picked with the Calendar | Gantt switch (`?layout=`, and
 * remembered in this browser): the month, and a Gantt of rooms and people across
 * two or four weeks. The selected date lives in `?date=`, the Gantt's range in
 * `?weeks=`. A third view, one day as a full page (`?layout=day`, never
 * remembered), opens from a day click, "+N more" or the toolbar's day button.
 * A phone lists the day under the month instead.
 *
 *   presetLayers  start from these layers (a filtered view) instead of the
 *                 viewer's remembered choice; the choice is then not saved
 *   onWithdraw    when given, the detail panel offers Withdraw on the viewer's
 *                 own approved, upcoming Time Off; called with the entry
 *   onPickSlot    when given, rooms can be booked from the day page and the Gantt;
 *                 called with a pre-fill for the request form
 */
export default function Calendar({ presetLayers = null, onWithdraw = null, onPickSlot = null, allowFullScreen = false, toolbarExtra = null }) {
  const { user } = useAuth();
  const fullScreen = useCalendarFullScreenOn() && allowFullScreen;
  const ctx = getPermissionContext(user);
  useMeetingRealtime();
  const canSeePending = ctx.isHr || ctx.isSuperAdmin || ctx.canManageLeaves;

  const [params, setParams] = useSearchParams();
  const parsed = parseCalendarParams(params, manilaToday(), rememberedLayout());
  const { date: anchor, weeks } = parsed;
  const phone = useIsPhone();
  // The Gantt needs room; a phone always gets the month, as an Agenda.
  const layout = phone ? 'calendar' : parsed.layout;
  const ganttHidden = phone && parsed.layout === 'gantt';
  const location = useLocation();
  const navigate = useNavigate();
  // Keep any other URL params (e.g. a host page's tab) when the layout or date changes.
  const go = (next) =>
    setParams(
      (prev) => {
        const out = new URLSearchParams(prev);
        Object.entries({ layout, date: anchor, ...next }).forEach(([k, v]) => out.set(k, v));
        if (out.get('layout') !== 'gantt') out.delete('weeks');
        out.delete('view'); // the old Month / People / Week / Day param
        return out;
      },
      // Keeps what Back needs to know (the month a day was opened from).
      { replace: true, state: location.state },
    );
  const pickLayout = (key) => {
    try {
      window.localStorage.setItem(LAYOUT_KEY, key);
    } catch {
      // Not remembered; the URL still carries it.
    }
    go({ layout: key });
  };

  const [layers, toggleLayer] = useCalendarLayers(presetLayers);
  const [showPending, setShowPending] = useState(false);
  const [activityTypes, setActivityTypes] = useState([]);
  const toggleActivityType = (key) => setActivityTypes((cur) => (cur.includes(key) ? cur.filter((k) => k !== key) : [...cur, key]));
  const [people, setPeople] = useState(NO_PEOPLE);
  // Due Dates of Group Tasks the viewer is not on stay back until asked for.
  const [showRest, setShowRest] = useState(false);
  const todayYmd = manilaToday();

  const { data: venues = [] } = useQuery({
    queryKey: ['calendar-venues'],
    queryFn: () => meetingRequestService.listVenues(),
    enabled: Boolean(layers.meetings),
  });

  const { from, to } = layoutRange(layout, anchor, weeks);
  const includePending = canSeePending && showPending;
  const { data, isLoading, error, refetch } = useCalendarEntries({ from, to, includePending });

  const all = data ?? [];
  const offered = showRest ? all : all.filter((e) => !isRestDueDate(e));
  // With the layer off, a task's members are not people to pick from.
  const options = peopleOptions(layers.dueDates ? offered : offered.filter((e) => !isDueDate(e)));
  const entries = filterByPeople(visibleEntries(offered, layers, activityTypes), selectedIds(people, options, user?.id));
  // The switch shows only when it would change something, and stays while on so it can be turned off.
  const canShowRest = Boolean(layers.dueDates) && (showRest || all.some(isRestDueDate));
  const baseline = { ...DEFAULT_LAYERS, ...presetLayers };
  const offeredLayers = layersFor(presetLayers);
  const clearAllFilters = () => {
    Object.keys(baseline).forEach((key) => Boolean(layers[key]) !== Boolean(baseline[key]) && toggleLayer(key));
    setActivityTypes([]);
    setPeople(NO_PEOPLE);
    setShowPending(false);
    setShowRest(false);
  };
  // The open entry is the address's `?entry=<kind>:<id>`: opening writes it (a new
  // history step, or a replace when another entry is already open), closing clears it.
  const wanted = hasOpenRecord(params) ? null : parseEntryAddress(params.get(ENTRY_PARAM));
  const found = findEntry(all, wanted);
  const selected = found ? withSpan(found, all) : null;
  // An entry opened by a push from this page is closed by stepping Back, so Back
  // leaves the Calendar's open entry rather than replaying it. One that arrived by
  // a link (or was swapped for another) has no such step, so it just drops the address.
  const openedHere = location.state?.entryOpenedHere === true;
  // An SOR date (#1400) has no panel of its own: it opens the SOR. An arrival (#2004) opens its IPAS.
  const open = (e) => {
    if (e.kind === 'IPAS_ARRIVAL') {
      navigate(`/purchasing/ipas/${e.id}`);
      return;
    }
    if (e.kind === 'SOR_DATE' && e.details?.opportunity_id) {
      navigate(`/sors?open=sor:${e.details.opportunity_id}`);
      return;
    }
    setParams(
      (prev) => {
        const out = new URLSearchParams(prev);
        out.set(ENTRY_PARAM, entryAddress(e));
        return out;
      },
      { replace: Boolean(wanted), state: wanted ? location.state : { entryOpenedHere: true } },
    );
  };
  const closeEntry = () => {
    if (openedHere) {
      navigate(-1);
      return;
    }
    setParams(
      (prev) => {
        const out = new URLSearchParams(prev);
        out.delete(ENTRY_PARAM);
        return out;
      },
      { replace: true },
    );
  };
  // An address for an entry outside the month on screen: look its date up, then move there.
  const lookupDate = Boolean(wanted) && !found && !isLoading && !error;
  const { data: entryDate, isFetched: dateFetched } = useQuery({
    queryKey: ['calendar-entry-date', wanted?.kind, wanted?.id],
    queryFn: () => calendarService.fetchEntryDate(wanted),
    enabled: lookupDate,
  });
  const outOfView = lookupDate && Boolean(entryDate) && (entryDate < from || entryDate > to);
  useEffect(() => {
    if (outOfView) go({ date: entryDate });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [outOfView, entryDate]);
  const entryMissing = lookupDate && dateFetched && !outOfView;
  const gantt = layout === 'gantt';
  const dayView = layout === 'day';
  // Full screen: the month grid or the day takes all the room the window gives it.
  const fill = fullScreen && !gantt && !phone;
  const dayEntries = entries.filter((e) => e.manila_date === anchor);
  // The toolbar already has a Today button, so its day button names the date only.
  const dayButtonLabel = format(parseManilaDate(anchor), 'EEE · MMM d');
  // Opening a day is a new history step, so Back returns to the month as it was.
  const dayFrom = location.state?.dayFrom;
  const openDay = (ymd) =>
    setParams(
      (prev) => {
        const out = new URLSearchParams(prev);
        out.set('layout', 'day');
        out.set('date', ymd);
        out.delete('view');
        return out;
      },
      { state: { dayFrom: anchor } },
    );
  // A day reached by its address has no month behind it: show the day's own month.
  const closeDay = () => (dayFrom ? navigate(-1) : go({ layout: 'calendar' }));
  const backLabel = format(parseManilaDate(dayFrom ?? anchor), 'MMMM yyyy');
  const unit = gantt ? 'week' : dayView ? 'day' : 'month';

  const toolbar = (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
      {dayView ? (
        // Takes focus when the day was opened from here, so a keyboard user is not left at the top of the app.
        <Button variant="outline" size="sm" className="h-9 gap-2" autoFocus={Boolean(dayFrom)} onClick={closeDay} aria-label={`Back to ${backLabel}`}>
          <ArrowLeft className="size-4" aria-hidden />
          {backLabel}
        </Button>
      ) : (
        !phone && <LayoutSwitch layout={layout} onChange={pickLayout} />
      )}
      <h2 className="min-w-28 text-base font-semibold text-foreground" data-testid="calendar-title">
        {layoutTitle(layout, anchor, weeks)}
      </h2>
      <NavArrows
        unit={unit}
        onPrev={() => go({ date: shiftDate(layout, anchor, -1) })}
        onNext={() => go({ date: shiftDate(layout, anchor, 1) })}
        onToday={() => go({ date: todayYmd })}
      />
      {gantt && <WeeksSwitch weeks={weeks} onChange={(n) => go({ weeks: String(n) })} />}
      <div className="flex flex-wrap items-center gap-2 lg:ml-auto">
        <CalendarFilters
          layers={layers}
          baseline={baseline}
          offeredLayers={offeredLayers}
          toggleLayer={toggleLayer}
          all={offered}
          activityTypes={activityTypes}
          toggleActivityType={toggleActivityType}
          clearActivityTypes={() => setActivityTypes([])}
          people={people}
          setPeople={setPeople}
          options={options}
          viewerId={user?.id}
          canSeePending={canSeePending}
          showPending={showPending}
          setShowPending={setShowPending}
          canShowRest={canShowRest}
          showRest={showRest}
          setShowRest={setShowRest}
          onClearAll={clearAllFilters}
        />
        {layout === 'calendar' && !fullScreen && !phone && (
          <Button type="button" variant="outline" size="sm" className="h-9 gap-2" onClick={() => openDay(anchor)}>
            <CalendarDays className="size-4" aria-hidden />
            {dayButtonLabel}
            {dayEntries.length > 0 && (
              <span className="rounded-full bg-foreground px-1.5 text-[11px] font-semibold leading-5 text-background">{dayEntries.length}</span>
            )}
          </Button>
        )}
        {dayView && onPickSlot && layers.meetings && (
          <Button type="button" variant="outline" size="sm" className="h-9 gap-2" onClick={() => onPickSlot({ date: anchor })}>
            <CalendarPlus className="size-4" aria-hidden />
            Book a room
          </Button>
        )}
        {/* The page's own side panels (the Calendar page's My Activities). */}
        {toolbarExtra}
        {allowFullScreen && (
          <Button
            type="button"
            variant="outline"
            size="sm"
            // 36px like the Filters button beside it, so the whole toolbar row is one height.
            className="h-9 gap-2 max-md:w-9 max-md:px-0"
            title={fullScreen ? 'Exit full screen' : 'Full screen'}
            aria-pressed={fullScreen}
            onClick={toggleCalendarFullScreen}
          >
            {fullScreen ? <Minimize2 className="size-4" aria-hidden /> : <Maximize2 className="size-4" aria-hidden />}
            {/* On a phone the words go, so the button fits the Filters row instead of wrapping alone. */}
            <span className="max-md:sr-only">{fullScreen ? 'Exit full screen' : 'Full screen'}</span>
          </Button>
        )}
      </div>
    </div>
  );

  let body;
  if (error) body = <QueryError onRetry={refetch} />;
  else if (gantt)
    body = isLoading ? (
      <PageLoading />
    ) : (
      <CalendarGantt
        days={ganttDays(anchor, weeks)}
        entries={entries}
        layers={layers}
        venues={venues}
        todayYmd={todayYmd}
        selectedYmd={anchor}
        onOpenEntry={open}
        onPickSlot={onPickSlot}
      />
    );
  else if (dayView)
    body = isLoading ? (
      <PageLoading />
    ) : (
      <CalendarDay
        key={anchor}
        ymd={anchor}
        entries={entries}
        unfiltered={all}
        layers={layers}
        venues={venues}
        onOpenEntry={open}
        onPickSlot={onPickSlot}
        fill={fill}
      />
    );
  else if (phone)
    body = (
      <CalendarAgenda
        anchor={anchor}
        entries={entries}
        todayYmd={todayYmd}
        selectedYmd={anchor}
        onSelectDay={(ymd) => go({ date: ymd })}
        onOpenEntry={open}
        loading={isLoading ? <PageLoading /> : null}
      />
    );
  else
    body = (
      <CalendarMonth
        anchor={anchor}
        entries={entries}
        todayYmd={todayYmd}
        selectedYmd={anchor}
        onSelectDay={(ymd) => go({ date: ymd })}
        onOpenDay={openDay}
        onOpenEntry={open}
        loading={isLoading ? <PageLoading /> : null}
        fill={fill}
      />
    );

  return (
    <div className={fill ? 'flex h-full min-h-0 flex-col' : 'pb-16 laptop:pb-8'}>
      {gantt ? (
        <div className="flex min-w-0 flex-col gap-4">
          {toolbar}
          {entryMissing && <p className="text-sm text-muted-foreground" role="status">Not found. This entry is no longer on the Calendar.</p>}
          {body}
          <KindKey offered={offeredLayers} />
        </div>
      ) : (
        <section className={cn('flex min-w-0 flex-col gap-4', fill && 'min-h-0 flex-1')}>
          {toolbar}
          {entryMissing && <p className="text-sm text-muted-foreground" role="status">Not found. This entry is no longer on the Calendar.</p>}
          {ganttHidden && <p className="text-sm text-muted-foreground">Gantt needs a wider screen.</p>}
          {body}
          <KindKey offered={offeredLayers} />
        </section>
      )}
      <EntryDetail entry={selected} onClose={closeEntry} entries={entries} viewerId={user?.id} onWithdraw={onWithdraw} />
    </div>
  );
}
