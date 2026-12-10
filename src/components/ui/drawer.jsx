"use client";

import * as React from "react";
import { Dialog as DialogPrimitive } from "@base-ui/react/dialog";

import { cn } from "@/lib/utils";
import { layerClass } from "@/lib/layers";

// Side panel. Same focus trap, Escape and backdrop click as Dialog, pinned to
// a viewport edge instead of centred.
const SIDES = {
  right:
    "right-0 border-l data-open:slide-in-from-right data-closed:slide-out-to-right",
  left: "left-0 border-r data-open:slide-in-from-left data-closed:slide-out-to-left",
  // Bottom sheet: full width, rounded top corners, never taller than 90dvh.
  // Put the scrolling body in a `flex-1 overflow-y-auto` child and the pinned
  // footer in a `shrink-0` one; the safe-area padding sits on the popup.
  bottom:
    "inset-x-0 bottom-0 top-auto h-auto max-h-[90dvh] w-full rounded-t-2xl border-t pb-[env(safe-area-inset-bottom)] data-open:slide-in-from-bottom data-closed:slide-out-to-bottom",
};

function Drawer({ ...props }) {
  return <DialogPrimitive.Root data-slot="drawer" {...props} />;
}

function DrawerTrigger({ ...props }) {
  return <DialogPrimitive.Trigger data-slot="drawer-trigger" {...props} />;
}

function DrawerClose({ ...props }) {
  return <DialogPrimitive.Close data-slot="drawer-close" {...props} />;
}

function DrawerContent({ side = "right", className, layer = "drawer", children, ...props }) {
  // `layer` is a name from the stacking ladder (src/lib/layers.js): `record-drawer` for a
  // drawer opened over a record window. The backdrop gets the same layer, last, as Dialog does.
  const z = layerClass(layer);
  return (
    <DialogPrimitive.Portal data-slot="drawer-portal">
      <DialogPrimitive.Backdrop
        data-slot="drawer-overlay"
        forceRender
        className={cn(
          "fixed inset-0 isolate bg-black/40 backdrop-blur-sm duration-200 data-open:animate-in data-open:fade-in-0 data-closed:animate-out data-closed:fill-mode-forwards data-closed:fade-out-0",
          z,
        )}
      />
      <DialogPrimitive.Popup
        data-slot="drawer-content"
        className={cn(
          "fixed flex flex-col border-border bg-card text-foreground shadow-2xl outline-none duration-300 data-open:animate-in data-closed:animate-out data-closed:fill-mode-forwards",
          side === "bottom" ? null : "top-0 h-full w-[500px] max-w-full",
          SIDES[side],
          className,
          z,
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
