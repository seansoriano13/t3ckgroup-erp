import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import toast from "react-hot-toast";

import { Switch } from "../ui/switch";
import PageLoading from "../ui/PageLoading";
import QueryError from "../ui/QueryError";
import { accreditationKeys } from "../accreditation/accreditationKeys";
import { ACCREDITATION_GROUPS } from "../../constants/accreditation";
import { accreditationSettingsService } from "../../services/accreditationSettingsService";

const ROLES = [
  { key: "purchasing", label: "Purchasing" },
  { key: "finance", label: "Finance" },
];

/**
 * Settings > Purchasing > Accreditation group access (#1554), Super Admins only: which role opens and
 * reviews each group of papers. A reviewer can always open its group. Super Admins open and review
 * every group whatever is set here. A group no role reviews is allowed, with a warning.
 */
export default function AccreditationAccessSettings() {
  const queryClient = useQueryClient();
  const { data: access = [], isLoading, isError, refetch } = useQuery({
    queryKey: accreditationKeys.groupAccess,
    queryFn: () => accreditationSettingsService.listAccess(),
  });

  const save = useMutation({
    mutationFn: (row) => accreditationSettingsService.setAccess(row),
    onSuccess: () => {
      toast.success("Saved.");
      queryClient.invalidateQueries({ queryKey: accreditationKeys.groupAccess });
      // What the signed-in person may open, on the Accreditations screens.
      queryClient.invalidateQueries({ queryKey: accreditationKeys.access });
    },
    onError: (error) => toast.error(error?.message || "Could not save the access."),
  });

  if (isLoading) return <PageLoading label="the access" />;
  if (isError) return <QueryError title="The access could not be loaded." onRetry={refetch} />;

  const unreviewed = ACCREDITATION_GROUPS.filter((g) => !access.some((a) => a.group_no === g.no && a.can_review));

  return (
    <div className="space-y-4" data-testid="accreditation-access-settings">
      <ul className="divide-y divide-border overflow-hidden rounded-xl border border-border bg-card">
        {ACCREDITATION_GROUPS.map((group) => (
          <li key={group.no} className="space-y-2 px-3 py-2.5 sm:px-4">
            <p className="text-[13px] font-medium text-foreground">{group.label}</p>
            {ROLES.map((role) => {
              const row = access.find((a) => a.group_no === group.no && a.role === role.key);
              if (!row) return null;
              return (
                <div key={role.key} className="flex items-center gap-4 text-xs text-muted-foreground">
                  <span className="w-20 shrink-0">{role.label}</span>
                  <span className="flex items-center gap-1.5">
                    <Switch
                      size="sm"
                      checked={row.can_open}
                      disabled={save.isPending}
                      aria-label={`${role.label} opens ${group.label}`}
                      onCheckedChange={(can_open) => save.mutate({ ...row, can_open, can_review: can_open && row.can_review })}
                    />
                    Opens
                  </span>
                  <span className="flex items-center gap-1.5">
                    <Switch
                      size="sm"
                      checked={row.can_review}
                      disabled={save.isPending}
                      aria-label={`${role.label} reviews ${group.label}`}
                      onCheckedChange={(can_review) => save.mutate({ ...row, can_review, can_open: can_review || row.can_open })}
                    />
                    Reviews
                  </span>
                </div>
              );
            })}
          </li>
        ))}
      </ul>

      {unreviewed.length > 0 && (
        <p role="alert" className="text-sm text-destructive" data-testid="accreditation-no-reviewer">
          No role reviews {unreviewed.map((g) => g.label).join("; ")}. Only a Super Admin can check those papers.
        </p>
      )}
    </div>
  );
}
