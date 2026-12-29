import { useLayoutEffect } from "react";
import { ArrowLeft } from "lucide-react";
import { useInRouterContext, useLocation, useNavigate } from "react-router";

import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { noteRecordName, stillBehind } from "@/utils/recordTrail";

function NoteName({ name }) {
  const { key } = useLocation();
  useLayoutEffect(() => {
    noteRecordName(key, name);
  }, [key, name]);
  return null;
}

/** Rendered by a record window while it is open, so the next record's Back can name it. */
export function RecordOnScreen({ name }) {
  return useInRouterContext() && name ? <NoteName name={name} /> : null;
}

function BackButton({ className }) {
  const from = useLocation().state?.recordFrom;
  const navigate = useNavigate();
  // No Back without a name to show, or once the entry behind has stopped showing that record.
  if (!from?.name || !stillBehind(from)) return null;
  return (
    <Button
      type="button"
      variant="outline"
      size="sm"
      onClick={() => navigate(-from.steps)}
      aria-label={`Back to ${from.name}`}
      title={`Back to ${from.name}`}
      className={cn("h-8 min-w-0 max-w-[260px] shrink gap-1.5 px-2.5 text-xs font-semibold max-sm:h-10 max-sm:max-w-[150px]", className)}
    >
      <ArrowLeft size={14} className="shrink-0" />
      <span className="truncate">
        <span className="max-sm:hidden">Back to </span>
        {from.name}
      </span>
    </Button>
  );
}

/** "Back to …" for a record that replaced another; nothing for one opened from a page or a link. */
export function RecordBackButton(props) {
  return useInRouterContext() ? <BackButton {...props} /> : null;
}
