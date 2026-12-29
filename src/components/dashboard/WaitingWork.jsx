import { useMemo } from "react";
import { Link } from "react-router";
import { ArrowUpRight } from "lucide-react";
import { useAuth } from "../../context/AuthContext";
import { useNavBadges } from "../../hooks/useNavBadges";
import { useMemosToSign } from "../../hooks/useMemosToSign";
import { getFilteredNavigationGroups } from "../../constants/navigation";
import { selectNeedsMe } from "../../utils/needsMe";

/**
 * One cell for each kind of work waiting on this person. The kinds, their words and their pages
 * come from `utils/needsMe` and the sidebar's own counts, so a new kind is one entry there.
 */
export default function WaitingWork() {
  const { user } = useAuth();
  const navBadges = useNavBadges(user);
  const memos = useMemosToSign(user);
  const badges = useMemo(() => ({ ...navBadges, memos: memos.count }), [navBadges, memos.count]);
  const items = useMemo(() => selectNeedsMe(getFilteredNavigationGroups(user, badges), badges), [user, badges]);
  // The counts read zero until they arrive; say "nothing" only once every one has.
  const counted = navBadges.isCounted && memos.isCounted;

  return (
    <section aria-label="Needs me today" aria-busy={!counted}>
      {items.length > 0 ? (
        // Each cell draws its own top and left line, and the outer ones are pulled out of sight,
        // so an unfilled place in the last row stays plain card.
        <ul className="-ml-px -mt-px grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4">
          {items.map((item) => (
            <li key={item.key} className="min-w-0 border-l border-t border-border">
              <Link
                to={item.href}
                data-testid={`needs-me-${item.badgeKey}`}
                className="group/need flex h-full min-h-14 items-center gap-3 px-4 py-2.5 transition-colors hover:bg-muted/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
              >
                <span className="min-w-7 text-2xl font-semibold tabular-nums tracking-tight text-foreground">{item.count}</span>
                <span className="min-w-0 flex-1 text-sm leading-snug text-muted-foreground group-hover/need:text-foreground">
                  {item.label}
                </span>
                <ArrowUpRight aria-hidden className="size-4 shrink-0 text-muted-foreground group-hover/need:text-foreground" />
              </Link>
            </li>
          ))}
        </ul>
      ) : (
        <p className="flex min-h-14 items-center px-4 py-2.5 text-sm text-muted-foreground md:px-6">
          {counted ? "Nothing is waiting on you right now." : null}
        </p>
      )}
    </section>
  );
}
