import { format } from 'date-fns';
import { CalendarPlus } from 'lucide-react';
import { cn } from '@/lib/utils';
import { Button } from '@/components/ui/button';
import { parseManilaDate } from '@/lib/manilaDate.js';
import { MEETING_STATUS_LABEL } from '@/services/meetingRequestService';
import { styleOf } from './entryKinds.jsx';
import { isOut, time12 } from './entrySpan.js';
import { Face, KindDot, SeriesMark, VenueStrip } from './calendarParts.jsx';
import { sorDateName } from './entryFormat.js';
import { dueLineText, dueTextClass, isDueDate, isOverdue, taskStatusLabel } from './dueDate.js';

// The hour marks under each room's strip (8 AM to 7 PM).
const STRIP_RULER = ['8a', '10a', '12p', '2p', '4p', '6p'];

function RailSection({ title, count, children }) {
  return (
    <section className="flex flex-col gap-2.5" aria-label={title}>
      <h3 className="flex items-baseline justify-between text-label font-bold uppercase tracking-wider text-muted-foreground">
        {title}
        <span className="text-sm tabular-nums">{count}</span>
      </h3>
      {children}
    </section>
  );
}

const TodayMark = () => <span className="rounded-full bg-mauve-12 px-2.5 py-0.5 text-xs font-bold text-mauve-1">Today</span>;

const byStart = (a, b) => String(a.starts_at).localeCompare(String(b.starts_at));

/**
 * The selected day beside the month: who is out, each room's day as a strip
 * (click a free spot to request it), overtime, and any SOR dates and Due Dates. Sections follow the layer
 * toggles, so a filtered Calendar (no Meetings) shows no rooms.
 *
 *   onPickSlot  when given, "Book a room" and the strips open the request form
 */
