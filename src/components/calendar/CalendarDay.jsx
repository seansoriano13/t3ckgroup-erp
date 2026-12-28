import { cn } from '@/lib/utils';
import { Button } from '@/components/ui/button';
import { MIN_BLOCK, placeDay } from '@/utils/calendarDay.js';
import { timeOptions } from '@/utils/activitySettings';
import { styleOf } from './entryKinds.jsx';
import { isOut, shortName, time12 } from './entrySpan.js';
import { Face, KindDot, SeriesMark } from './calendarParts.jsx';
import { StatusTag } from './ActivityStatus.jsx';
import { sorDateName } from './entryFormat.js';
import { dueTextClass, isDueDate, isOverdue, taskStatusLabel } from './dueDate.js';

/** One hour's height on the grid. */
const HOUR = '3.5rem';
const tall = (minutes) => `calc(${minutes / 60} * ${HOUR})`;

const pad = (n) => String(n).padStart(2, '0');
const hourName = (h) => `${((h + 11) % 12) + 1} ${h % 24 < 12 ? 'AM' : 'PM'}`;
const clock = (iso) => (Number.isNaN(Date.parse(iso)) ? '' : time12(iso));
/** "9a–10:30a", "All day", or nothing when the entry has no usable time. */
const span = (e) => (e.all_day ? 'All day' : [clock(e.starts_at), clock(e.ends_at)].filter(Boolean).join('–'));
const isPending = (e) => e.status === 'PENDING';
const byStart = (a, b) => String(a.starts_at).localeCompare(String(b.starts_at));

function Row({ title, children }) {
  return (
    <section aria-label={title} className="grid gap-1 px-3 py-2 sm:grid-cols-[8rem_minmax(0,1fr)] sm:gap-3">
      <h3 className="pt-1.5 text-label font-bold uppercase tracking-wider text-muted-foreground">{title}</h3>
      <ul className="flex min-w-0 flex-wrap gap-1.5">{children}</ul>
    </section>
  );
}

function Chip({ entry, onOpen, children }) {
  return (
    <li className="min-w-0 max-w-full">
      <Button
        variant="ghost"
        onClick={() => onOpen(entry)}
        data-pending={isPending(entry) || undefined}
        className={cn(
          'h-auto min-h-8 max-w-full justify-start gap-2 whitespace-normal rounded-lg border border-mauve-5 px-2 py-1 text-left text-sm font-medium',
          isPending(entry) && 'border-dashed border-mauve-9 italic text-muted-foreground',
        )}
      >
        {children}
        {isPending(entry) && <span className="text-xs">pending</span>}
      </Button>
    </li>
  );
}

function Block({ block, startHour, onOpen }) {
  const { entry, startMin, endMin, lane, lanes, continuesBefore, continuesAfter } = block;
  const minutes = Math.max(endMin - startMin, MIN_BLOCK);
  const def = styleOf(entry);
  const who = entry.employee?.name;
  const label = [entry.title, span(entry), who, isPending(entry) && 'pending'].filter(Boolean).join(', ');
  return (
    <Button
      variant="ghost"
      onClick={() => onOpen(entry)}
      title={label}
      aria-label={label}
      data-testid="day-block"
      data-pending={isPending(entry) || undefined}
      data-lane={`${lane + 1}/${lanes}`}
      className={cn(
        'absolute z-10 h-auto min-w-0 flex-col items-stretch justify-start gap-0 overflow-hidden whitespace-normal rounded-md border px-1.5 py-0.5 text-left text-xs',
        def?.chip,
        isPending(entry) && 'border-dashed italic',
        continuesBefore && 'rounded-t-none border-t-0',
        continuesAfter && 'rounded-b-none border-b-0',
      )}
      style={{ top: tall(startMin - startHour * 60), height: tall(minutes), left: `${(lane / lanes) * 100}%`, width: `${100 / lanes}%` }}
    >
      <span className="flex min-w-0 items-center gap-1 font-semibold">
        <span className="min-w-0 truncate">{entry.title}</span>
        <SeriesMark entry={entry} />
      </span>
      {minutes >= 45 && (
        <span className="truncate tabular-nums">{[span(entry), who && shortName(who), isPending(entry) && 'pending'].filter(Boolean).join(' · ')}</span>
      )}
      {minutes >= 75 && <StatusTag status={entry.details?.activity_status} className="max-w-full self-start" />}
    </Button>
  );
}

