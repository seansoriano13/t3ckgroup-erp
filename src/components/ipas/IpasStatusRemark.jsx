import { useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import toast from "react-hot-toast";

import { Button } from "../ui/button";
import { Textarea } from "../ui/textarea";
import { ipasKey, markIpasListStale } from "./ipasKeys";
import { ipasService } from "../../services/ipasService";

const MAX = 500;

/**
 * The IPAS Status remark (Purchasing feedback 2026-11-29): a short note beside the Status saying where
 * the order really is, so it shows on the IPAS list without opening the record. The people who set the
 * Status write it; each change is posted in the IPAS's Chat. Blank clears it.
 */
export default function IpasStatusRemark({ ipas, canEdit = false }) {
  const queryClient = useQueryClient();
  const remark = ipas.status_remark ?? "";
  const [editing, setEditing] = useState(false);
  const [text, setText] = useState(remark);

  const save = useMutation({
    mutationFn: (value) => ipasService.setStatusRemark(ipas.id, value),
    onSuccess: (_, value) => {
      toast.success(value.trim() ? "Status remark saved." : "Status remark cleared.");
      setEditing(false);
    },
    onError: (error) => toast.error(error?.message || "The status remark could not be saved."),
    onSettled: () => Promise.all([markIpasListStale(queryClient), queryClient.invalidateQueries({ queryKey: ipasKey(ipas.id) })]),
  });

  if (editing) {
    return (
      <form
        className="space-y-2"
        data-testid="ipas-status-remark-form"
        onSubmit={(event) => {
          event.preventDefault();
          save.mutate(text);
        }}
      >
        <Textarea
          autoFocus
          rows={2}
          maxLength={MAX}
          value={text}
          onChange={(event) => setText(event.target.value)}
          placeholder="Where the order really is, e.g. Waiting for the forwarder's booking"
          aria-label="Status remark"
        />
        <div className="flex items-center gap-2">
          <Button type="submit" size="sm" disabled={save.isPending || text.trim() === remark.trim()}>
            Save remark
          </Button>
          <Button type="button" size="sm" variant="ghost" disabled={save.isPending} onClick={() => setEditing(false)}>
            Cancel
          </Button>
          <span className="ml-auto text-xs text-muted-foreground tabular-nums">
            {text.length}/{MAX}
          </span>
        </div>
      </form>
    );
  }

  if (!remark && !canEdit) return null;
  return (
    <div className="flex flex-wrap items-baseline gap-x-2 gap-y-1 text-sm" data-testid="ipas-status-remark">
      <span className="font-semibold text-muted-foreground">Remark</span>
      {remark ? <span className="whitespace-pre-line text-foreground">{remark}</span> : <span className="text-muted-foreground">None yet</span>}
      {canEdit && (
        <Button
          type="button"
          size="sm"
          variant="ghost"
          onClick={() => {
            setText(remark);
            setEditing(true);
          }}
        >
          {remark ? "Edit" : "Add remark"}
        </Button>
      )}
    </div>
  );
}
