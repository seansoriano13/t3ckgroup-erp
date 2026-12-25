import { SlideOverBody } from '@/components/ui/SlideOver';
import { DetailRow, DetailSection } from '@/components/ui/DetailParts';
import { HOLIDAY_KINDS } from '@/utils/holidays';
import { formatEntryDate } from './entryFormat.js';

/** A company holiday on the Calendar: its name, its day, what kind it is and, for a regional one, where. */
export default function HolidayDetail({ entry }) {
  const d = entry.details ?? {};
  return (
    <SlideOverBody>
      <DetailSection title="Holiday">
        <dl>
          <DetailRow label="Date">{formatEntryDate(entry)}</DetailRow>
          <DetailRow label="Holiday">{d.name || entry.title}</DetailRow>
          <DetailRow label="Kind">{HOLIDAY_KINDS[d.holiday_kind] ?? d.holiday_kind}</DetailRow>
          {d.region && <DetailRow label="Where">{d.region} only</DetailRow>}
        </dl>
      </DetailSection>
    </SlideOverBody>
  );
}
