import { Link } from "react-router";
import { cn } from "@/lib/utils";
import { clientHref } from "../../utils/clientPage";

/**
 * A client's name as the link to their page. Plain text for an SOR with no client record (Retail and practice
 * SORs). The click stays here, so a row or card around it does not also open.
 */
export default function ClientLink({ companyId, children, className }) {
  const href = clientHref(companyId);
  if (!href) return children;
  return (
    <Link
      to={href}
      onClick={(e) => e.stopPropagation()}
      onKeyDown={(e) => e.stopPropagation()}
      className={cn("underline-offset-2 hover:underline focus-visible:underline", className)}
    >
      {children}
    </Link>
  );
}
