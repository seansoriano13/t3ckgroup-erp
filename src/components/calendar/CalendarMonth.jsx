import { useEffect, useRef, useState } from 'react';
// eslint-disable-next-line no-unused-vars
import { motion, useReducedMotion } from 'framer-motion';
import { addDays, format } from 'date-fns';
import { cn } from '@/lib/utils';
import { Button } from '@/components/ui/button';
import { manilaDate, parseManilaDate } from '@/lib/manilaDate.js';
import { styleOf } from './entryKinds.jsx';
import { formatEntryTime } from './entryFormat.js';
import { monthWeeks } from './monthWeeks.js';
import { entriesToBars, entryUnderClick } from './peopleRows.js';
import { TIME_OFF_KINDS, isMultiDayActivity, shortName, time12 } from './entrySpan.js';
import { KindDot, SeriesMark } from './calendarParts.jsx';
import { dueLineText, dueTextClass, isDueDate, isFinishedDue } from './dueDate.js';
import { StatusTag } from './ActivityStatus.jsx';

const WEEKDAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
// Weekends are narrower (the office works Monday to Friday), except on a phone, where every day needs the room.
const COLS = 'grid-cols-7 sm:grid-cols-[repeat(5,minmax(0,1fr))_repeat(2,minmax(0,0.55fr))]';
const MAX_LANES = 3;
const MAX_LINES = 3;
const LANE = '1.5rem';

const isBar = (e) => TIME_OFF_KINDS.has(e.kind) || isMultiDayActivity(e);
const lineText = (e) => {
  if (isDueDate(e)) return dueLineText(e);
  return e.kind === 'MEETING' || e.kind === 'SOR_DATE' ? e.title : `${shortName(e.employee?.name)} ${e.kind === 'UNDERTIME' ? 'undertime' : 'overtime'}`;
};

