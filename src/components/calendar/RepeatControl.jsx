import { Repeat } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { FieldBox } from '@/components/ui/FieldBox';
import { SelectField } from '@/components/ui/SelectField';
import { WEEKDAYS, dateWords, describeRule, isoWeekday } from '@/utils/activitySeries.js';
import { formatDayLabel } from './activityDays.js';

const MODES = [
  { value: 'NONE', label: 'Does not repeat' },
  { value: 'DAILY', label: 'Every day' },
  { value: 'WEEKLY', label: 'Every week' },
  { value: 'MONTHLY', label: 'Every month on the same day number' },
  { value: 'CUSTOM', label: 'Custom' },
];
const UNITS = [
  { value: 'day', label: 'days' },
  { value: 'week', label: 'weeks' },
  { value: 'month', label: 'months' },
];
const ENDS = [
  { value: 'after', label: 'After a number of times' },
  { value: 'on', label: 'On a date' },
];

/** Week days to pick, as one row of small toggles. */
function WeekdayPicker({ value, onChange }) {
  const toggle = (day) => onChange(value.includes(day) ? value.filter((d) => d !== day) : [...value, day].sort((a, b) => a - b));
  return (
    <div className="flex flex-wrap gap-1.5" role="group" aria-label="Repeat on">
      {WEEKDAYS.map((w) => (
        <Button
          key={w.value}
          type="button"
          size="xs"
          variant={value.includes(w.value) ? 'default' : 'outline'}
          aria-pressed={value.includes(w.value)}
          aria-label={w.long}
          onClick={() => toggle(w.value)}
        >
          {w.short}
        </Button>
      ))}
    </div>
  );
}

/**
 * The dates a series will create, one line each (#1592). `renderDate(date)` adds a control to the end of a line:
 * later tickets use it for "Skip this date" and a Venue for one date, so the list stays one component.
 * `dates` are { date: 'YYYY-MM-DD', ... }; extra keys are passed to `renderDate` untouched.
 */
export function SeriesDatesList({ dates, timeText, renderDate }) {
  return (
    // Full height: the form already scrolls, so a second scroll area inside it would hide dates (#1679).
    <ul className="flex flex-col divide-y divide-border rounded-md border border-border text-xs" data-testid="series-dates">
      {dates.map((d, i) => (
        <li key={d.date} className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 px-2.5 py-1.5">
          <span className="w-5 shrink-0 text-right tabular-nums text-muted-foreground">{i + 1}</span>
          <span className="font-semibold">{formatDayLabel(d.date)}</span>
          <span className="text-muted-foreground">{timeText}</span>
          {renderDate?.(d)}
        </li>
      ))}
    </ul>
  );
}

/**
 * The Repeat control of the Activity form (#1592): how often, on which week days, where it ends, and the dates
 * that makes. It holds no rule of its own; `value` is the form's `repeat` (activitySeries.js INITIAL_REPEAT) and
 * `onChange` takes the new one. `startDate` is the form's date, `series` the result of `seriesDates`, `skipped` the dates left out and `notice` what still blocks sending while the list shows (#1597), `problem`
 * what stops it from being sent, `timeText` the line shown beside each date.
 * `gridFrom` (#1670) is the date the series' rhythm falls on in "this and the following" (seriesScope.js `rhythmFrom`):
 * the summary takes its day number and week days from it, as the date list does, not from a date moved on its own.
 */
