import { useMemo } from 'react';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { meetingRequestService } from '@/services/meetingRequestService';
import { bookedByDate, bookingItems, unresolvedCount } from '@/utils/bookedDates.js';
import { manilaInstant } from './meetingDraft.js';

/**
 * The booked dates of a series (#1597), read in ONE call for the whole list. It asks again when the Venue, the time,
 * the dates or a date's own Venue change, and not when a date is only skipped. Nothing is asked without a Venue
 * (Online Meetings and types without one), so no list shows.
 *
 * `excludeSeriesId` leaves one series' own dates out of the check: #1602 passes it when a series is being changed.
 * Returns `booked`, a Map of date to { date, venueId, holder }; `unresolved`, how many booked dates are neither
 * skipped nor moved; `checking`; and `failed` (the check could not be read: the database still decides on send).
 */
export function useBookedDates({ dates, start, end, formVenueId, choices, excludeSeriesId = null, enabled = true }) {
  const items = useMemo(
    () => (enabled ? bookingItems({ dates, start, end, formVenueId, choices, instant: manilaInstant }) : []),
    [enabled, dates, start, end, formVenueId, choices],
  );
  const { data, isFetching, isError } = useQuery({
    queryKey: ['activity-booked-dates', excludeSeriesId, items.map((i) => `${i.date}|${i.startsAt}|${i.endsAt}|${i.venueId}`)],
    queryFn: () => meetingRequestService.bookedDates({ items, excludeSeriesId }),
    enabled: items.length > 0,
    placeholderData: keepPreviousData,
    staleTime: 0,
    refetchOnWindowFocus: false,
    retry: false,
  });
  const booked = useMemo(
    () => (items.length ? bookedByDate({ rows: data, dates, choices, formVenueId }) : new Map()),
    [items, data, dates, choices, formVenueId],
  );
  return { booked, unresolved: unresolvedCount(booked, choices), checking: isFetching, failed: isError };
}
