import { Link2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { copyCurrentLink } from "@/lib/copyCurrentLink";
r
export default function CopyLinkButton({ className, size = "icon-sm", iconSize = 14, ...props }) {
  return (
    <Button
      type="button"
      variant="ghost"
      size={size}
      onClick={copyCurrentLink}
      title="Copy link"
      aria-label="Copy link"
      className={cn("text-muted-foreground transition-colors hover:text-foreground", className)}
      {...props}
    >
      <Link2 size={iconSize} />
    </Button>
  );
}