/** The hours, a column for each room and one for "No room". */
function Hours({ day, hiddenIn, ymd, venues, onOpenEntry, onPickSlot, fill }) {
  const { startHour, endHour, columns } = day;
  const hours = Array.from({ length: endHour - startHour }, (_, i) => startHour + i);
  // Only times the Activity form lists can be filled in.
  const times = new Set(timeOptions().map((o) => o.value));
  return (
    <div
      className={cn('overflow-auto rounded-xl border border-mauve-5 bg-background', fill ? 'min-h-64 flex-1' : 'max-h-[max(26rem,calc(100dvh-12rem))]')}
      role="group"
      aria-label="Hours"
    >
      {/* A column with entries side by side is wider, so each can still be read. */}
      <div
        className="grid min-w-full"
        style={{ gridTemplateColumns: `3.75rem ${columns.map((c) => `minmax(max(10rem, ${Math.max(0, ...c.blocks.map((b) => b.lanes)) * 7}rem), 1fr)`).join(' ')}` }}>
        <div className="sticky left-0 top-0 z-30 border-b border-mauve-5 bg-mauve-2" />
        {columns.map(({ room, blocks }) => (
          <div key={room ?? ''} className="sticky top-0 z-20 min-w-0 border-b border-l border-mauve-5 bg-mauve-2 px-2 py-1.5">
            <p className="truncate text-sm font-semibold" title={room ?? 'No room'}>
              {room ?? 'No room'}
            </p>
            <p className="truncate text-xs text-muted-foreground">{blocks.length ? `${blocks.length} booked` : hiddenIn.has(room) ? 'Booked, hidden by your filters' : room ? 'Free all day' : 'Nothing'}</p>
          </div>
        ))}

        <div className="sticky left-0 z-20 bg-background" aria-hidden>
          {hours.map((h) => (
            <div key={h} className="border-b border-mauve-4 pr-1.5 pt-0.5 text-right text-[11px] tabular-nums text-muted-foreground" style={{ height: HOUR }}>
              {hourName(h)}
            </div>
          ))}
        </div>
        {columns.map(({ room, listed, blocks }) => {
          const venue = listed ? venues.find((v) => v.name === room) : null;
          return (
            <div key={room ?? ''} role="region" aria-label={room ?? 'No room'} className="relative min-w-0 border-l border-mauve-5">
              {hours.map((h) => {
                const start = `${pad(h)}:00`;
                const end = `${pad(h + 1)}:00`;
                return venue && onPickSlot && times.has(start) && times.has(end) ? (
                  <Button
                    key={h}
                    variant="ghost"
                    onClick={() => onPickSlot({ venueId: venue.id, date: ymd, start, end })}
                    aria-label={`Book ${room} at ${hourName(h)}`}
                    className="flex w-full rounded-none border-0 border-b border-mauve-4 p-0 hover:bg-mauve-3 focus-visible:z-20"
                    style={{ height: HOUR }}
                  />
                ) : (
                  <div key={h} className="border-b border-mauve-4" style={{ height: HOUR }} />
                );
              })}
              <div className="pointer-events-none absolute inset-0 *:pointer-events-auto">
                {blocks.map((block) => (
                  <Block key={`${block.entry.kind}-${block.entry.id}`} block={block} startHour={startHour} onOpen={onOpenEntry} />
                ))}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}

/**
 * One day of the Calendar as a full page: the holiday, SOR dates, Due Dates, Arrivals, who
 * is out and overtime above the hours, then the Activities by room. It draws the
 * entries it is given, so hidden kinds stay hidden. The hours are left out when
 * the Activities layer is off.
 *
 *   unfiltered  every entry the viewer may see, so a room is not called free when a filter hides its booking
 *   venues      the rooms, one column each
 *   onPickSlot  when given, an empty hour in a room opens the request form
 *   fill        stretch to the height the parent gives (full screen)
 */
export default function CalendarDay({ ymd, entries, unfiltered = entries, layers, venues, onOpenEntry, onPickSlot = null, fill = false }) {
  const here = entries.filter((e) => e.manila_date === ymd);
  const of = (kind) => here.filter((e) => e.kind === kind).sort(byStart);
  const holidays = of('HOLIDAY');
  const sorDates = of('SOR_DATE');
  const overtime = of('OVERTIME');
  const dueDates = here.filter(isDueDate);
  const arrivals = of('IPAS_ARRIVAL');
  const out = here.filter(isOut);
  const above = holidays.length + sorDates.length + overtime.length + dueDates.length + arrivals.length + out.length;

  const day = placeDay(entries.filter((e) => e.kind === 'MEETING'), ymd, venues.map((v) => v.name));
  const shown = new Set(entries.map((e) => e.id));
  const hiddenIn = new Set(unfiltered.filter((e) => e.kind === 'MEETING' && e.manila_date === ymd && !shown.has(e.id)).map((e) => e.venue || null));
  const booked = day.columns.reduce((n, c) => n + c.blocks.length, 0);
  const rooms = Boolean(layers.meetings);
  const empty = above === 0 && booked === 0;

  return (
    <div className={cn('flex min-w-0 flex-col gap-3', fill && 'min-h-0 flex-1')} data-testid="calendar-day">
      {empty && (
        <p className="text-sm text-muted-foreground" role="status">
          Nothing on the Calendar this day.
          {rooms && onPickSlot && venues.length > 0 && ' Click an empty hour to book a room.'}
        </p>
      )}
      {above > 0 && (
        <div className="max-h-[40vh] shrink-0 divide-y divide-mauve-5 overflow-y-auto rounded-xl border border-mauve-5 bg-card">
          {holidays.length > 0 && (
            <Row title="Holiday">
              {holidays.map((e) => (
                <Chip key={e.id} entry={e} onOpen={onOpenEntry}>
                  <KindDot kind="HOLIDAY" />
                  {e.title}
                </Chip>
              ))}
            </Row>
          )}
          {out.length > 0 && (
            <Row title="Out of office">
              {out.map((e) => (
                <Chip key={`${e.kind}-${e.id}`} entry={e} onOpen={onOpenEntry}>
                  <Face person={e.employee} className="size-6" />
                  <span className="min-w-0 truncate">{e.employee?.name}</span>
                  <span className={cn('rounded-full border px-2 text-xs font-bold', styleOf(e).chip)}>
                    {styleOf(e).label}
                    {e.kind === 'UNDERTIME' && clock(e.starts_at) && ` from ${clock(e.starts_at)}`}
                  </span>
                </Chip>
              ))}
            </Row>
          )}
          {arrivals.length > 0 && (
            <Row title="Arrivals">
              {arrivals.map((e) => (
                <Chip key={e.id} entry={e} onOpen={onOpenEntry}>
                  <KindDot kind="IPAS_ARRIVAL" />
                  {e.title}
                </Chip>
              ))}
            </Row>
          )}
          {dueDates.length > 0 && (
            <Row title="Due Dates">
              {dueDates.map((e) => (
                <Chip key={e.id} entry={e} onOpen={onOpenEntry}>
                  <KindDot kind={e.kind} entry={e} />
                  <span className={cn('min-w-0 truncate', dueTextClass(e))}>{e.title}</span>
                  <span className={cn('text-xs text-muted-foreground', dueTextClass(e))}>
                    {[isOverdue(e) ? 'Overdue' : 'Due', taskStatusLabel(e)].join(' · ')}
                  </span>
                </Chip>
              ))}
            </Row>
          )}
          {sorDates.length > 0 && (
            <Row title="SOR dates">
              {sorDates.map((e) => (
                <Chip key={e.id} entry={e} onOpen={onOpenEntry}>
                  <KindDot kind="SOR_DATE" />
                  <span className="min-w-0 truncate">{sorDateName(e)}</span>
                  <span className="text-xs text-muted-foreground">{[e.details?.field_label, e.details?.sales_reference].filter(Boolean).join(' · ')}</span>
                </Chip>
              ))}
            </Row>
          )}
          {overtime.length > 0 && (
            <Row title="Overtime">
              {overtime.map((e) => (
                <Chip key={e.id} entry={e} onOpen={onOpenEntry}>
                  <KindDot kind="OVERTIME" />
                  <span className="min-w-0 truncate">{e.employee?.name}</span>
                  <span className="text-xs tabular-nums text-muted-foreground">{span(e)}</span>
                </Chip>
              ))}
            </Row>
          )}
        </div>
      )}
      {rooms && <Hours day={day} hiddenIn={hiddenIn} ymd={ymd} venues={venues} onOpenEntry={onOpenEntry} onPickSlot={onPickSlot} fill={fill} />}
    </div>
  );
}
