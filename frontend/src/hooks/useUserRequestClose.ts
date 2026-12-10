import { useCallback } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import type { UserRequestCloseBody } from 'types/backend';
import { ADMIN_MORE_DATA_REQUESTS_QUERY_KEY } from './useAdminMoreDataRequests';
import { useApiMutation } from './useApiMutation';

// Closes a request for more data, with the admin's message to the requester if any (backend ADR
// 0087). No toast: the caller says what went wrong, such as another admin having closed it first.
export function useUserRequestClose(requestId: string) {
  const queryClient = useQueryClient();
  const { mutateAsync, isPending } = useApiMutation<unknown, UserRequestCloseBody>({
    endpoint: `/user-requests/${encodeURIComponent(requestId)}/close`,
    method: 'POST',
    showErrorNotification: false,
  });

  const close = useCallback(
    async (reason: string) => {
      const trimmed = reason.trim();
      try {
        return await mutateAsync(trimmed ? { reason: trimmed } : {});
      } finally {
        // Closed or refused, the list shows where the request stands now: awaited, so the row
        // isn't shown as still pending in between
        await queryClient.invalidateQueries({ queryKey: ADMIN_MORE_DATA_REQUESTS_QUERY_KEY });
      }
    },
    [mutateAsync, queryClient],
  );

  return { close, isPending };
}
