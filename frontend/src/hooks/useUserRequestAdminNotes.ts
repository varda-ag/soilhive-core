import { useCallback } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import type { AccessRequestAdminView, UserRequestAdminNotesBody } from 'types/backend';
import { ADMIN_ACCESS_REQUESTS_QUERY_KEY } from './useAdminAccessRequests';
import { useApiMutation } from './useApiMutation';

// Replaces the admins' own notes on a User Request (ADR 0087): one text for the whole request, in
// any state, and the last write wins. Its requester never sees them. No toast: the caller says
// whether they were saved.
export function useUserRequestAdminNotes(requestId: string) {
  const queryClient = useQueryClient();
  const { mutateAsync } = useApiMutation<AccessRequestAdminView, UserRequestAdminNotesBody>({
    endpoint: `/user-requests/${encodeURIComponent(requestId)}/admin-notes`,
    method: 'PUT',
    showErrorNotification: false,
  });

  const saveNotes = useCallback(
    async (notes: string) => {
      const saved = await mutateAsync({ admin_notes: notes.trim() });
      // The request's rows for its other Datasets show the same notes
      void queryClient.invalidateQueries({ queryKey: ADMIN_ACCESS_REQUESTS_QUERY_KEY });
      return saved;
    },
    [mutateAsync, queryClient],
  );

  return { saveNotes };
}
