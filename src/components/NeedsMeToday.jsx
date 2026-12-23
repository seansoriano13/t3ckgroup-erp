import { useMemo } from "react";
import { Link } from "react-router";
import { useIsFetching } from "@tanstack/react-query";
import { ArrowUpRight } from "lucide-react";
import { useAuth } from "../context/AuthContext.jsx";
import { useNavBadges } from "../hooks/useNavBadges";
import { useMemosToSign } from "../hooks/useMemosToSign";
import { getFilteredNavigationGroups } from "../constants/navigation";
import { cn } from "@/lib/utils";
import { selectNeedsMe } from "../utils/needsMe";

export default function NeedsMeToday({ className }) {
  const { user } = useAuth();
  const navBadges = useNavBadges(user);
  const { count: memosToSign } = useMemosToSign(user);
  const badges = useMemo(() => ({ ...navBadges, memos: memosToSign }), [navBadges, memosToSign]);
  const items = useMemo(() => selectNeedsMe(getFilteredNavigationGroups(user, badges), badges), [user, badges]);
  // The counts start at zero while they load; say "nothing" only once they have.
  const loading = useIsFetching() > 0;

  if (items.length === 0 && loading) return null;

  return (
    <section aria-labelledby="needs-me-today" className={cn("grid gap-3", className)}>
      <h2 id="needs-me-today" className="text-sm font-medium text-muted-foreground">
        Needs me today
      </h2>
      {items.length === 0 ? (
        <p className="text-sm text-muted-foreground">Nothing is waiting on you right now.</p>
      ) : (
        <ul className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-[repeat(auto-fill,minmax(11rem,1fr))]">
          {items.map((item) => (
            <li key={item.key} className="min-w-0">
              <Link
                to={item.href}
                data-testid={`needs-me-${item.badgeKey}`}
                className="group/need flex h-full min-w-0 flex-col gap-1 rounded-lg border border-border bg-card px-3 py-2.5 transition-colors hover:border-mauve-8 hover:bg-muted/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                <span className="text-2xl font-semibold tabular-nums tracking-tight text-foreground">{item.count}</span>
                <span className="flex items-start justify-between gap-2 text-xs text-muted-foreground group-hover/need:text-foreground">
                  <span className="min-w-0">{item.label}</span>
                  <ArrowUpRight aria-hidden className="mt-px size-3 shrink-0 opacity-40 group-hover/need:opacity-100" />
                </span>
              </Link>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
