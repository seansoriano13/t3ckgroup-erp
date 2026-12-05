import { useMemo } from "react";
import { useInfiniteQuery } from "@tanstack/react-query";

export const CHAT_PAGE_SIZE = 30;

// The time to page back from. Task and group-task Chats map rows to camelCase
// (`createdAt`); the rest pass raw rows (`created_at`). Reading only one name
// made every task Chat stop at its newest page.
const pageCursor = (message) => message?.created_at ?? message?.createdAt;

/**
 * A Chat that loads its newest Messages first and older ones on demand, so a
 * long Chat costs what is on screen rather than what was ever said.
 *
 * `fetchPage({ before, limit })` returns up to `limit` Messages oldest-first —
 * the newest ones strictly older than the `before` timestamp (the newest of
 * all when `before` is null). A full page means there may be more behind it.
 *
 * `messages` is every loaded page flattened oldest-first. A realtime
 * invalidation refetches only the pages loaded so far, so reactions and
 * read-receipts on loaded Messages stay live while a thread nobody has
 * scrolled stays at one page.
 */
export function usePagedChat({ queryKey, fetchPage, enabled = true, pageSize = CHAT_PAGE_SIZE }) {
  const query = useInfiniteQuery({
    queryKey,
    enabled,
    initialPageParam: null,
    queryFn: ({ pageParam }) => fetchPage({ before: pageParam, limit: pageSize }),
    getNextPageParam: (lastPage) =>
      lastPage.length >= pageSize ? pageCursor(lastPage[0]) : undefined,
  });

  const messages = useMemo(() => {
    const seen = new Set();
    const out = [];
    // pages[0] is the newest page; walk oldest page first, dropping repeats
    // that a shared timestamp at a page edge can produce.
    for (const page of [...(query.data?.pages || [])].reverse()) {
      for (const m of page) {
        if (seen.has(m.id)) continue;
        seen.add(m.id);
        out.push(m);
      }
    }
    return out;
  }, [query.data]);

  return {
    messages,
    isLoading: query.isLoading,
    isError: query.isError,
    refetch: query.refetch,
    hasMore: !!query.hasNextPage,
    isFetchingMore: query.isFetchingNextPage,
    loadMore: query.fetchNextPage,
  };
}

/**
 * Patches one loaded Message in a paged Chat's cache (an optimistic reaction,
 * say) without refetching. Pages that don't hold it are left untouched.
 */
export function patchPagedMessage(queryClient, queryKey, id, update) {
  queryClient.setQueryData(queryKey, (old) =>
    old && {
      ...old,
      pages: old.pages.map((page) => page.map((m) => (m.id === id ? update(m) : m))),
    },
  );
}