export default function DayRail({ ymd, entries, layers, venues, todayYmd, onOpenEntry, onPickSlot = null, framed = true }) {
  const date = parseManilaDate(ymd);
  const day = entries.filter((e) => e.manila_date === ymd);
  const out = day.filter(isOut);
  const meetings = day.filter((e) => e.kind === 'MEETING').sort(byStart);
  // Admin Tasks, Operations Tasks, Events and Online Meetings have no Venue, so no room strip.
  const unplaced = meetings.filter((m) => !m.venue);
  const overtime = day.filter((e) => e.kind === 'OVERTIME').sort(byStart);
  const sorDates = day.filter((e) => e.kind === 'SOR_DATE');
  const holidays = day.filter((e) => e.kind === 'HOLIDAY');
  const dueDates = day.filter(isDueDate);
  const arrivals = day.filter((e) => e.kind === 'IPAS_ARRIVAL');

  return (
    <div
      className={cn('flex flex-col gap-6', framed ? 'max-h-[calc(100dvh-2rem)] overflow-y-auto rounded-2xl border border-mauve-5 bg-card p-5' : 'p-4')}
      data-testid="day-rail"
      aria-live="polite"
    >
      <header className="flex items-start justify-between gap-3">
        {/* Unframed, the rail sits in a panel whose title already names the day, so it shows the date only once. */}
        <div>
          {framed ? (
            <>
              <p className="flex items-center gap-2 text-sm font-semibold text-muted-foreground">
                {format(date, 'EEEE')}
                {ymd === todayYmd && <TodayMark />}
              </p>
              <h2 className="text-xl font-black tracking-tight">{format(date, 'MMMM d')}</h2>
            </>
          ) : (
            ymd === todayYmd && <TodayMark />
          )}
        </div>
        {onPickSlot && layers.meetings && (
          <Button variant="outline" onClick={() => onPickSlot({ date: ymd })}>
            <CalendarPlus size={16} />
            Book a room
          </Button>
        )}
      </header>

      {/* A holiday comes first: it explains why the day is quiet. */}
      {layers.holidays !== false && holidays.length > 0 && (
        <RailSection title="Holiday" count={holidays.length}>
          {holidays.map((e) => (
            <Button key={e.id} variant="ghost" onClick={() => onOpenEntry(e)} title={e.title} className="h-auto justify-start gap-3 px-2 py-1.5 text-left">
              <KindDot kind="HOLIDAY" />
              <span className="min-w-0 flex-1 truncate text-sm font-medium">{e.title}</span>
            </Button>
          ))}
        </RailSection>
      )}

      {/* Only on a day that has one, and first, so a date to collect on is not below the rooms. */}
      {layers.sorDates && sorDates.length > 0 && (
        <RailSection title="SOR dates" count={sorDates.length}>
          {sorDates.map((e) => (
            <Button key={e.id} variant="ghost" onClick={() => onOpenEntry(e)} title={e.title} className="h-auto justify-start gap-3 px-2 py-1.5 text-left">
              <KindDot kind="SOR_DATE" />
              <span className="min-w-0 flex-1">
                <span className="block truncate text-sm font-medium">{sorDateName(e)}</span>
                {/* The label sits on its own line, so a long project name never hides which date this is. */}
                <span className="block truncate text-xs text-muted-foreground">
                  {[e.details?.field_label, e.details?.sales_reference].filter(Boolean).join(' · ')}
                </span>
              </span>
            </Button>
          ))}
        </RailSection>
      )}

      {layers.arrivals && arrivals.length > 0 && (
        <RailSection title="Arrivals" count={arrivals.length}>
          {arrivals.map((e) => (
            <Button key={e.id} variant="ghost" onClick={() => onOpenEntry(e)} title={e.title} className="h-auto justify-start gap-3 px-2 py-1.5 text-left">
              <KindDot kind="IPAS_ARRIVAL" />
              <span className="min-w-0 flex-1 truncate text-sm font-medium">{e.title}</span>
            </Button>
          ))}
        </RailSection>
      )}

      {layers.dueDates && dueDates.length > 0 && (
        <RailSection title="Due Dates" count={dueDates.length}>
          {dueDates.map((e) => (
            <Button key={e.id} variant="ghost" onClick={() => onOpenEntry(e)} title={dueLineText(e)} className="h-auto justify-start gap-3 px-2 py-1.5 text-left">
              <KindDot kind={e.kind} entry={e} />
              <span className="min-w-0 flex-1">
                <span className={cn('block truncate text-sm font-medium', dueTextClass(e))}>{e.title}</span>
                <span className={cn('block truncate text-xs text-muted-foreground', dueTextClass(e))}>
                  {[isOverdue(e) ? 'Overdue' : 'Due', taskStatusLabel(e)].join(' · ')}
                </span>
              </span>
            </Button>
          ))}
        </RailSection>
      )}

      {layers.timeOff && (
        <RailSection title="Out of office" count={out.length}>
          {out.length === 0 ? (
            <p className="text-sm text-muted-foreground">Everyone is in.</p>
          ) : (
            <ul className="flex flex-col">
              {out.map((e) => (
                <li key={`${e.kind}-${e.id}`}>
                  <Button variant="ghost" onClick={() => onOpenEntry(e)} className="h-auto w-full justify-start gap-3 px-2 py-2">
                    <Face person={e.employee} />
                    <span className="min-w-0 flex-1 text-left">
                      <span className="block truncate text-sm font-semibold">{e.employee?.name}</span>
                      <span className="block truncate text-xs text-muted-foreground">{e.employee?.department}</span>
                    </span>
                    <span
                      className={cn(
                        'shrink-0 rounded-full border px-2.5 py-0.5 text-xs font-bold',
                        styleOf(e).chip,
                        e.status === 'PENDING' && 'border-dashed',
                      )}
                    >
                      {styleOf(e).label}
                      {e.kind === 'UNDERTIME' && ` from ${time12(e.starts_at)}`}
                      {e.status === 'PENDING' && ' · pending'}
                    </span>
                  </Button>
                </li>
              ))}
            </ul>
          )}
        </RailSection>
      )}

      {layers.meetings && (
        <RailSection title="Rooms" count={meetings.filter((m) => m.venue).length}>
          {venues.length === 0 ? (
            <p className="text-sm text-muted-foreground">
              {meetings.length ? `${meetings.length} meetings, no rooms set up.` : 'No rooms set up.'}
            </p>
          ) : (
            <div className="flex flex-col gap-5">
              {venues.map((v) => {
                const here = meetings.filter((m) => m.venue === v.name);
                return (
                  <div key={v.id} className="flex flex-col gap-2">
                    <span className="flex items-baseline justify-between text-sm font-semibold">
                      {v.name}
                      <span className="text-xs font-medium text-muted-foreground">{here.length ? `${here.length} booked` : 'Free all day'}</span>
                    </span>
                    <VenueStrip venue={v} meetings={here} ymd={ymd} onOpen={onOpenEntry} onPickSlot={onPickSlot} />
                    <div className="flex justify-between text-[11px] tabular-nums text-muted-foreground" aria-hidden>
                      {STRIP_RULER.map((r) => (
                        <span key={r}>{r}</span>
                      ))}
                    </div>
                    {here.map((m) => (
                      <Button key={m.id} variant="ghost" onClick={() => onOpenEntry(m)} className="h-auto justify-start gap-3 px-2 py-1.5 text-left" data-testid="rail-room-row">
                        <span className="min-w-0 flex-1">
                          <span className={cn('block truncate text-sm font-medium', m.status === 'PENDING' && 'italic text-muted-foreground')}>
                            {m.title}
                          </span>
                          <span className="block text-xs tabular-nums text-muted-foreground" data-testid="rail-time">
                            {time12(m.starts_at)}–{time12(m.ends_at)}
                          </span>
                          {m.status === 'PENDING' && (
                            <span className="block text-xs text-amber-11">{MEETING_STATUS_LABEL[m.details?.stage] ?? 'Pending'}</span>
                          )}
                        </span>
                      </Button>
                    ))}
                  </div>
                );
              })}
            </div>
          )}
        </RailSection>
      )}

      {layers.meetings && (
        <RailSection title="No venue" count={unplaced.length}>
          {unplaced.length === 0 ? (
            <p className="text-sm text-muted-foreground">Nothing without a venue.</p>
          ) : (
            unplaced.map((m) => (
              <Button key={m.id} variant="ghost" onClick={() => onOpenEntry(m)} className="h-auto justify-start gap-3 px-2 py-1.5 text-left" data-testid="rail-unplaced-row">
                <KindDot kind="MEETING" entry={m} />
                {/* The title gets the row's full width; its type and time sit on the line under it, as on the phone agenda. */}
                <span className="min-w-0 flex-1">
                  <span className={cn('block truncate text-sm font-medium', m.status === 'PENDING' && 'italic text-muted-foreground')}>{m.title}</span>
                  <span className="block truncate text-xs text-muted-foreground">
                    {styleOf(m).label} ·{' '}
                    <span className="tabular-nums" data-testid="rail-time">
                      {time12(m.starts_at)}–{time12(m.ends_at)}
                    </span>
                  </span>
                </span>
                <SeriesMark entry={m} />
              </Button>
            ))
          )}
        </RailSection>
      )}

      {layers.overtime && (
        <RailSection title="Overtime" count={overtime.length}>
          {overtime.length === 0 ? (
            <p className="text-sm text-muted-foreground">No overtime filed.</p>
          ) : (
            overtime.map((e) => (
              <Button key={e.id} variant="ghost" onClick={() => onOpenEntry(e)} className="h-auto justify-start gap-3 px-2 py-1.5">
                <KindDot kind="OVERTIME" />
                <span className={cn('flex-1 truncate text-left text-sm font-medium', e.status === 'PENDING' && 'italic text-muted-foreground')}>
                  {e.employee?.name}
                </span>
                <span className="text-xs tabular-nums text-muted-foreground">
                  {time12(e.starts_at)}–{time12(e.ends_at)}
                </span>
              </Button>
            ))
          )}
        </RailSection>
      )}
    </div>
  );
}
