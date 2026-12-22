import React, {
  useState,
  useRef,
  useEffect,
  useLayoutEffect,
  useCallback,
  useContext,
  useMemo,
  forwardRef,
} from "react";
import { createPortal } from "react-dom";
import { DropdownNestingContext } from "./dropdownNesting";
import { layerZ } from "@/lib/layers";

/**
 * Nested Dropdowns both portal to document.body, so an inner popover is a
 * *sibling* of the outer one, never a descendant. An outside-click check based
 * on DOM containment alone therefore closes the outer Dropdown the instant you
 * mousedown on an inner option, unmounting the inner before its click can
 * fire — which is why no option could be picked in the Flow Canvas "View as"
 * and "Access settings" popovers, both of which hold a PeoplePicker.
 *
 * Context follows the React tree through a portal even though the DOM does
 * not, so each Dropdown hands its descendants a way to register their own
 * popover node upward. An ancestor then counts a click inside any registered
 * descendant popover as a click inside itself.
 */

const Dropdown = forwardRef(
  (
    {
      trigger,
      children,
      isOpen: controlledIsOpen,
      onToggle,
      onClose,
      className = "",
      popoverClassName = "absolute top-full left-0 mt-1.5 bg-muted border border-border rounded-xl shadow-2xl z-popover min-w-[150px] popover-enter p-1",
      placement = "bottom-start", // bottom-start, bottom-end, etc.
      disabled = false,
      usePortal = false,
      matchTriggerWidth = true, // false: portal popover sizes to its content (calendars)
    },
    ref,
  ) => {
    const [internalIsOpen, setInternalIsOpen] = useState(false);
    // Render state of a portal popover: the first measurement, and again only when
    // the menu flips above or below its trigger. Scrolling and resizing never
    // re-render it; they write the position straight to the element (#1810).
    const [coords, setCoords] = useState(null);
    const coordsRef = useRef(null);
    const frameRef = useRef(0);
    // Pixels a portal popover is nudged rightward (negative = left) so it
    // stays inside the viewport. The popover's width is only known once it
    // renders, so this is measured, not computed from the trigger.
    const shiftXRef = useRef(0);
    const dropdownRef = useRef(null);
    // Outer element of a portal popover: it carries the positioning transform,
    // while popoverRef (inside it) carries the entrance keyframe's transform.
    const wrapperRef = useRef(null);
    const popoverRef = useRef(null);

    // Popover nodes of every Dropdown nested inside this one. Registration
    // chains upward, so a popover three levels deep is known to all three of
    // its ancestors, not just its parent.
    const parentNesting = useContext(DropdownNestingContext);
    const descendantPopovers = useRef(new Set());

    const registerDescendant = useCallback(
      (node) => {
        descendantPopovers.current.add(node);
        parentNesting?.register(node);
      },
      [parentNesting],
    );

    const unregisterDescendant = useCallback(
      (node) => {
        descendantPopovers.current.delete(node);
        parentNesting?.unregister(node);
      },
      [parentNesting],
    );

    const nesting = useMemo(
      () => ({ register: registerDescendant, unregister: unregisterDescendant }),
      [registerDescendant, unregisterDescendant],
    );

    // Keeps popoverRef exactly as it was, and additionally announces this
    // popover to whichever Dropdown encloses it.
    const setPopoverNode = useCallback(
      (node) => {
        const previous = popoverRef.current;
        if (previous && previous !== node) parentNesting?.unregister(previous);
        popoverRef.current = node;
        if (node) parentNesting?.register(node);
      },
      [parentNesting],
    );

    const isControlled = controlledIsOpen !== undefined;
    const isOpen = isControlled ? controlledIsOpen : internalIsOpen;

    // Compute coords from the trigger element
    const computeCoords = useCallback(() => {
      if (!dropdownRef.current) return null;
      const rect = dropdownRef.current.getBoundingClientRect();
      const windowHeight = window.innerHeight;
      const windowWidth = window.innerWidth;
      
      const spaceBelow = windowHeight - rect.bottom - 12;
      const spaceAbove = rect.top - 12;
      
      const isExplicitTop = placement.startsWith("top");
      const shouldFlipTop =
        isExplicitTop ||
        (placement.startsWith("bottom") &&
          spaceBelow < 220 &&
          spaceAbove > spaceBelow);

      const availableHeight = shouldFlipTop
        ? Math.max(140, Math.min(spaceAbove, 380))
        : Math.max(140, Math.min(spaceBelow, 380));

      return {
        left: rect.left,
        rectRight: rect.right,
        alignEnd: placement.endsWith("end"),
        top: rect.bottom,
        rectTop: rect.top,
        width: rect.width,
        right: windowWidth - rect.right,
        windowHeight,
        windowWidth,
        shouldFlipTop,
        availableHeight,
      };
    }, [placement]);

    // Writes the position, size and nudge straight to the portal popover.
    const applyPosition = useCallback((c) => {
      const wrapper = wrapperRef.current;
      const popover = popoverRef.current;
      if (!c || !wrapper || !popover) return;
      const margin = 12;
      const write = () => {
        const x = c.alignEnd ? c.rectRight + shiftXRef.current : c.left + shiftXRef.current;
        const xPart = c.alignEnd ? `calc(${Math.round(x)}px - 100%)` : `${Math.round(x)}px`;
        const yPart = c.shouldFlipTop
          ? `calc(${Math.round(c.rectTop - 6)}px - 100%)`
          : `${Math.round(c.top + 6)}px`;
        wrapper.style.transform = `translate(${xPart}, ${yPart})`;
      };
      popover.style.maxHeight = `${c.availableHeight}px`;
      if (matchTriggerWidth) popover.style.minWidth = `${c.width}px`;
      write();
      // One measured correction per update, never re-triggered by its own nudge.
      // The wrapper, not the popover: the entrance keyframe is still scaling that one.
      const rect = wrapper.getBoundingClientRect();
      if (rect.width === 0) return; // not laid out (hidden, or no layout engine)
      const naturalLeft = rect.left - shiftXRef.current;
      const naturalRight = rect.right - shiftXRef.current;
      const next = Math.round(
        naturalRight > c.windowWidth - margin
          ? Math.min(0, c.windowWidth - margin - naturalRight)
          : naturalLeft < margin
            ? margin - naturalLeft
            : 0,
      );
      if (next !== shiftXRef.current) {
        shiftXRef.current = next;
        write();
      }
    }, [matchTriggerWidth]);

    const updateCoords = useCallback(() => {
      const next = computeCoords();
      if (!next) return;
      coordsRef.current = next;
      setCoords((prev) => {
        if (prev && prev.shouldFlipTop === next.shouldFlipTop) return prev;
        return next;
      });
      applyPosition(next);
    }, [computeCoords, applyPosition]);

    const handleToggle = (e) => {
      if (disabled) return;
      if (e) {
        e.stopPropagation();
      }

      // Pre-compute coords before opening so portal positions correctly on first paint
      if (!isOpen && usePortal) {
        updateCoords();
      }

      if (isControlled) {
        if (onToggle) onToggle();
      } else {
        setInternalIsOpen((prev) => !prev);
        if (onToggle && !internalIsOpen) onToggle();
      }
    };

    useEffect(() => {
      if (isOpen && usePortal) {
        // Also update coords when controlled isOpen changes from outside.
        const frameId = requestAnimationFrame(updateCoords);
        // At most one position update per animation frame, however many
        // scroll or resize events arrive.
        const schedule = () => {
          if (frameRef.current) return;
          frameRef.current = requestAnimationFrame(() => {
            frameRef.current = 0;
            updateCoords();
          });
        };
        const handleScroll = (e) => {
          // If scrolling inside the popover, ignore it
          if (e.target.closest?.(".popover-enter")) return;
          schedule();
        };
        window.addEventListener("resize", schedule);
        // use capture phase to catch scrolls on inner elements like overflow-x-auto
        window.addEventListener("scroll", handleScroll, true);
        return () => {
          cancelAnimationFrame(frameId);
          cancelAnimationFrame(frameRef.current);
          frameRef.current = 0;
          window.removeEventListener("resize", schedule);
          window.removeEventListener("scroll", handleScroll, true);
        };
      }
    }, [isOpen, usePortal, updateCoords]);

    // Position the popover before it paints: on first render and when it flips.
    useLayoutEffect(() => {
      if (!isOpen || !usePortal || !coords) return;
      applyPosition(coordsRef.current ?? coords);
    }, [isOpen, usePortal, coords, applyPosition]);

    // A popover that closes starts from no nudge the next time it opens.
    useEffect(() => {
      if (!isOpen) shiftXRef.current = 0;
    }, [isOpen]);

    useEffect(() => {
      const handleClickOutside = (event) => {
        // Don't close if it's disabled or not open
        if (!isOpen || disabled) return;

        // If we clicked inside the dropdown, do nothing wrapper
        if (dropdownRef.current && dropdownRef.current.contains(event.target)) {
          return;
        }

        // If we clicked inside the portal popover, do nothing
        if (popoverRef.current && popoverRef.current.contains(event.target)) {
          return;
        }

        // Nor if we clicked inside a nested Dropdown's popover — a sibling in
        // the DOM, a descendant in the React tree.
        for (const node of descendantPopovers.current) {
          if (node.contains(event.target)) return;
        }

        // Close dropdown
        if (isControlled) {
          if (onClose) onClose();
        } else {
          setInternalIsOpen(false);
          if (onClose) onClose();
        }
      };

      const handleKeyDown = (event) => {
        // Escape belongs to the innermost open Dropdown: closing an ancestor
        // first would unmount the popover the key was meant for.
        if (
          event.key === "Escape" &&
          isOpen &&
          !disabled &&
          descendantPopovers.current.size === 0
        ) {
          if (isControlled) {
            if (onClose) onClose();
          } else {
            setInternalIsOpen(false);
            if (onClose) onClose();
          }
        }
      };

      document.addEventListener("mousedown", handleClickOutside, true);
      document.addEventListener("touchstart", handleClickOutside, true);
      document.addEventListener("keydown", handleKeyDown);
      return () => {
        document.removeEventListener("mousedown", handleClickOutside, true);
        document.removeEventListener("touchstart", handleClickOutside, true);
        document.removeEventListener("keydown", handleKeyDown);
      };
    }, [isOpen, isControlled, onClose, disabled]);

    // Adjust placement class if customized
    let placementClass = "";
    if (placement === "bottom-end") {
      placementClass = "right-0";
    } else if (placement === "bottom-start") {
      placementClass = "left-0";
    }

    // The menu grows from the corner nearest its trigger (#1772, #1811).
    const originFor = (above) =>
      `${above ? "bottom" : "top"} ${placement.endsWith("end") ? "right" : "left"}`;

    return (
      <div
        className={`relative ${className}`}
        data-state={isOpen ? "open" : "closed"}
        ref={(node) => {
          dropdownRef.current = node;
          if (typeof ref === "function") ref(node);
          else if (ref) ref.current = node;
        }}
      >
        <div
          onClick={handleToggle}
          className={`h-full w-full ${disabled ? "cursor-not-allowed opacity-60" : "cursor-pointer"}`}
        >
          {typeof trigger === "function"
            ? trigger({ isOpen, disabled })
            : trigger}
        </div>

        {isOpen &&
          (usePortal ? (
            coords &&
            createPortal(
              <div
                ref={wrapperRef}
                style={{
                  position: "fixed",
                  top: 0,
                  left: 0,
                  zIndex: layerZ("popover"),
                }}
              >
                <div
                  ref={setPopoverNode}
                  className={`${popoverClassName}${coords.shouldFlipTop ? " popover-enter-up" : ""}`}
                  style={{
                    position: "relative",
                    top: "auto",
                    right: "auto",
                    bottom: "auto",
                    left: "auto",
                    display: "flex",
                    flexDirection: "column",
                    overflow: "hidden",
                    maxWidth: "calc(100vw - 24px)",
                    "--popover-origin": originFor(coords.shouldFlipTop),
                  }}
                >
                  <DropdownNestingContext.Provider value={nesting}>
                    {typeof children === "function"
                      ? children({
                          close: () =>
                            isControlled ? onClose?.() : setInternalIsOpen(false),
                        })
                      : children}
                  </DropdownNestingContext.Provider>
                </div>
              </div>,
              document.body,
            )
          ) : (
            <div
              ref={setPopoverNode}
              className={`${popoverClassName} ${placementClass}${placement.startsWith("top") ? " popover-enter-up" : ""}`}
              style={{
                "--popover-origin": originFor(placement.startsWith("top")),
                maxHeight: "calc(100dvh - 100px)",
                display: "flex",
                flexDirection: "column",
                overflow: "hidden",
              }}
            >
              <DropdownNestingContext.Provider value={nesting}>
                {typeof children === "function"
                  ? children({
                      close: () =>
                        isControlled ? onClose?.() : setInternalIsOpen(false),
                    })
                  : children}
              </DropdownNestingContext.Provider>
            </div>
          ))}
      </div>
    );
  },
);

Dropdown.displayName = "Dropdown";

export default Dropdown;
