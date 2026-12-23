import AccreditationStatusBadge from "@/components/accreditation/AccreditationStatusBadge";
import NoReplyFlag from "@/components/accreditation/NoReplyFlag";
import StatusBadge from "@/components/StatusBadge";
import { IdentityText } from "@/components/purchasing/list/IdentityCell";
import { TableCell, TableRow } from "@/components/ui/table";
import { APPLICANT_KIND_LABELS } from "@/constants/accreditation";
import { STATUS_THEME } from "@/constants/statusTheme";
import { listDate } from "@/utils/listDates";

/** One row of the Accreditations list; the whole row opens the application. */
export default function AccreditationRow({ row, onOpen, search = "", reviewer = false }) {
  return (
    <TableRow
      tabIndex={0}
      data-testid="accreditation-row"
      onClick={() => onOpen(row.id)}
      onKeyDown={(e) => {
        if (e.key === "Enter" && e.target === e.currentTarget) {
          e.preventDefault();
          onOpen(row.id);
        }
      }}
      className="group cursor-pointer outline-none focus-visible:bg-muted"
    >
      <TableCell>
        <IdentityText word={APPLICANT_KIND_LABELS[row.kind]} name={row.invite?.company_name} search={search} />
      </TableCell>
      <TableCell className="hidden lg:table-cell">
        <span className="block max-w-[16rem] truncate text-xs text-muted-foreground">{row.invite?.email}</span>
      </TableCell>
      <TableCell className="hidden lg:table-cell">
        <span className="whitespace-nowrap text-xs text-muted-foreground">{row.invite?.creator?.name ?? "—"}</span>
      </TableCell>
      <TableCell>
        <span className="whitespace-nowrap text-xs tabular-nums text-muted-foreground">
          {row.submitted_at ? listDate(row.submitted_at) : "—"}
        </span>
      </TableCell>
      <TableCell>
        <span className="whitespace-nowrap text-xs tabular-nums text-muted-foreground">
          {row.invite?.first_opened_at ? listDate(row.invite.first_opened_at) : "Never opened"}
        </span>
      </TableCell>
      <TableCell>
        {row.invite?.cancelled_at ? (
          <StatusBadge status="Cancelled" theme={STATUS_THEME.GREY} />
        ) : (
          <span className="inline-flex flex-wrap items-center gap-1">
            <AccreditationStatusBadge status={row.status} />
            {reviewer && <NoReplyFlag application={row} />}
          </span>
        )}
      </TableCell>
    </TableRow>
  );
}
