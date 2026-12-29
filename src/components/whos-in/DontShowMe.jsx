import { Switch } from "@/components/ui/switch";
import { useDontShowMe } from "../../hooks/useWhosIn";
import { useAuth } from "../../context/AuthContext";

/** "Don't show me": leaves the In now list and the green dot, in every open tab on this device. */
export default function DontShowMe() {
  const { user } = useAuth();
  const [hidden, setHidden] = useDontShowMe(user?.id);
  return (
    <div className="flex min-h-9 items-center gap-2 text-sm text-foreground">
      <Switch checked={hidden} onCheckedChange={setHidden} aria-label="Don't show me" />
      <span aria-hidden>Don&apos;t show me</span>
    </div>
  );
}
