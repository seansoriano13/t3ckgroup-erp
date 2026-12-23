import { useEffect, useRef } from "react";
import { supabase } from "../lib/supabase";

/**
 * Calls `onChange` when this person's access changes (their row in `access_stamps`, #1836).
 * Their own row only, by row-level security and the filter; see docs/realtime-policy.md.
 */
export function useAccessStamp(employeeId, onChange) {
  const handler = useRef(onChange);
  useEffect(() => {
    handler.current = onChange;
  });

  useEffect(() => {
    if (!employeeId) return undefined;
    // A fresh topic each time: removing a channel is not instant, and a topic still open cannot be joined again.
    const channel = supabase
      .channel(`access-stamp:${employeeId}:${Math.random().toString(36).slice(2)}`)
      .on(
        "postgres_changes",
        { event: "*", schema: "public", table: "access_stamps", filter: `employee_id=eq.${employeeId}` },
        () => handler.current(),
      )
      .subscribe();
    return () => {
      supabase.removeChannel(channel);
    };
  }, [employeeId]);
}
