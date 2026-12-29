import { Switch } from "@/components/ui/switch";
import { useDontShowMe } from "../../hooks/useWhosIn";
import { useAuth } from "../../context/AuthContext";

/** "Don't show me": leaves the In now list and the green dot, in every open tab on this device. */
export default function DontShowMe() {
  const { user } = useAuth();
  const [hidden, setHidden] = useDontShowMe(user?.id);
  return (
    <label className="flex min-h-9 cursor-pointer items-center gap-2 text-sm text-foreground">
      <Switch checked={hidden} onCheckedChange={setHidden} />
      Don&apos;t show me
    </label>
  );
}
