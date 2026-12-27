import { useNavigate } from "react-router";
import { CircleHelp } from "lucide-react";
import { Button } from "@/components/ui/button";

/** Help, beside "Report a bug" at the foot of the side menu. */
export default function HelpButton({ collapsed = false }) {
  const navigate = useNavigate();
  return (
    <Button
      type="button"
      variant="outline"
      aria-label="Help"
      title="Help"
      onClick={() => navigate("/help")}
      className={`h-auto w-full gap-2.5 rounded-lg border-sidebar-border bg-card py-2 laptop:py-1.5 text-[13.5px] font-semibold text-sidebar-foreground shadow-sm hover:bg-sidebar-accent hover:text-sidebar-foreground ${collapsed ? "justify-center px-2" : "justify-start px-3"}`}
    >
      <CircleHelp size={16} strokeWidth={2.4} className="shrink-0" />
      {!collapsed && <span>Help</span>}
    </Button>
  );
}
