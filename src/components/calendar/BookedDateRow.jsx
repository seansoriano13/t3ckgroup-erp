import { Button } from '@/components/ui/button';
import { SelectField } from '@/components/ui/SelectField';
import { manilaTime } from '@/lib/manilaDate.js';

/**
 * What one date of a series shows beside it (#1597): the Activity that holds the Venue, and the two ways out,
 * "Skip this date" or another Venue for that date only. It is the `renderDate` of RepeatControl's list, one
 * line a date, so the list stays one component (the form uses it now, "This and the following" in #1602).
 *
 * `booked` is useBookedDates' Map, `choices` is bookedDates.js' { skipped, venues } and `venues` the Venues to offer.
 * A date moved to another Venue that is booked too shows the same
 * line again, so it is checked like any other.
 */
export default function BookedDateRow({ date, booked, choices, venues, onSkip, onVenue }) {
  const row = booked.get(date);
  const skipped = choices.skipped.includes(date);
  const own = choices.venues[date];
  const ownName = own ? venues.find((v) => v.id === own)?.name : null;

  if (skipped) {
    return (
      <span className="ml-auto flex items-center gap-2" data-testid={`skipped-${date}`}>
        <span className="text-muted-foreground">Skipped</span>
        <Button type="button" size="xs" variant="ghost" onClick={() => onSkip(date, false)}>Add back</Button>
      </span>
    );
  }

  if (!row) {
    return own ? (
      <span className="ml-auto flex items-center gap-2" data-testid={`moved-${date}`}>
        <span className="text-muted-foreground">At {ownName ?? 'another Venue'}</span>
        <Button type="button" size="xs" variant="ghost" onClick={() => onVenue(date, '')}>Use the same Venue</Button>
      </span>
    ) : null;
  }

  const { holder } = row;
  return (
    <span className="flex min-w-0 flex-1 flex-wrap items-center gap-x-2 gap-y-1" data-testid={`booked-${date}`}>
      <span className="min-w-0 flex-1 truncate text-destructive" title={`${holder.venueName} ${manilaTime(holder.startsAt)} to ${manilaTime(holder.endsAt)}`}>
        {own ? `${ownName} is booked` : 'Booked'}: {holder.purpose} ({holder.applicantName})
      </span>
      <Button type="button" size="xs" variant="outline" onClick={() => onSkip(date, true)}>Skip this date</Button>
      <SelectField
        value={own || null}
        onChange={(id) => onVenue(date, id)}
        options={venues.filter((v) => v.id !== row.venueId).map((v) => ({ value: v.id, label: v.name }))}
        placeholder="Another Venue"
        size="sm"
        className="w-40"
        aria-label={`Another Venue for ${date}`}
      />
      {own && <Button type="button" size="xs" variant="ghost" onClick={() => onVenue(date, '')}>Use the same Venue</Button>}
    </span>
  );
}
