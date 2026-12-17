import { useQuery } from '@tanstack/react-query';
import { meetingRequestService } from '@/services/meetingRequestService';

/** The shared Activity Status words (CONTEXT.md, Status), most used first; the hidden ones only on HR's list. */
export const STATUS_WORDS_KEY = ['activity-status-words'];

export function useStatusWords({ enabled = true } = {}) {
  return useQuery({
    queryKey: STATUS_WORDS_KEY,
    queryFn: () => meetingRequestService.statusWords(),
    enabled,
    staleTime: 5 * 60_000,
  });
}
