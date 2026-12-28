import { CalendarDays, ChartGantt, ChevronLeft, ChevronRight, Repeat } from 'lucide-react';
import { cn } from '@/lib/utils';
import { Button } from '@/components/ui/button';
import { Switch } from '@/components/ui/switch';
import TabGroup from '@/components/ui/TabGroup';
import { manilaTime } from '@/lib/manilaDate.js';
import { describeSeries } from '@/utils/activitySeries.js';
import { ACTIVITY_TYPES, ENTRY_KINDS, LAYERS, activityTypeOf, kindOf, layerLabel, styleOf } from './entryKinds.jsx';
import { formatEntryTime } from './entryFormat.js';
import { initials } from './entrySpan.js';

// Small parts both Calendar layouts share; each layout owns its own grid.

const LAYOUT_SWITCH = [
  { value: 'calendar', label: 'Month', icon: CalendarDays },
  { value: 'gantt', label: 'Gantt', icon: ChartGantt },
];

/** Month | Gantt. */
export function LayoutSwitch({ layout, onChange }) {
  return <TabGroup label="Layout" tabs={LAYOUT_SWITCH} activeTab={layout} onChange={onChange} />;
}

const LAYER_DOT = { meetings: 'bg-teal-9', timeOff: 'bg-green-9', overtime: 'bg-violet-9', sorDates: 'bg-orange-9', dueDates: 'bg-cyan-9', arrivals: 'bg-crimson-9' };

/** Layer toggles that double as the legend; each shows how many entries it holds in the loaded range. */
export function LayerToggles({ layers, toggleLayer, all, offered = LAYERS }) {
  const counts = {};
  for (const e of all ?? []) {
    const layer = kindOf(e.kind)?.layer;
    if (layer) counts[layer] = (counts[layer] ?? 0) + 1;
  }
  return (
    <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label="Layers">
      {offered.map(({ key, label }) => {
        const on = layers[key];
        return (
          <Button
            key={key}
            variant="ghost"
            aria-pressed={on}
            onClick={() => toggleLayer(key)}
            className={cn(
              'gap-2 rounded-full border border-border px-3 font-semibold',
              on ? 'bg-card text-foreground' : 'text-muted-foreground opacity-70',
            )}
          >
            {key === 'timeOff' && on ? (
              <span className="flex -space-x-0.5" aria-hidden>
                {['bg-green-9', 'bg-blue-9', 'bg-pink-9'].map((c) => (
                  <span key={c} className={cn('size-2 rounded-full ring-1 ring-card', c)} />
                ))}
              </span>
            ) : (
              <span className={cn('size-2 rounded-full', on ? LAYER_DOT[key] : 'bg-mauve-7')} aria-hidden />
            )}
            {layerLabel({ key, label })}
            <span className="text-xs tabular-nums text-muted-foreground" aria-hidden>
              {counts[key] ?? 0}
            </span>
          </Button>
        );
      })}
    </div>
  );
}

/** Due Dates of Group Tasks the viewer can open but is not on (#1840), for viewers who have some. */
export function RestSwitch({ showRest, setShowRest }) {
  return (
    <div className="flex items-center justify-between gap-3 rounded-md px-1.5 py-1 text-sm font-medium">
      <span aria-hidden>Show Group Tasks I am not on</span>
      <Switch checked={showRest} onCheckedChange={setShowRest} aria-label="Show Group Tasks I am not on" />
    </div>
  );
}

/** The pending switch, for viewers who may see pending entries. */
export function PendingSwitch({ showPending, setShowPending }) {
  return (
    <div className="flex items-center justify-between gap-3 rounded-md px-1.5 py-1 text-sm font-medium">
      <span aria-hidden>Show pending</span>
      <Switch checked={showPending} onCheckedChange={setShowPending} aria-label="Show pending" />
    </div>
  );
}

export function NavArrows({ onPrev, onNext, onToday, unit }) {
  return (
    <div className="flex items-center gap-1">
      <Button variant="outline" size="icon-sm" onClick={onPrev} aria-label={`Previous ${unit}`}>
        <ChevronLeft size={14} />
      </Button>
      <Button variant="outline" size="icon-sm" onClick={onNext} aria-label={`Next ${unit}`}>
        <ChevronRight size={14} />
      </Button>
      <Button variant="ghost" size="sm" onClick={onToday}>
        Today
      </Button>
    </div>
  );
}

/** Initials in a round chip. */
export function Face({ person, className }) {
  return (
    <span
      title={person?.name}
      aria-hidden
      className={cn(
        'inline-flex size-7 shrink-0 items-center justify-center rounded-full bg-mauve-4 text-[10px] font-bold text-mauve-11 ring-2 ring-background',
        className,
      )}
    >
      {initials(person?.name)}
    </span>
  );
}

/** Coloured marker for an entry kind; pass the entry too and an Activity shows its type's colour. */
export function KindDot({ kind, entry = null, className }) {
  const dot = (entry ? styleOf(entry) : kindOf(kind))?.dot ?? 'bg-mauve-8';
  return <span aria-hidden className={cn('size-2 shrink-0 rounded-full', dot, className)} />;
}

/**
 * The small repeat mark on an Activity that is a date of a series (#1584, story 18). It says "Repeats" and the rule in
 * words ("Repeats: Every Monday until 30 Mar 2027") for a screen reader and as a tooltip; it draws nothing for any other entry.
 */
