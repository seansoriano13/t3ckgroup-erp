import { useState } from "react";
import { useNavigate } from "react-router";
import { Megaphone } from "lucide-react";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { useAuth } from "../../context/AuthContext";
import { memoPopupClosedFor } from "./memoPopupState";
import { useMemosToSign } from "../../hooks/useMemosToSign";

/**
 * Spec #1580 / #1585. When the app is opened, lists the pinned Memos still to sign, newest first.
 * It can be closed and never blocks: no blocking overlay trap beyond the dialog itself, and the
 * person signs from the Memos page.
 */
export default function MemoPopup() {
  const { user } = useAuth();
  const navigate = useNavigate();
  const { pinned } = useMemosToSign(user);
  const [, rerender] = useState(0);

  const open = pinned.length > 0 && !!user?.id && !memoPopupClosedFor.has(user.id);

  const close = () => {
    if (user?.id) memoPopupClosedFor.add(user.id);
    rerender((n) => n + 1);
  };
  const openMemo = (id) => {
    close();
    navigate(`/memos?record=${id}`);
  };

  return (
    <Dialog open={open} onOpenChange={(next) => !next && close()}>
      <DialogContent showCloseButton={false} className="max-h-[calc(100dvh-2rem)] gap-0 overflow-hidden p-0 sm:max-w-md">
        <div className="flex min-h-0 flex-col p-6">
          <div className="mb-4 flex items-center gap-3">
            <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-border bg-muted">
              <Megaphone className="h-5 w-5" aria-hidden="true" />
            </div>
            <div className="min-w-0">
              <DialogTitle className="text-lg font-semibold">
                {pinned.length === 1 ? "A Memo needs your signature" : `${pinned.length} Memos need your signature`}
              </DialogTitle>
              <DialogDescription className="text-xs">Newest first. You can close this and sign later.</DialogDescription>
            </div>
          </div>
          <ul className="min-h-0 flex-1 divide-y divide-border overflow-y-auto overscroll-contain">
            {pinned.map((memo) => (
              <li key={memo.id} className="flex items-center gap-3 py-3">
                <div className="min-w-0 flex-1">
                  <p className="font-mono text-xs text-muted-foreground">{memo.number}</p>
                  <p className="truncate text-sm font-semibold text-foreground">{memo.version?.subject}</p>
                </div>
                <Button size="sm" className="shrink-0" onClick={() => openMemo(memo.id)}>
                  Read and sign
                </Button>
              </li>
            ))}
          </ul>
          <Button variant="ghost" className="mt-4 w-full" onClick={close}>
            Close
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
