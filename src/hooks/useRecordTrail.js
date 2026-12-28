import { useEffect } from "react";
import { useLocation, useNavigate } from "react-router";

import { holdUnsaved } from "@/utils/recordTrail";

/**
 * Closing a record window page goes to the page under the records, not back to the first record.
 * `fallback` is where it goes when this record did not replace another.
 */
export function useRecordClose(fallback) {
  const navigate = useNavigate();
  const page = useLocation().state?.recordFrom?.page;
  return () => navigate(page ?? fallback);
}

/** While `dirty`, another record replacing this window asks first ("Discard this <what>?"). */
export function useUnsavedRecordWork(dirty, what) {
  useEffect(() => (dirty ? holdUnsaved(what) : undefined), [dirty, what]);
}