export function SeriesMark({ entry, className }) {
  const series = entry?.details?.series;
  if (!series) return null;
  const rule = describeSeries(series);
  const text = rule ? `Repeats: ${rule}` : 'Repeats';
  return <Repeat role="img" aria-label={text} size={11} className={cn('shrink-0 text-muted-foreground', className)} data-testid="series-mark"><title>{text}</title></Repeat>;
}

/**
 * Filter by Activity type, beside the layer toggles. Nothing picked shows every
 * type; picking some hides the rest. Time Off and Overtime are never touched.
 * Counts are the Activities of that type in the loaded range.
 */
export function ActivityTypeFilter({ selected, onToggle, onClear, all }) {
  const counts = {};
  for (const e of all ?? []) if (e.kind === 'MEETING') counts[activityTypeOf(e)] = (counts[activityTypeOf(e)] ?? 0) + 1;
  return (
    <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label="Activity type">
      {Object.entries(ACTIVITY_TYPES).map(([key, def]) => {
        const on = selected.includes(key);
        return (
          <Button
            key={key}
            variant="ghost"
            aria-pressed={on}
            onClick={() => onToggle(key)}
            className={cn(
              'gap-2 rounded-full border border-border px-3 font-semibold',
              on ? 'bg-card text-foreground' : 'text-muted-foreground',
              selected.length > 0 && !on && 'opacity-70',
            )}
          >
            <span className={cn('size-2 rounded-full', def.dot)} aria-hidden />
            {def.label}
            <span className="text-xs tabular-nums text-muted-foreground" aria-hidden>
              {counts[key] ?? 0}
            </span>
          </Button>
        );
      })}
      {selected.length > 0 && (
        <Button variant="ghost" size="sm" onClick={onClear}>
          Clear
        </Button>
      )}
    </div>
  );
}

/** The colour key under each layout; `offered` is the layers the view has. */
export function KindKey({ offered = LAYERS }) {
  return (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-2 text-xs text-muted-foreground" aria-label="Colour key">
      {Object.entries(ACTIVITY_TYPES).map(([type, def]) => (
        <span key={type} className="flex items-center gap-1.5">
          <span aria-hidden className={cn('size-2 shrink-0 rounded-full', def.dot)} />
          {def.label}
        </span>
      ))}
      {Object.entries(ENTRY_KINDS)
        .filter(([kind, def]) => kind !== 'MEETING' && offered.some((layer) => layer.key === def.layer))
        .map(([kind, def]) => (
          <span key={kind} className="flex items-center gap-1.5">
            <KindDot kind={kind} />
            {def.label}
          </span>
        ))}
      <span className="flex items-center gap-1.5">
        <span className="h-3 w-5 rounded border border-dashed border-mauve-9" />
        Pending
      </span>
    </div>
  );
}

const DAY_START = 8 * 60;
const DAY_END = 19 * 60;
const toMin = (iso) => {
  const [h, m] = manilaTime(iso).split(':');
  return Number(h) * 60 + Number(m);
};
const pct = (min) => `${((Math.min(Math.max(min, DAY_START), DAY_END) - DAY_START) / (DAY_END - DAY_START)) * 100}%`;
const hh = (min) => `${String(Math.floor(min / 60)).padStart(2, '0')}:00`;

/**
 * One Venue's day as a track from 8 AM to 7 PM. Meetings are blocks; when
 * `onPickSlot` is given, a click on free track asks for that hour.
 */
export function VenueStrip({ venue, meetings, ymd, onOpen, onPickSlot }) {
  const pick = (e) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const ratio = rect.width ? (e.clientX - rect.left) / rect.width : 0;
    const min = DAY_START + Math.floor((ratio * (DAY_END - DAY_START)) / 60) * 60;
    onPickSlot({ venueId: venue.id, date: ymd, start: hh(min), end: hh(Math.min(min + 60, 23 * 60)) });
  };
  return (
    <div className="relative min-w-0" data-testid={`venue-strip-${venue.name}`}>
      {onPickSlot ? (
        <Button
          variant="ghost"
          onClick={pick}
          aria-label={`Request ${venue.name} on ${ymd}`}
          className="block h-8 w-full rounded-md bg-mauve-3 p-0 hover:bg-mauve-4"
        />
      ) : (
        <div className="h-8 w-full rounded-md bg-mauve-3" />
      )}
      <div className="pointer-events-none absolute inset-x-0 top-0 flex h-8 justify-between px-px">
        {Array.from({ length: 12 }, (_, i) => (
          <span key={i} className="h-full w-px bg-mauve-5 first:opacity-0 last:opacity-0" />
        ))}
      </div>
      {meetings.map((m) => {
        const start = toMin(m.starts_at);
        const end = toMin(m.ends_at);
        const pending = m.status === 'PENDING';
        return (
          <Button
            key={m.id}
            variant="ghost"
            onClick={() => onOpen(m)}
            title={`${m.title} · ${formatEntryTime(m)}${pending ? ' (pending)' : ''}`}
            aria-label={`${m.title}, ${formatEntryTime(m)}`}
            className={cn(
              'absolute top-0 h-8 rounded-md p-0',
              pending ? 'border border-dashed border-teal-8 bg-teal-3 hover:bg-teal-4' : 'bg-teal-9 hover:bg-teal-10',
            )}
            style={{ left: pct(start), width: `calc(${pct(end)} - ${pct(start)})` }}
          />
        );
      })}
    </div>
  );
}
