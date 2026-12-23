import { useState } from "react";
import { Lock } from "lucide-react";

import ModalShell from "@/components/ui/ModalShell";
import { Button } from "@/components/ui/button";
import { FieldBox } from "@/components/ui/FieldBox";
import { Input } from "@/components/ui/input";
import { SelectField } from "@/components/ui/SelectField";
import { Switch } from "@/components/ui/switch";
import { Tooltip } from "@/components/ui/Tooltip";
import { useSaveGroup } from "@/components/access/useAccess";
import { levelLabel, PROTECTED_GROUPS } from "@/components/access/accessGroups";

const LEVELS = ["view", "full"].map((value) => ({ value, label: levelLabel(value) }));

/** A new Access Group, or `group` to change: its name, a short description and the rights it gives. */
export default function GroupEditor({ group = null, rights, onClose, onSaved }) {
  const save = useSaveGroup();
  const [name, setName] = useState(group?.name ?? "");
  const [description, setDescription] = useState(group?.description ?? "");
  const [picked, setPicked] = useState(() => Object.fromEntries((group?.rights ?? []).map((r) => [r.key, r.level])));
  // The right the Super Admin and HR groups cannot give up.
  const kept = PROTECTED_GROUPS.includes(group?.key) ? group.key : null;

  const toggle = (key, on) =>
    setPicked((prev) => {
      const next = { ...prev };
      if (on) next[key] = "full";
      else delete next[key];
      return next;
    });

  const submit = (event) => {
    event.preventDefault();
    save.mutate(
      { id: group?.id ?? null, name, description, rights: picked },
      { onSuccess: (id) => { onSaved?.(id); onClose(); } },
    );
  };

  return (
    <ModalShell
      open
      onOpenChange={(open) => !open && onClose()}
      badge="A"
      crumbs={["Access Groups", group ? group.name : "New group"]}
      onSubmit={submit}
      actions={<Button type="submit" disabled={save.isPending || !name.trim()}>Save</Button>}
    >
      <FieldBox label="Name" bare required>
        <Input value={name} onChange={(e) => setName(e.target.value)} autoFocus={!group} autoComplete="off" />
      </FieldBox>
      <FieldBox label="Short description" bare>
        <Input value={description} onChange={(e) => setDescription(e.target.value)} autoComplete="off" />
      </FieldBox>
      <FieldBox label="Rights it gives" />
      <ul className="divide-y divide-border rounded-xl border border-border">
        {rights.map((right) => {
          const on = Boolean(picked[right.key]);
          const locked = right.key === kept && `The ${group.name} group always gives ${right.label}.`;
          return (
            <li key={right.key} className="flex min-h-12 items-center gap-3 px-3 py-2 text-sm">
              <Switch
                className="data-checked:bg-foreground data-checked:text-background"
                checked={on}
                onCheckedChange={(next) => toggle(right.key, next)}
                disabled={Boolean(locked)}
                aria-label={right.label}
              />
              <span className="flex min-w-0 flex-1 items-center gap-1.5 font-medium text-foreground">
                {right.label}
                {locked && (
                  <Tooltip content={locked}>
                    <span tabIndex={0} role="img" aria-label={`Locked: ${locked}`} className="inline-flex text-muted-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring/50">
                      <Lock size={13} aria-hidden />
                    </span>
                  </Tooltip>
                )}
              </span>
              {on && right.hasView && (
                <SelectField
                  aria-label={`${right.label} level`}
                  containerClassName="w-36 shrink-0"
                  size="sm"
                  options={LEVELS}
                  value={picked[right.key]}
                  onChange={(level) => setPicked((prev) => ({ ...prev, [right.key]: level }))}
                />
              )}
            </li>
          );
        })}
      </ul>
    </ModalShell>
  );
}
