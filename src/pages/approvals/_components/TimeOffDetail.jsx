import { useQuery } from "@tanstack/react-query";
import { DetailRow, DetailSection } from "@/components/ui/DetailParts";
import { AttachmentList } from "../../../components/ui/Attachments";
import { approvalService } from "../../../services/approvalService";
import { formatWindow } from "../../../utils/time";

const LONG_DATE = { weekday: "short", month: "short", day: "numeric", year: "numeric" };

/** "Tue, Jan 5, 2027" from a `YYYY-MM-DD` day, read as that calendar day wherever the browser is. */
const fmtDay = (iso) => {
  const [y, m, d] = String(iso).slice(0, 10).split("-").map(Number);
  return new Date(y, m - 1, d).toLocaleDateString("en-US", LONG_DATE);
};

/** Hours with at most 2 decimals, so 3.5999999999999996 shows as 3.6. */
const hrs = (v) => `${Math.round((Number(v) || 0) * 100) / 100} hrs`;

/** One day of the request: its date, its time window when it has one, and its hours when the request has several days. */
function DayLine({ day, many }) {
  const window = formatWindow(day.start_time, day.end_time);
  return (
    <span>
      {fmtDay(day.date)}
      {window && <span className="text-muted-foreground"> · {window}</span>}
      {many && <span className="text-muted-foreground"> · {hrs(day.hours)}</span>}
    </span>
  );
}

/**
 * What a time off approver needs before a yes or a no: the days and times, the hours, the reason, the files, and for
 * SIL and Offset the balance before and after. The engine's card only gives the hours and a date, so this reads the
 * request itself through `approval_time_off_detail`, which answers whoever may read it (the routed head and the people
 * who run Time off among them). `item` is the waiting list entry: `typeKey`, `recordId`, `title`, `ref`.
 */
export function TimeOffDetail({ item }) {
  const detail = useQuery({
    queryKey: ["approvalTimeOffDetail", item.typeKey, item.recordId],
    queryFn: () => approvalService.timeOffDetail(item.typeKey, item.recordId),
  });
  const d = detail.data;
  const days = d?.days ?? [];
  const many = days.length > 1;
  const undertimeShift = item.typeKey === "undertime" ? formatWindow(days[0]?.shift_start, days[0]?.shift_end) : "";

  return (
    <>
      <DetailSection title="Request">
        <dl className="divide-y divide-border/70">
          <DetailRow label="What">{item.title}</DetailRow>
          {!d && <DetailRow label="When">{item.ref}</DetailRow>}
          {d && (
            <DetailRow label={many ? `Days · ${days.length}` : "When"}>
              {many ? (
                <ul className="space-y-0.5">
                  {days.map((day) => (
                    <li key={`${day.date}-${day.start_time ?? ""}`}>
                      <DayLine day={day} many />
                    </li>
                  ))}
                </ul>
              ) : (
                days[0] && <DayLine day={days[0]} />
              )}
            </DetailRow>
          )}
          {undertimeShift && <DetailRow label="Usual shift">{undertimeShift}</DetailRow>}
          {d?.category && <DetailRow label="Category">{d.category}</DetailRow>}
          {detail.isLoading && (
            <DetailRow label="Details">
              <span className="text-muted-foreground">Loading…</span>
            </DetailRow>
          )}
          {detail.isError && (
            <DetailRow label="Details">
              <span className="text-muted-foreground">The reason, times and files could not be loaded. Open the request to see them.</span>
            </DetailRow>
          )}
        </dl>
        {d?.attachments?.length > 0 && <AttachmentList attachments={d.attachments} className="mt-3" />}
      </DetailSection>

      {d && (
        <DetailSection title="Reason">
          <p className="whitespace-pre-line rounded-xl bg-muted/50 px-4 py-3 text-[13px] font-medium leading-relaxed text-foreground">
            {d.reason || <span className="text-muted-foreground">No reason given.</span>}
          </p>
        </DetailSection>
      )}

      {d?.balance && <BalanceRows balance={d.balance} />}
    </>
  );
}

/**
 * SIL and Offset draw on a balance that moves only when HR approves. "Available" is the balance less the employee's
 * other pending requests of that kind; "After this" also takes this one, as HR's list shows it.
 */
function BalanceRows({ balance }) {
  const short = Number(balance.after) < 0;
  return (
    <DetailSection title="Balance">
      <dl className="divide-y divide-border/70">
        <DetailRow label="Available">{hrs(balance.available)}</DetailRow>
        {Number(balance.other_pending) > 0 && <DetailRow label="Other pending">{hrs(balance.other_pending)}</DetailRow>}
        <DetailRow label="After this">
          <span className={short ? "font-semibold text-red-11" : ""}>
            {hrs(balance.after)}
            {short ? " (short)" : ""}
          </span>
        </DetailRow>
      </dl>
    </DetailSection>
  );
}
