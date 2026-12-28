"use client";

import * as React from "react";
import { Dialog as DialogPrimitive } from "@base-ui/react/dialog";

import { cn } from "@/lib/utils";
import { layerClass } from "@/lib/layers";
import { useWindow, useWindowRoot, WindowContext } from "@/hooks/useWindow";

// Side panel. Same focus trap, Escape and backdrop click as Dialog, pinned to
// a viewport edge instead of centred. `starting:` covers a drawer drawn already open (see dialog.jsx).
const SIDES = {
  right:
    "right-0 border-l starting:translate-x-full data-starting-style:translate-x-full data-ending-style:translate-x-full",
  left: "left-0 border-r starting:-translate-x-full data-starting-style:-translate-x-full data-ending-style:-translate-x-full",
  // Bottom sheet: full width, rounded top corners, never taller than 90dvh.
  // Put the scrolling body in a `flex-1 overflow-y-auto` child and the pinned
  // footer in a `shrink-0` one; the safe-area padding sits on the popup.
  bottom:
    "inset-x-0 bottom-0 top-auto h-auto max-h-[90dvh] w-full rounded-t-2xl border-t pb-[env(safe-area-inset-bottom)] starting:translate-y-full data-starting-style:translate-y-full data-ending-style:translate-y-full",
};

function Drawer({ onOpenChange, ...props }) {
  const shell = useWindowRoot({ ...props, onOpenChange });
  return (
    <WindowContext value={shell.context}>
      <DialogPrimitive.Root data-slot="drawer" {...props} onOpenChange={shell.onOpenChange} />
    </WindowContext>
  );
}

function DrawerTrigger({ ...props }) {
  return <DialogPrimitive.Trigger data-slot="drawer-trigger" {...props} />;
}

function DrawerClose({ ...props }) {
  return <DialogPrimitive.Close data-slot="drawer-close" {...props} />;
}

// A side panel steps out of sight while a form is opened over it, and comes back after (ADR 0068).
// `windowKind` is for that limit: "panel", "record" (a record slide-over) or null for a menu.
function DrawerContent({ side = "right", className, layer = "drawer", windowKind = "panel", children, ...props }) {
  const tucked = useWindow({ kind: windowKind, yields: windowKind === "panel" });
  // `layer` is a name from the stacking ladder (src/lib/layers.js): `record-drawer` for a
  // drawer opened over a record window. The backdrop gets the same layer, last, as Dialog does.
  const z = layerClass(layer);
  return (
    <DialogPrimitive.Portal data-slot="drawer-portal">
      <DialogPrimitive.Backdrop
        data-slot="drawer-overlay"
        forceRender
        className={cn(
          "fixed inset-0 isolate bg-black/40 backdrop-blur-sm transition-opacity duration-200 ease-out-expo starting:opacity-0 data-starting-style:opacity-0 data-ending-style:opacity-0",
          z,
        )}
      />
      <DialogPrimitive.Popup
        data-slot="drawer-content"
        className={cn(
          "fixed flex flex-col border-border bg-card text-foreground shadow-2xl outline-none transition-transform duration-300 ease-[cubic-bezier(0.32,0.72,0,1)]",
          side === "bottom" ? null : "top-0 h-full w-[500px] max-w-full",
          SIDES[side],
          className,
          z,
          tucked && "!invisible",
        )}
        {...props}
      >
        {children}
      </DialogPrimitive.Popup>
    </DialogPrimitive.Portal>
  );
}

function DrawerTitle({ className, ...props }) {
  return (
    <DialogPrimitive.Title
      data-slot="drawer-title"
      className={cn("font-heading text-base font-medium", className)}
      {...props}
    />
  );
}

function DrawerDescription({ className, ...props }) {
  return (
    <DialogPrimitive.Description
      data-slot="drawer-description"
      className={cn("text-sm text-muted-foreground", className)}
      {...props}
    />
  );
}

export {
  Drawer,
  DrawerClose,
  DrawerContent,
  DrawerDescription,
  DrawerTitle,
  DrawerTrigger,
};