function Week({ fill, week, entries, selectedYmd, todayYmd, onSelectDay, onOpenDay, onOpenEntry }) {
  const ymds = week.map((d) => d.ymd);
  const bars = entriesToBars(entries.filter(isBar), ymds);
  const shownBars = bars.filter((b) => b.lane < MAX_LANES);
  const lanes = Math.min(MAX_LANES, bars.reduce((n, b) => Math.max(n, b.lane + 1), 0));
  const hiddenBars = new Map();
  for (const b of bars.filter((x) => x.lane >= MAX_LANES)) {
    for (let i = ymds.indexOf(b.startYmd); i <= ymds.indexOf(b.endYmd); i++) hiddenBars.set(ymds[i], (hiddenBars.get(ymds[i]) ?? 0) + 1);
  }
  const lines = new Map(ymds.map((y) => [y, []]));
  for (const e of entries) if (!isBar(e) && lines.has(e.manila_date)) lines.get(e.manila_date).push(e);
  for (const list of lines.values()) list.sort((a, b) => String(a.starts_at).localeCompare(String(b.starts_at)));

  return (
    <div
      className={cn('grid border-b border-mauve-5 last:border-b-0 laptop:flex-[1_0_auto] laptop:[--cal-row:2.6rem]', COLS, fill && 'min-h-24 flex-[1_0_auto]')}
      style={{ gridTemplateRows: `2.25rem ${lanes ? `repeat(${lanes}, ${LANE})` : ''} minmax(var(--cal-row, 4.5rem), auto)` }}
    >
      {week.map((day, i) => {
        const selected = day.ymd === selectedYmd;
        const count = entries.filter((e) => e.manila_date === day.ymd).length;
        return (
          <Button
            key={day.ymd}
            variant="ghost"
            data-day={day.ymd}
            data-testid={`day-${day.ymd}`}
            tabIndex={selected ? 0 : -1}
            // A click only picks the day, so the arrow keys keep working. The day panel opens from "+N more" or the toolbar's day button.
            onClick={() => onSelectDay?.(day.ymd)}
            aria-label={`${format(day.date, 'EEEE, MMMM d')}, ${count} on the Calendar`}
            aria-pressed={selected}
            className={cn(
              'h-auto min-w-0 items-start justify-start rounded-none border-l border-mauve-5 p-1 first:border-l-0 sm:p-2 hover:bg-mauve-3 focus-visible:z-20',
              (i > 4 || !day.inMonth) && 'bg-mauve-2',
              !day.inMonth && 'text-mauve-9',
              selected && 'bg-mauve-3 shadow-[inset_0_0_0_2px_var(--color-mauve-9)]',
            )}
            style={{ gridColumn: i + 1, gridRow: '1 / -1' }}
          >
            <span
              className={cn(
                'inline-flex size-6 items-center justify-center rounded-full text-sm font-bold tabular-nums sm:size-7',
                day.ymd === todayYmd ? 'bg-mauve-12 text-mauve-1' : day.inMonth ? 'text-foreground' : 'text-mauve-9',
              )}
            >
              {format(day.date, 'd')}
            </span>
          </Button>
        );
      })}

      {shownBars.map((bar) => {
        const def = styleOf(bar.entry);
        const start = ymds.indexOf(bar.startYmd);
        const end = ymds.indexOf(bar.endYmd);
        const activity = bar.kind === 'MEETING';
        const name = activity ? bar.entry.title : end > start ? bar.entry.employee?.name : shortName(bar.entry.employee?.name);
        return (
          <Button
            key={bar.key}
            variant="ghost"
            tabIndex={-1}
            onClick={(event) => onOpenEntry(entryUnderClick(bar, ymds, event))}
            data-testid="month-bar"
            data-continues-before={bar.continuesBefore}
            data-continues-after={bar.continuesAfter}
            title={`${activity ? bar.entry.title : bar.entry.employee?.name} · ${def.label}${bar.pending ? ' (pending)' : ''}`}
            className={cn(
              'z-10 hidden h-5 min-w-0 justify-start gap-1 rounded-md border px-2 text-xs font-semibold sm:flex',
              bar.continuesBefore ? 'ml-0 rounded-l-none border-l-0' : 'ml-1.5',
              bar.continuesAfter ? 'mr-0 rounded-r-none border-r-0' : 'mr-1.5',
              def.chip,
              bar.pending && 'border-dashed',
            )}
            style={{ gridColumn: `${start + 1} / ${end + 2}`, gridRow: bar.lane + 2 }}
          >
            {activity && <StatusTag status={bar.entry.details?.activity_status} className="max-w-[45%]" />}
            <span className="truncate">
              {activity ? `${name} · ${shortName(bar.entry.employee?.name)}` : `${name} · ${def.label}`}
              {bar.pending && ' · pending'}
            </span>
          </Button>
        );
      })}

      {week.map((day, i) => {
        const list = lines.get(day.ymd);
        const extra = Math.max(0, list.length - MAX_LINES) + (hiddenBars.get(day.ymd) ?? 0);
        const dots = entries.filter((e) => e.manila_date === day.ymd);
        return (
          <div
            key={day.ymd}
            className="pointer-events-none z-10 flex min-w-0 flex-col gap-0.5 px-1 pb-2 sm:px-1.5"
            style={{ gridColumn: i + 1, gridRow: lanes + 2 }}
          >
            <div className="hidden flex-col gap-0.5 sm:flex">
              {list.slice(0, MAX_LINES).map((e) => (
                <Button
                  key={`${e.kind}-${e.id}`}
                  variant="ghost"
                  tabIndex={-1}
                  onClick={() => onOpenEntry(e)}
                  title={
                    isDueDate(e)
                      ? `${dueLineText(e)} · Group Task Due Date`
                      : [e.title || styleOf(e).label, e.employee?.name, formatEntryTime(e)].filter(Boolean).join(' · ')
                  }
                  data-finished={isFinishedDue(e) || undefined}
                  data-testid="month-line"
                  data-pending={e.status === 'PENDING' || undefined}
                  // The title wins the room: the line is clipped to its own day, the time shows only on a weekday
                  // from the laptop band up (the day panel always has it), and the repeat mark steps aside when the
                  // line is narrow (it stays for a screen reader). A line that also carries a Status needs a wider
                  // line before it shows its time.
                  className={cn(
                    '@container pointer-events-auto h-5 min-w-0 justify-start gap-1.5 overflow-hidden rounded-md px-1 text-xs font-medium',
                    e.status === 'PENDING' && 'border-dashed border-mauve-9 italic text-muted-foreground',
                    dueTextClass(e),
                  )}
                >
                  <KindDot kind={e.kind} entry={e} />
                  {i < 5 && !e.all_day && (
                    <span
                      data-testid="month-line-time"
                      className={cn(
                        'hidden text-xs tabular-nums text-muted-foreground',
                        e.details?.activity_status ? 'lg:@min-[13rem]:inline' : 'lg:inline',
                      )}
                    >
                      {time12(e.starts_at)}
                    </span>
                  )}
                  {e.kind === 'MEETING' && <StatusTag status={e.details?.activity_status} className="max-w-[45%] @max-[7.5rem]:hidden" />}
                  <span className="min-w-0 truncate">{lineText(e)}</span>
                  <SeriesMark entry={e} className="@max-[7.5rem]:sr-only" />
                </Button>
              ))}
              {extra > 0 && (
                <Button
                  variant="link"
                  tabIndex={-1}
                  onClick={() => {
                    onSelectDay?.(day.ymd);
                    onOpenDay?.(day.ymd);
                  }}
                  className="pointer-events-auto h-5 justify-start px-1 text-xs font-semibold text-muted-foreground"
                >
                  +{extra} more
                </Button>
              )}
            </div>
            <div className="flex flex-wrap gap-1 sm:hidden">
              {dots.slice(0, 6).map((e) => (
                <KindDot key={`${e.kind}-${e.id}`} kind={e.kind} entry={e} />
              ))}
            </div>
          </div>
        );
      })}
    </div>
  );
}

