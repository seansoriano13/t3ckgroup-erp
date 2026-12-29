import { useCallback, useMemo, useState } from "react";
import { useQuery, keepPreviousData } from "@tanstack/react-query";

import { MAX_REFERENCES, chatReferenceService, findRecordLink, referenceKey } from "@/services/chatReferenceService";

/** The references waiting in one message box, and the offer made when an ERP address is pasted. */
export function useChatReferences() {
  const [items, setItems] = useState([]);
  const [offer, setOffer] = useState(null);

  const add = useCallback((reference) => {
    setItems((now) => {
      const key = referenceKey(reference.kind, reference.id);
      if (now.length >= MAX_REFERENCES || now.some((r) => referenceKey(r.kind, r.id) === key)) return now;
      return [...now, reference];
    });
  }, []);
  const remove = useCallback((key) => setItems((now) => now.filter((r) => referenceKey(r.kind, r.id) !== key)), []);
  const dismissOffer = useCallback(() => setOffer(null), []);
  const clear = useCallback(() => {
    setItems([]);
    setOffer(null);
  }, []);
  // The address still lands in the box: the offer only asks to turn it into a reference.
  const onPaste = useCallback((event) => {
    const link = findRecordLink(event.clipboardData?.getData?.("text"));
    if (link) setOffer(link);
  }, []);

  return { items, add, remove, clear, offer, dismissOffer, onPaste, full: items.length >= MAX_REFERENCES };
}

/**
 * The cards of every reference in a thread, read in one call with the viewer's own rights and read
 * again whenever the thread is opened or the window comes back, so a status is the one now.
 */
export function useReferenceCards(messages) {
  const wanted = useMemo(() => {
    const byKey = new Map();
    for (const m of messages ?? []) {
      for (const r of m.metadata?.recordRefs ?? []) byKey.set(referenceKey(r.kind, r.id), { kind: r.kind, id: r.id });
    }
    return [...byKey.keys()].sort().map((key) => byKey.get(key));
  }, [messages]);

  const query = useQuery({
    queryKey: ["chatReferenceCards", wanted.map((r) => referenceKey(r.kind, r.id))],
    queryFn: () => chatReferenceService.cards(wanted),
    enabled: wanted.length > 0,
    placeholderData: keepPreviousData,
    staleTime: 0,
    refetchOnWindowFocus: true,
  });

  return useMemo(
    () => ({
      byKey: new Map((query.data ?? []).map((c) => [referenceKey(c.kind, c.record_id), c])),
      isError: query.isError,
      retry: query.refetch,
    }),
    [query.data, query.isError, query.refetch],
  );
}
