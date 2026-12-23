import { Copy } from "lucide-react";
import toast from "react-hot-toast";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { accreditationLink } from "@/constants/accreditation";

const copy = async (link) => {
  try {
    await navigator.clipboard.writeText(link);
    toast.success("Link copied");
  } catch {
    toast.error("Could not copy the link");
  }
};

/** The supplier's private link with its Copy button. Anyone holding it can act as the supplier. */
export default function InviteLinkField({ token }) {
  const link = token ? accreditationLink(token) : "";
  return (
    <div className="space-y-2">
      <Input readOnly value={link} aria-label="Supplier link" onFocus={(e) => e.target.select()} />
      <Button type="button" variant="outline" className="gap-1.5" disabled={!token} onClick={() => copy(link)}>
        <Copy size={14} />
        Copy supplier link
      </Button>
    </div>
  );
}
