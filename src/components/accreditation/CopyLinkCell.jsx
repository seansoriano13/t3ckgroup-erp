import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Copy } from "lucide-react";
import toast from "react-hot-toast";

import { accreditationKeys } from "@/components/accreditation/accreditationKeys";
import { copySupplierLink } from "@/components/accreditation/copySupplierLink";
import { Button } from "@/components/ui/button";
import { accreditationService } from "@/services/accreditationService";

/** Copy one supplier's link straight from the list. The link is read only when asked for. */
export default function CopyLinkCell({ invite }) {
  const queryClient = useQueryClient();
  const copy = useMutation({
    mutationFn: async () => {
      const token = await queryClient.fetchQuery({
        queryKey: accreditationKeys.token(invite.id),
        queryFn: () => accreditationService.inviteToken(invite.id),
      });
      if (!token) throw new Error("no link");
      await copySupplierLink(token);
    },
    onError: () => toast.error("Could not get the link"),
  });
  return (
    <Button
      type="button"
      variant="ghost"
      size="sm"
      className="-ml-2.5 gap-1.5 text-xs text-muted-foreground hover:text-foreground"
      aria-label={`Copy supplier link for ${invite.company_name}`}
      disabled={copy.isPending}
      // The row itself opens the application.
      onClick={(e) => {
        e.stopPropagation();
        copy.mutate();
      }}
    >
      <Copy size={13} />
      Copy link
    </Button>
  );
}
