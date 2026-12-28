import { useRef, useState } from 'react';
// eslint-disable-next-line no-unused-vars
import { motion, useReducedMotion } from 'framer-motion';
import { format } from 'date-fns';
import { ChevronDown, ChevronRight, Search } from 'lucide-react';
import { cn } from '@/lib/utils';
import { useScrollCue } from '@/hooks/useScrollCue';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { styleOf } from './entryKinds.jsx';
import { formatEntryTime, sorDateName } from './entryFormat.js';
import { entryUnderClick, groupByDepartment, outByDay } from './peopleRows.js';
import { TIME_OFF_KINDS, time12 } from './entrySpan.js';
import { Face, SeriesMark } from './calendarParts.jsx';
import { StatusTag } from './ActivityStatus.jsx';
import { dueLineText, isDueDate, isFinishedDue, isOverdue } from './dueDate.js';

const NAME_W = '13rem';
// Day and weekend column widths, by how many weeks the chart shows.
const WIDTHS = { 2: { day: '4.25rem', weekend: '2.5rem' }, 4: { day: '3.5rem', weekend: '2rem' } };

/** A row: the pinned name cell, then the day grid. Every row shares `cols`, so columns line up exactly. */
function Row({ name, cols, children, gridClassName, gridStyle, testId }) {
  return (
    <div className="group flex border-b border-mauve-5" data-testid={testId}>
      <div
        className="sticky left-0 z-10 flex shrink-0 items-center gap-3 border-r border-mauve-5 bg-background px-4 group-hover:bg-mauve-2"
        style={{ width: NAME_W }}
      >
        {name}
      </div>
      <div className={cn('grid min-w-0 flex-1', gridClassName)} style={{ gridTemplateColumns: cols, ...gridStyle }}>
        {children}
      </div>
    </div>
  );
}

const dayTint = (d, todayYmd) => cn(d.weekend && 'bg-mauve-2', d.ymd === todayYmd && 'bg-mauve-3');

function DayHeader({ days, cols, todayYmd, out, compact }) {
  return (
    <div className="sticky top-0 z-20 flex border-b border-mauve-6 bg-mauve-2">
      <div
        className="sticky left-0 z-10 flex shrink-0 items-end border-r border-mauve-5 bg-mauve-2 px-4 pb-3 text-label font-bold uppercase tracking-wider text-muted-foreground"
        style={{ width: NAME_W }}
      >
        People out each day
      </div>
      <div className="grid min-w-0 flex-1" style={{ gridTemplateColumns: cols }}>
        {days.map((d) => {
          const n = out.get(d.ymd) ?? 0;
          return (
            <div key={d.ymd} data-col={d.ymd} className={cn('flex scroll-ml-60 flex-col items-center gap-1 border-l border-mauve-5 py-2', dayTint(d, todayYmd))}>
              <span className="text-label font-bold uppercase tracking-wider text-muted-foreground">
                {format(d.date, compact || d.weekend ? 'EEEEE' : 'EEE')}
              </span>
              <span
                className={cn(
                  'inline-flex size-7 items-center justify-center rounded-full text-sm font-black tabular-nums',
                  d.ymd === todayYmd && 'bg-mauve-12 text-mauve-1',
                )}
              >
                {format(d.date, 'd')}
              </span>
              <span
                className={cn(
                  'h-6 rounded-full px-2 text-center text-xs leading-6 font-bold tabular-nums',
                  n === 0 ? 'text-mauve-8' : n >= 3 ? 'bg-amber-4 text-amber-12' : 'bg-mauve-4 text-mauve-12',
                )}
                title={`${n} out`}
                data-testid={`out-${d.ymd}`}
              >
                {n === 0 ? '·' : compact ? n : `${n} out`}
              </span>
            </div>
          );
        })}
      </div>
    </div>
  );
}

