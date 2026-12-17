import { useEffect, useState } from "react";
import { MessageSquare, Users, X } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Drawer, DrawerClose, DrawerContent, DrawerTitle } from "@/components/ui/drawer";
import { useIsPhone } from "@/hooks/useScreenBand";
import QueryError from "@/components/ui/QueryError";
import { cn } from "@/lib/utils";
import RecordNotFound from "@/components/ui/RecordNotFound";
import Spinner from "@/components/ui/Spinner";
import RequestPills from "./RequestPills";
import RequestMembers from "./RequestMembers";
import RequestedItems from "./RequestedItems";
import RequestChat from "./RequestChat";
import RequestApprovalRail from "./RequestApprovalRail";
import { usePurchaseRequest } from "./requestHooks";

const SIDE_PANELS = [
  { key: "members", label: "Members", icon: Users },
  { key: "chat", label: "Chat", icon: MessageSquare },
];

/**
 * Issue #308 — one Purchase Request's body: its pills (Buyer, SOR, Stage,
 * Items), the Members and Chat toggles, its Requested Items with their
 * statuses, and the side panel the toggles open. The record window mounts it
 * at every width, under its header. Everything is read by `requestId`; each
 * part refreshes itself. `openCount` changes on every open from outside, so a
 * mention clicked while the request is already open opens the Chat again.
 */
export default function PurchaseRequestView({ requestId, focusChat = false, tab = null, openCount = 0, onPanelChange, onBack, className = "" }) {
  const { data: request, isLoading, isError, refetch } = usePurchaseRequest(requestId);
  const [panel, setPanel] = useState(focusChat || tab === "chat" ? "chat" : null);
  const phone = useIsPhone();

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- an open from outside (a mention) picks the panel
    if (focusChat || tab === "chat") setPanel("chat");
    // eslint-disable-next-line react-hooks/set-state-in-effect -- the product lines are always shown; close the side panel
    else if (tab === "items") setPanel(null);
  }, [focusChat, tab, openCount]);

  if (isLoading) {
    return (
      <div className="flex justify-center py-16">
        <Spinner />
      </div>
    );
  }
  if (isError) {
    return <QueryError title="Couldn’t load this request." onRetry={refetch} />;
  }
  if (!request) {
    return (
      <RecordNotFound recordType="request" onBack={onBack} backLabel="Close" />
    );
  }

  // Members and Chat sit behind two toggles and open in a drawer over the window's right edge (a
  // bottom sheet on a phone), so the Requested Items always keep the window's full width.
  // Request approval (spec #1493) is the "Your move" rail beside the body, like the other Purchasing records.
  const openPanel = SIDE_PANELS.find((p) => p.key === panel);
  const closeButton = (
    <DrawerClose render={<Button type="button" variant="ghost" size="icon-sm" aria-label={`Close ${openPanel?.label ?? "panel"}`} />}>
      <X className="size-4" aria-hidden />
    </DrawerClose>
  );
  const choosePanel = (next) => {
    setPanel(next);
    onPanelChange?.(next);
  };
  return (
    <RequestApprovalRail request={request}>
      <div className={cn("flex flex-col gap-4", className)}>
        <div className="flex items-start gap-x-3">
          <div className="min-w-0 flex-1 py-1">
            <RequestPills request={request} />
          </div>
          <div className="flex shrink-0 items-center gap-2" role="group" aria-label="Side panel">
            {SIDE_PANELS.map(({ key, label, icon: Icon }) => (
              <Button
                key={key}
                type="button"
                variant={panel === key ? "secondary" : "outline"}
                size="sm"
                aria-pressed={panel === key}
                onClick={() => choosePanel(panel === key ? null : key)}
                aria-label={label}
                className="h-9 gap-1.5 max-sm:w-9 max-sm:px-0"
              >
                <Icon size={14} aria-hidden="true" />
                <span className="max-sm:sr-only">{label}</span>
              </Button>
            ))}
          </div>
        </div>
        <RequestedItems request={request} />
        <Drawer open={Boolean(openPanel)} onOpenChange={(open) => !open && choosePanel(null)}>
          <DrawerContent
            side={phone ? "bottom" : "right"}
            layer="record-drawer"
            // Opened from a mention, the Chat's message box takes the cursor itself, so the
            // drawer leaves focus alone; otherwise it starts on the close button as usual.
            initialFocus={!(panel === "chat" && focusChat)}
            style={phone ? undefined : { width: panel === "chat" ? "26rem" : "22rem" }}
            className={cn(!phone && "max-w-[90vw]")}
          >
            {/* Chat and Members each have their own header, so it takes the drawer's close button and
                the drawer's title is read out only. */}
            <DrawerTitle className="sr-only">{openPanel?.label}</DrawerTitle>
            {panel === "members" && (
              <div className="min-h-0 flex-1 overflow-y-auto px-4 py-3">
                <RequestMembers request={request} rail headerEnd={closeButton} />
              </div>
            )}
            {panel === "chat" && (
              <RequestChat
                request={request}
                focusOnMount={focusChat}
                openCount={openCount}
                headerEnd={closeButton}
                className={cn("min-h-0 flex-1 rounded-none border-0", phone && "h-[70dvh]")}
              />
            )}
          </DrawerContent>
        </Drawer>
      </div>
    </RequestApprovalRail>
  );
}
