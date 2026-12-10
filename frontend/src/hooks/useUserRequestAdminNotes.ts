import { useCallback } from 'react';
import { type QueryKey, useQueryClient } from '@tanstack/react-query';
import type { UserRequestAdminNotesBody } from 'types/backend';
import { useApiMutation } from './useApiMutation';

// Replaces the admins' own notes on a User Request (ADR 0087): one text for the whole request, in
// any state, and the last write wins. Its requester never sees them. No toast: the caller says
// whether they were saved. `listQueryKey` is the admins' list the request is in.
export function useUserRequestAdminNotes(requestId: string, listQueryKey: QueryKey) {
  const queryClient = useQueryClient();
  const { mutateAsync } = useApiMutation<unknown, UserRequestAdminNotesBody>({
    endpoint: `/user-requests/${encodeURIComponent(requestId)}/admin-notes`,
    method: 'PUT',
    showErrorNotification: false,
  });

  const saveNotes = useCallback(
    async (notes: string) => {
      const saved = await mutateAsync({ admin_notes: notes.trim() });
      // An Access Request's rows for its other Datasets show the same notes
      void queryClient.invalidateQueries({ queryKey: listQueryKey });
      return saved;
    },
    [mutateAsync, queryClient, listQueryKey],
  );

  return { saveNotes };
}
