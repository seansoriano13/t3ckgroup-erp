import { Link, useInRouterContext, useLocation } from "react-router";
import { CircleHelp } from "lucide-react";
import { Button } from "@/components/ui/button";
import { moduleForPath } from "./modules";

function QuestionMark() {
  const module = moduleForPath(useLocation().pathname);
  if (!module) return null;
  const label = `Help with ${module.name}`;
  return (
    <Button
      variant="ghost"
      size="icon"
      aria-label={label}
      title={label}
      asChild
      className="size-8 shrink-0 text-muted-foreground max-md:size-10"
    >
      <Link to={`/help?module=${module.id}`} state={{ from: "page_help" }}>
        <CircleHelp className="size-4.5" />
      </Link>
    </Button>
  );
}

/** The "?" beside a page's title: opens Help on that part of the ERP. Nothing where Help has no videos yet. */
export default function PageHelp() {
  return useInRouterContext() ? <QuestionMark /> : null;
}