function GroupRow({ label, count, open, onToggle }) {
  return (
    <div className="flex border-b border-mauve-5 bg-mauve-2">
      <Button
        variant="ghost"
        onClick={onToggle}
        aria-expanded={open}
        className="sticky left-0 z-10 h-10 justify-start gap-2 rounded-none bg-mauve-2 px-4 text-label font-bold uppercase tracking-wider text-muted-foreground"
        style={{ width: NAME_W }}
      >
        {open ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
        {label}
        <span className="ml-auto text-sm tabular-nums normal-case tracking-normal">{count}</span>
      </Button>
      <div className="flex-1" />
    </div>
  );
}

function VenueRow({ venue, days, cols, meetings, todayYmd, compact, onOpenEntry, onPickSlot }) {
  const shown = compact ? 2 : 3;
  return (
    <Row
      cols={cols}
      testId={`venue-row-${venue.name}`}
      name={
        <span className="flex min-w-0 flex-col py-2">
          <span className="truncate text-sm font-semibold">{venue.name}</span>
          <span className="text-xs text-muted-foreground">Meeting start times</span>
        </span>
      }
    >
      {days.map((d) => {
        const here = meetings
          .filter((m) => m.manila_date === d.ymd && m.venue === venue.name)
          .sort((a, b) => String(a.starts_at).localeCompare(String(b.starts_at)));
        return (
          <div key={d.ymd} className={cn('flex min-w-0 flex-col gap-1 border-l border-mauve-5 p-1.5', dayTint(d, todayYmd))}>
            {here.slice(0, shown).map((m) => (
              <Button
                key={m.id}
                variant="ghost"
                onClick={() => onOpenEntry(m)}
                title={`${m.title} · ${formatEntryTime(m)}`}
                aria-label={`${m.title}, ${formatEntryTime(m)}`}
                className={cn(
                  'h-6 justify-center rounded-md px-1 text-xs font-semibold tabular-nums',
                  m.status === 'PENDING' ? ['border border-dashed', styleOf(m).pending, styleOf(m).text] : [styleOf(m).soft, styleOf(m).text],
                )}
              >
                {time12(m.starts_at)}
              </Button>
            ))}
            {here.length > shown && <span className="text-center text-xs font-semibold text-muted-foreground">+{here.length - shown}</span>}
            {here.length === 0 && !d.weekend && onPickSlot && (
              <Button
                variant="ghost"
                onClick={() => onPickSlot({ venueId: venue.id, date: d.ymd })}
                aria-label={`Book ${venue.name} on ${format(d.date, 'MMMM d')}`}
                className="h-6 rounded-md px-1 text-xs font-medium text-mauve-9 hover:text-foreground"
              >
                {compact ? '+' : 'Free'}
              </Button>
            )}
          </div>
        );
      })}
    </Row>
  );
}

function PersonRow({ row, days, cols, todayYmd, onOpenEntry }) {
  const ymds = days.map((d) => d.ymd);
  return (
    <Row
      cols={cols}
      testId={`person-${row.employee.id}`}
      gridClassName="relative"
      gridStyle={{ gridTemplateRows: `repeat(${row.lanes}, 2.125rem)`, paddingBlock: 2 }}
      name={
        <>
          <Face person={row.employee} className="size-7 text-label" />
          <span className="flex min-w-0 flex-col">
            <span className="truncate text-sm font-semibold">{row.employee.name}</span>
            <span className="truncate text-xs text-muted-foreground">{row.summary}</span>
          </span>
        </>
      }
    >
      {days.map((d, i) => (
        <div key={d.ymd} className={cn('border-l border-mauve-5', dayTint(d, todayYmd))} style={{ gridColumn: i + 1, gridRow: '1 / -1' }} />
      ))}
      {row.bars.map((bar) => {
        const def = styleOf(bar.entry);
        const start = ymds.indexOf(bar.startYmd);
        const end = ymds.indexOf(bar.endYmd);
        const e = bar.entry;
        const span = end - start + 1;
        const activity = bar.kind === 'MEETING';
        const timed = !TIME_OFF_KINDS.has(bar.kind);
        const label = activity ? e.title || def.label : timed ? `${bar.kind === 'OVERTIME' ? 'OT' : 'UT'} ${e.hours != null ? `${Number(e.hours)}h` : ''}` : def.label;
        return (
          <Button
            key={bar.key}
            variant="ghost"
            onClick={(event) => onOpenEntry(entryUnderClick(bar, ymds, event))}
            data-testid="people-bar"
            data-continues-before={bar.continuesBefore}
            data-continues-after={bar.continuesAfter}
            data-pending={bar.pending}
            title={`${activity ? e.title : e.employee?.name} · ${def.label}${timed ? ` · ${formatEntryTime(e)}` : ''}${bar.pending ? ' (pending)' : ''}`}
            className={cn(
              'z-1 my-1 h-auto min-w-0 justify-start gap-1 rounded-md border px-2.5 py-0 text-xs font-semibold',
              bar.continuesBefore ? 'ml-0 rounded-l-none border-l-0' : 'ml-1.5',
              bar.continuesAfter ? 'mr-0 rounded-r-none border-r-0' : 'mr-1.5',
              def.chip,
              bar.pending && 'border-dashed',
              timed && 'justify-center px-2',
              span === 1 && 'px-1.5',
            )}
            style={{ gridColumn: `${start + 1} / ${end + 2}`, gridRow: bar.lane + 1 }}
          >
            {/* The title wins the room. The day count and "pending" sit after it in a row one line tall that wraps out
                of sight, so a short bar drops them whole and never the title: the bar's own length shows the days, and
                its dashed outline and hover title say pending. On a one-day bar the repeat mark is left to a screen
                reader. */}
            <span
              className={cn('flex h-4.5 min-w-0 flex-wrap items-center gap-1 overflow-hidden', timed && 'justify-center')}
              data-testid="people-bar-text"
            >
              <span className="flex min-w-0 max-w-full items-center gap-1">
                <span className="min-w-0 truncate" data-testid="people-bar-label">{label}</span>
                {activity && span > 1 && <StatusTag status={e.details?.activity_status} className="max-w-[45%]" />}
                <SeriesMark entry={e} className={cn('text-current', span === 1 && 'sr-only')} />
              </span>
              {span > 1 && <span className="font-medium opacity-75"> · {span} days</span>}
              {bar.pending && <span className="font-medium opacity-75"> · pending</span>}
            </span>
          </Button>
        );
      })}
    </Row>
  );
}

/** One SOR's dates: a button on each day that has one. They belong to no person, so they get their own rows. */
function SorDateRow({ id, entries, days, cols, todayYmd, onOpenEntry }) {
  const name = sorDateName(entries[0]);
  return (
    <Row
      cols={cols}
      testId={`sor-row-${id}`}
      name={
        <span className="flex min-w-0 flex-col py-2">
          <span className="truncate text-sm font-semibold" title={name}>{name}</span>
          <span className="truncate text-xs text-muted-foreground">{entries[0].details?.sales_reference}</span>
        </span>
      }
    >
      {days.map((d) => (
        <div key={d.ymd} className={cn('flex min-w-0 flex-col justify-center gap-1 border-l border-mauve-5 p-1.5', dayTint(d, todayYmd))}>
          {entries
            .filter((e) => e.manila_date === d.ymd)
            .map((e) => (
              <Button
                key={e.id}
                variant="ghost"
                onClick={() => onOpenEntry(e)}
                title={`${e.title} · ${format(d.date, 'MMM d')}`}
                aria-label={`${e.title}, ${format(d.date, 'MMMM d')}`}
                className={cn('h-6 min-w-0 justify-start rounded-md border px-1 text-xs font-semibold', styleOf(e).chip)}
              >
                <span className="truncate">{e.details?.field_label}</span>
              </Button>
            ))}
        </div>
      ))}
    </Row>
  );
}

/** One Group Task's Due Date: its own row, as it belongs to several people or none. */
function DueDateRow({ entry, days, cols, todayYmd, onOpenEntry }) {
  const members = (entry.details?.members ?? []).map((m) => m.name).join(', ');
  return (
    <Row
      cols={cols}
      testId={`due-row-${entry.id}`}
      name={
        <span className="flex min-w-0 flex-col py-2">
          <span className="truncate text-sm font-semibold" title={entry.title}>{entry.title}</span>
          <span className="truncate text-xs text-muted-foreground" title={members}>{members || 'No members'}</span>
        </span>
      }
    >
      {days.map((d) => (
        <div key={d.ymd} className={cn('flex min-w-0 flex-col justify-center border-l border-mauve-5 p-1.5', dayTint(d, todayYmd))}>
          {entry.manila_date === d.ymd && (
            <Button
              variant="ghost"
              onClick={() => onOpenEntry(entry)}
              title={`${dueLineText(entry)} · ${format(d.date, 'MMM d')}`}
              aria-label={`${dueLineText(entry)}, ${format(d.date, 'MMMM d')}`}
              data-finished={isFinishedDue(entry) || undefined}
              className={cn('h-6 min-w-0 justify-start rounded-md border px-1 text-xs font-semibold', styleOf(entry).chip, isOverdue(entry) && 'text-red-11')}
            >
              <span className="truncate">{isOverdue(entry) ? 'Overdue' : 'Due'}</span>
            </Button>
          )}
        </div>
      ))}
    </Row>
  );
}

/** One IPAS's expected arrival (#2004): its own row; a click opens the IPAS. */
function ArrivalRow({ entry, days, cols, todayYmd, onOpenEntry }) {
  return (
    <Row
      cols={cols}
      testId={`arrival-row-${entry.id}`}
      name={
        <span className="flex min-w-0 flex-col py-2">
          <span className="truncate text-sm font-semibold" title={entry.title}>{entry.title}</span>
        </span>
      }
    >
      {days.map((d) => (
        <div key={d.ymd} className={cn('flex min-w-0 flex-col justify-center border-l border-mauve-5 p-1.5', dayTint(d, todayYmd))}>
          {entry.manila_date === d.ymd && (
            <Button
              variant="ghost"
              onClick={() => onOpenEntry(entry)}
              title={`${entry.title} · ${format(d.date, 'MMM d')}`}
              aria-label={`${entry.title} expected ${format(d.date, 'MMMM d')}`}
              className={cn('h-6 min-w-0 justify-start rounded-md border px-1 text-xs font-semibold', styleOf(entry).chip)}
            >
              <span className="truncate">Arriving</span>
            </Button>
          )}
        </div>
      ))}
    </Row>
  );
}

const EASE = [0.16, 1, 0.3, 1];

/**
 * The Gantt: two or four weeks across. Rows are what people plan around: each
 * room (meeting start times, free days to book), then each SOR with a date in
 * range, then each Group Task with its Due Date in range, then each person grouped by
 * department, with every request a bar across the days it covers. The header
 * counts how many people are out each day. Weekends are narrower.
 *
 *   days         from ganttDays(): [{ date, ymd, weekend }]
 *   onPickSlot   when given, a free room day opens the request form
 */
export default function CalendarGantt({ days, entries, layers, venues, todayYmd, selectedYmd, onOpenEntry, onPickSlot = null }) {
  const compact = days.length > 14;
  const width = WIDTHS[days.length / 7] ?? WIDTHS[2];
  // The chart is as wide as its columns need and no wider, so a long title can never stretch a day: it is cut short inside its bar.
  const weekends = days.filter((d) => d.weekend).length;
  const minWidth = `calc(${NAME_W} + ${days.length - weekends} * ${width.day} + ${weekends} * ${width.weekend})`;
  const cols = days.map((d) => `minmax(${d.weekend ? width.weekend : width.day}, ${d.weekend ? '0.55fr' : '1fr'})`).join(' ');
  const [query, setQuery] = useState('');
  const [closed, setClosed] = useState({});
  const reduce = useReducedMotion();
  const chart = useRef(null);
  const [cue, updateCue] = useScrollCue(chart);
  const startYmd = days[0].ymd;

  // Which way the range moved, 0 until the first move, so the first range does not slide in.
  const [moved, setMoved] = useState({ from: startYmd, dir: 0 });
  if (moved.from !== startYmd) setMoved({ from: startYmd, dir: startYmd > moved.from ? 1 : -1 });
  const dir = moved.from === startYmd ? moved.dir : startYmd > moved.from ? 1 : -1;
  // Bring the selected day's column into view after the range moves.
  const settle = () => {
    chart.current
      ?.querySelector(`[data-col="${selectedYmd}"]`)
      ?.scrollIntoView?.({ inline: 'nearest', block: 'nearest', behavior: reduce ? 'auto' : 'smooth' });
    updateCue();
  };
  // Inside the 1px border and clear of the scrollbars.
  const cueInset = { top: 1, bottom: Math.max(1, cue.barY - 1) };

  const meetings = entries.filter((e) => e.kind === 'MEETING');
  // The range loaded can be wider than the days on screen; count only what is drawn.
  const sorDates = entries.filter((e) => e.kind === 'SOR_DATE' && days.some((d) => d.ymd === e.manila_date));
  const sorRows = [
    ...sorDates
      .reduce((byId, e) => byId.set(e.group_id, [...(byId.get(e.group_id) ?? []), e]), new Map())
      .entries(),
  ];
  const dueDates = entries.filter((e) => isDueDate(e) && days.some((d) => d.ymd === e.manila_date));
  const arrivals = entries.filter((e) => e.kind === 'IPAS_ARRIVAL' && days.some((d) => d.ymd === e.manila_date));
  const out = outByDay(entries);
  const needle = query.trim();
  const groups = groupByDepartment(entries, days.map((d) => d.ymd), needle);
  const toggle = (key) => setClosed((c) => ({ ...c, [key]: !c[key] }));

  return (
    <div className="relative min-w-0">
      <div
        ref={chart}
        className="max-h-[calc(100dvh-16rem)] min-h-96 min-w-0 overflow-auto rounded-xl border border-mauve-6 bg-background"
        data-testid="calendar-gantt"
      >
          <motion.div
            key={`${startYmd}-${days.length}`}
            initial={dir ? { x: reduce ? 0 : dir * 16, opacity: 0 } : false}
            animate={{ x: 0, opacity: 1 }}
            transition={{ duration: reduce ? 0 : 0.2, ease: EASE }}
            onAnimationComplete={settle}
            className="w-full"
            style={{ minWidth }}
          >
            <DayHeader days={days} cols={cols} todayYmd={todayYmd} out={out} compact={compact} />

            {layers.meetings && venues.length > 0 && (
              <>
                <GroupRow label="Rooms" count={meetings.filter((m) => m.venue).length} open={!closed.__rooms} onToggle={() => toggle('__rooms')} />
                {!closed.__rooms &&
                  venues.map((v) => (
                    <VenueRow
                      key={v.id}
                      venue={v}
                      days={days}
                      cols={cols}
                      meetings={meetings}
                      todayYmd={todayYmd}
                      compact={compact}
                      onOpenEntry={onOpenEntry}
                      onPickSlot={onPickSlot}
                    />
                  ))}
              </>
            )}

            {layers.sorDates && sorRows.length > 0 && (
              <>
                <GroupRow label="SOR dates" count={sorDates.length} open={!closed.__sorDates} onToggle={() => toggle('__sorDates')} />
                {!closed.__sorDates &&
                  sorRows.map(([id, list]) => (
                    <SorDateRow key={id} id={id} entries={list} days={days} cols={cols} todayYmd={todayYmd} onOpenEntry={onOpenEntry} />
                  ))}
              </>
            )}

            {layers.arrivals && arrivals.length > 0 && (
              <>
                <GroupRow label="Arrivals" count={arrivals.length} open={!closed.__arrivals} onToggle={() => toggle('__arrivals')} />
                {!closed.__arrivals &&
                  arrivals.map((e) => (
                    <ArrivalRow key={e.id} entry={e} days={days} cols={cols} todayYmd={todayYmd} onOpenEntry={onOpenEntry} />
                  ))}
              </>
            )}

            {layers.dueDates && dueDates.length > 0 && (
              <>
                <GroupRow label="Due Dates" count={dueDates.length} open={!closed.__dueDates} onToggle={() => toggle('__dueDates')} />
                {!closed.__dueDates &&
                  dueDates.map((e) => (
                    <DueDateRow key={e.id} entry={e} days={days} cols={cols} todayYmd={todayYmd} onOpenEntry={onOpenEntry} />
                  ))}
              </>
            )}

            <div className="flex border-b border-mauve-5">
              <div className="sticky left-0 z-10 shrink-0 border-r border-mauve-5 bg-background p-2" style={{ width: NAME_W }}>
                <Input
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  placeholder="Find someone"
                  aria-label="Find a person or department"
                  icon={Search}
                  className="h-9 text-sm"
                />
              </div>
              <div className="flex-1" />
            </div>

            {groups.length === 0 && (
              <p className="sticky left-0 p-6 text-sm text-muted-foreground">
                {needle ? 'Nobody matches that search.' : 'Nobody is out, on overtime or in an Activity in this range.'}
              </p>
            )}
            {groups.map(([dept, rows]) => (
              <div key={dept}>
                <GroupRow label={dept} count={rows.length} open={!closed[dept]} onToggle={() => toggle(dept)} />
                {!closed[dept] &&
                  rows.map((row) => <PersonRow key={row.employee.id} row={row} days={days} cols={cols} todayYmd={todayYmd} onOpenEntry={onOpenEntry} />)}
              </div>
            ))}
          </motion.div>
      </div>
      {/* Same edge fade as Table's scrollCue. The left one starts after the pinned names. */}
      {cue.left && (
        <div
          aria-hidden="true"
          data-slot="gantt-scroll-cue"
          data-edge="left"
          className="pointer-events-none absolute z-30 w-8 bg-gradient-to-r from-background to-transparent"
          style={{ ...cueInset, left: `calc(${NAME_W} + 1px)` }}
        />
      )}
      {cue.right && (
        <div
          aria-hidden="true"
          data-slot="gantt-scroll-cue"
          data-edge="right"
          className="pointer-events-none absolute z-30 w-8 rounded-r-2xl bg-gradient-to-l from-background to-transparent"
          style={{ ...cueInset, right: Math.max(1, cue.barX - 1) }}
        />
      )}
    </div>
  );
}