export default function RepeatControl({ value, onChange, startDate, gridFrom = null, series, rule, problem, timeText, latest, renderDate, skipped = [], notice = null }) {
  const set = (patch) => onChange({ ...value, ...patch });
  const setMode = (mode) => {
    // A weekly rule starts on the first date's week day; the person can add more.
    const needsDays = mode === 'WEEKLY' || (mode === 'CUSTOM' && value.unit === 'week');
    set({ mode, weekdays: needsDays && value.weekdays.length === 0 ? [isoWeekday(startDate)] : value.weekdays });
  };
  const setUnit = (unit) => set({ unit, weekdays: unit === 'week' && value.weekdays.length === 0 ? [isoWeekday(startDate)] : value.weekdays });
  const repeats = value.mode !== 'NONE';
  const weekly = value.mode === 'WEEKLY' || (value.mode === 'CUSTOM' && value.unit === 'week');
  const dates = series?.dates ?? [];
  const kept = dates.filter((d) => !skipped.includes(d));

  return (
    <div className="flex flex-col gap-3 sm:col-span-2" data-testid="repeat-control">
      <div className={repeats ? 'grid grid-cols-1 gap-4 sm:grid-cols-2' : ''}>
        <div>
          <FieldBox label="Repeat" className="mb-1.5 block" />
          <SelectField value={value.mode} onChange={setMode} options={MODES} className="w-full" />
        </div>
        {repeats && (
          <div>
            <FieldBox label="Ends" required className="mb-1.5 block" />
            <div className="flex gap-2">
              <SelectField value={value.endKind} onChange={(endKind) => set({ endKind })} options={ENDS} className="w-full min-w-0 flex-1" />
              {value.endKind === 'on' ? (
                <Input
                  type="date"
                  aria-label="Last date"
                  value={value.endDate}
                  min={startDate || undefined}
                  max={latest}
                  onChange={(e) => set({ endDate: e.target.value })}
                  containerClassName="min-w-0 flex-1"
                />
              ) : (
                <Input
                  type="number"
                  inputMode="numeric"
                  aria-label="Number of times"
                  min={1}
                  max={400}
                  value={value.endCount}
                  onChange={(e) => set({ endCount: e.target.value })}
                  containerClassName="w-24 shrink-0"
                />
              )}
            </div>
          </div>
        )}
      </div>

      {value.mode === 'CUSTOM' && (
        <div data-testid="repeat-every">
          <FieldBox label="Every" className="mb-1.5 block" />
          <div className="flex flex-wrap items-center gap-2">
            <Input
              type="number"
              inputMode="numeric"
              aria-label="Repeat every"
              min={1}
              max={99}
              value={value.every}
              onChange={(e) => set({ every: e.target.value })}
              containerClassName="w-20"
            />
            {/* The same height as the number box beside it. */}
            <SelectField value={value.unit} onChange={setUnit} options={UNITS} className="w-32 data-[size=default]:h-10" />
          </div>
        </div>
      )}

      {weekly && (
        <div>
          <FieldBox label="On" required className="mb-1.5 block" />
          <WeekdayPicker value={value.weekdays} onChange={(weekdays) => set({ weekdays })} />
        </div>
      )}

      {repeats && (
        <div data-testid="series-summary">
          <p className="mb-1.5 flex items-center gap-1.5 text-xs text-muted-foreground">
            <Repeat size={12} aria-hidden="true" />
            <span>
              {describeRule(rule, gridFrom ?? startDate)}
              {kept.length > 0 && ` · ${kept.length} ${kept.length === 1 ? 'date' : 'dates'}, ${dateWords(kept[0])}${kept.length > 1 ? ` to ${dateWords(kept[kept.length - 1])}` : ''}`}
              {skipped.length > 0 && ` (${skipped.length} skipped)`}
            </span>
          </p>
          {problem ? (
            <p className="text-xs text-destructive" data-testid="problem-repeat">{problem}</p>
          ) : (
            <>
              <SeriesDatesList dates={dates.map((date) => ({ date }))} timeText={timeText} renderDate={renderDate} />
              {notice && <p className="mt-1 text-xs text-destructive" data-testid="problem-booked">{notice}</p>}
              {series?.capped && (
                <p className="mt-1 text-xs text-muted-foreground" data-testid="series-capped">
                  A series stops at one year ahead ({dateWords(latest)}), so it ends there.
                </p>
              )}
            </>
          )}
        </div>
      )}
    </div>
  );
}
