import { useState } from "react";

import { Button } from "@/components/ui/button";
import { FieldBox } from "@/components/ui/FieldBox";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { formatManilaDate, manilaToday } from "@/lib/manilaDate";

/**
 * A group's team chat in Settings: the switch opens or closes it at once; "Ask
 * the team first" (#1960) opens it when enough members have said I'm in.
 */
export default function TeamChatSetting({ group, chatOn, ask, busy, onSetChat, onAsk }) {
  const [isAsking, setIsAsking] = useState(false);
  const people = group.memberIds.length;

  return (
    <div className="space-y-3 border-t border-border pt-3">
      <div className="flex items-center justify-between gap-3">
        <div className="min-w-0">
          <p className="text-xs font-bold text-foreground">Team chat</p>
          <p className="text-xs text-muted-foreground">
            {chatOn
              ? "On. Everyone in this group finds it under Chats."
              : ask
                ? `Asking the team. ${ask.answered} of ${ask.needed} needed have said I'm in. Answer by ${formatManilaDate(ask.deadline)}. The switch opens it now.`
                : "Off. Anything already said can still be read by the group."}
          </p>
        </div>
        <Switch aria-label={`Team chat for ${group.name}`} checked={chatOn} disabled={busy} onCheckedChange={onSetChat} />
      </div>

      {!chatOn && !ask && people > 0 && !isAsking && (
        <Button type="button" variant="outline" onClick={() => setIsAsking(true)}>
          Ask the team first
        </Button>
      )}
      {!chatOn && !ask && isAsking && <AskForm people={people} busy={busy} onAsk={onAsk} onCancel={() => setIsAsking(false)} />}
    </div>
  );
}

function AskForm({ people, busy, onAsk, onCancel }) {
  const [needed, setNeeded] = useState(String(Math.floor(people / 2) + 1));
  const [day, setDay] = useState("");

  return (
    <form
      className="space-y-3 rounded-xl border border-border bg-muted/20 p-3"
      onSubmit={(e) => {
        e.preventDefault();
        // The end of that day in Manila.
        onAsk(Number(needed), `${day}T23:59:00+08:00`);
      }}
    >
      <p className="text-xs text-muted-foreground">
        The team is asked "Move the chat here?". It opens for everyone once enough of them say I'm in. Nobody sees who answered.
      </p>
      <div className="grid gap-3 sm:grid-cols-2">
        <FieldBox label={`People who must agree (of ${people})`} required bare>
          <Input type="number" inputMode="numeric" min={1} max={people} step={1} value={needed} onChange={(e) => setNeeded(e.target.value)} required />
        </FieldBox>
        <FieldBox label="Answer by" required bare>
          <Input type="date" min={manilaToday()} value={day} onChange={(e) => setDay(e.target.value)} required />
        </FieldBox>
      </div>
      <div className="flex flex-wrap justify-end gap-2">
        <Button type="button" variant="outline" onClick={onCancel}>
          Cancel
        </Button>
        <Button type="submit" disabled={busy}>
          Ask the team
        </Button>
      </div>
    </form>
  );
}
