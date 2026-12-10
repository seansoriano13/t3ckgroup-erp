import { useMutation, useQueryClient } from "@tanstack/react-query";
import toast from "react-hot-toast";
import BetaTag, { BETA_HOVER_PLAIN } from "@/components/ui/BetaTag";
import PageLoading from "@/components/ui/PageLoading";
import QueryError from "@/components/ui/QueryError";
import { Switch } from "@/components/ui/switch";
import { getBetaSections, isBeta } from "@/constants/navigation";
import { NAV_BETA_KEY, useNavBeta } from "@/hooks/useNavBeta";
import { navBetaService } from "@/services/navBetaService";
import SettingsCard from "./SettingsCard";

/** Settings > Beta tags (Super Admins): which side menu entries carry the Beta tag, for everyone. */
export default function BetaTagSettings() {
  const queryClient = useQueryClient();
  const { data: saved, isPending, isError, refetch } = useNavBeta();

  const save = useMutation({
    mutationFn: ({ key, on }) => navBetaService.set(key, on),
    onSuccess: (next, { label, on }) => {
      queryClient.setQueryData(NAV_BETA_KEY, next);
      toast.success(on ? `${label} is now marked Beta.` : `${label} is no longer marked Beta.`);
    },
    onError: (error) => toast.error(error.message || "The Beta tag could not be saved."),
  });

  if (isPending) return <PageLoading label="the Beta tags" />;
  if (isError) return <QueryError title="The Beta tags could not be loaded." onRetry={refetch} />;

  return getBetaSections().map((section) => (
    <SettingsCard key={section.label} title={section.label} className="overflow-hidden">
      <ul className="divide-y divide-border">
        {section.entries.map((entry) => {
          const on = isBeta(entry, saved);
          return (
            <li key={entry.key} className="flex items-center gap-3 px-5 py-3">
              <span className="min-w-0 flex-1 text-sm text-foreground">{entry.label}</span>
              {on && <BetaTag hover={BETA_HOVER_PLAIN} />}
              <Switch
                checked={on}
                disabled={save.isPending}
                onCheckedChange={(next) => save.mutate({ key: entry.key, label: entry.label, on: next })}
                aria-label={`Beta tag on ${section.label}: ${entry.label}`}
              />
            </li>
          );
        })}
      </ul>
    </SettingsCard>
  ));
}