const STEP = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7 };
const EASE = [0.16, 1, 0.3, 1];
// The old month goes at once and the new one slides in, so a click shows the
// new month within 200ms and quick clicks never queue.
const SLIDE = {
  enter: (dir) => ({ x: dir * 16, opacity: 0 }),
  center: { x: 0, opacity: 1 },
};

/**
 * The month grid (ADR 0039: Monday-first Manila weeks). Multi-day Time Off is
 * one bar across the days it covers; timed entries (meetings, overtime,
 * undertime) are one line each with their start time. On a phone a day shows
 * coloured dots instead. Changing month slides the grid; the arrow keys move
 * the selected day (← → a day, ↑ ↓ a week) once a day has focus.
 *
 *   fill         stretch the weeks to the height the parent gives (full screen)
 *   selectedYmd  the highlighted day (the Calendar's day rail shows it)
 *   onSelectDay  called with a Manila date when a day is clicked or keyed to
 *   onOpenDay    called with a Manila date on a click only (opens the day panel
 *                when it is not beside the grid), never on an arrow key
 */
export default function CalendarMonth({ anchor, entries, onOpenEntry, todayYmd, selectedYmd = null, onSelectDay = null, onOpenDay = null, loading = null, fill = false }) {
  const weeks = monthWeeks(anchor);
  const month = anchor.slice(0, 7);
  const reduce = useReducedMotion();
  const grid = useRef(null);
  const keyed = useRef(false);
  // True from an arrow key until the month it caused has rendered, so a key
  // change shows at once but the next mouse change still slides.
  const [byKey, setByKey] = useState(false);

  // Which way the month moved; 0 until the first move, so the first month does not slide in.
  const [moved, setMoved] = useState({ month, dir: 0 });
  if (moved.month !== month) setMoved({ month, dir: month > moved.month ? 1 : -1 });
  const dir = moved.month === month ? moved.dir : month > moved.month ? 1 : -1;

  const dayEl = () => (selectedYmd ? grid.current?.querySelector(`[data-day="${selectedYmd}"]`) : null);
  const settle = () => {
    dayEl()?.scrollIntoView?.({ block: 'nearest', behavior: reduce ? 'auto' : 'smooth' });
    if (keyed.current) {
      keyed.current = false;
      dayEl()?.focus({ preventScroll: true });
    }
  };

  // An arrow key never slides, so its focus move happens here once the day has rendered.
  useEffect(() => {
    if (keyed.current) {
      keyed.current = false;
      dayEl()?.focus();
    }
    setByKey(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedYmd]);

  const onKeyDown = (e) => {
    const by = STEP[e.key];
    if (!by || !onSelectDay || !e.target.dataset?.day) return;
    e.preventDefault();
    e.stopPropagation();
    keyed.current = true;
    setByKey(true);
    onSelectDay(manilaDate(addDays(parseManilaDate(e.target.dataset.day), by)));
  };

  return (
    <div
      ref={grid}
      onKeyDown={onKeyDown}
      onKeyUp={() => setByKey(false)}
      onPointerDown={() => setByKey(false)}
      className={cn(
        'flex flex-col overflow-hidden rounded-xl border border-mauve-5 bg-background',
        fill ? 'min-h-0 flex-1' : 'laptop:h-[max(22rem,calc(100dvh-16rem))]',
      )}
      role="group"
      aria-label="Month"
      data-testid="calendar-month"
    >
      <div className={cn('grid border-b border-mauve-5 bg-mauve-2', COLS)}>
        {WEEKDAYS.map((d) => (
          <div key={d} className="truncate px-1 py-2 text-center text-label font-bold uppercase tracking-wider text-muted-foreground sm:px-3 sm:text-left">
            {d}
          </div>
        ))}
      </div>
        <motion.div
          className={cn('min-h-0 flex-1 overflow-y-auto laptop:flex laptop:flex-col', fill && 'flex flex-col')}
          key={month}
          custom={dir}
          variants={SLIDE}
          initial={byKey || !dir ? false : 'enter'}
          animate="center"
          transition={{ duration: reduce ? 0 : 0.2, ease: EASE }}
          onAnimationComplete={(def) => def === 'center' && settle()}
        >
          {loading ??
            weeks.map((week) => (
              <Week
                key={week[0].ymd}
                fill={fill}
                week={week}
                entries={entries}
                selectedYmd={selectedYmd}
                todayYmd={todayYmd}
                onSelectDay={onSelectDay}
                onOpenDay={onOpenDay}
                onOpenEntry={onOpenEntry}
              />
            ))}
        </motion.div>
    </div>
  );
}
