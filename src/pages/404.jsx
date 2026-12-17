import { Link } from "react-router";
import { MapPinOff } from "lucide-react";
import PageShell from "@/components/ui/PageShell";
import EmptyState from "@/components/ui/EmptyState";
import { buttonVariants } from "@/components/ui/button";

export default function NotFoundPage() {
  return (
    <PageShell
      title="Page not found"
      description="This address does not match any page."
      frame="narrow"
    >
      <EmptyState
        icon={MapPinOff}
        title="Nothing lives at this address"
        description="The link may be old, or the page may have moved."
        action={
          <Link to="/" className={buttonVariants({ variant: "outline", className: "mt-2 text-foreground" })}>
            Back to dashboard
          </Link>
        }
      />
    </PageShell>
  );
}
