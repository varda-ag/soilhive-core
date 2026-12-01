import { useCallback } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import type { AccessRequestAdminView, AccessRequestDecisionsBody } from 'types/backend';
import { ADMIN_ACCESS_REQUESTS_QUERY_KEY } from './useAdminAccessRequests';
import { useApiMutation } from './useApiMutation';

export interface AccessRequestDecisionInput {
  datasetSlug: string;
  approve: boolean;
  // The admin's message to the requester, if any
  reason: string;
}

// Approves or denies one Dataset of an Access Request (ADR 0082). An approval grants the requester
// what they asked for, straight away. No toast: the caller says what went wrong, such as the
// backend's reason for a refusal (the Dataset already decided, or no longer private and published).
export function useAccessRequestDecision(requestId: string) {
  const queryClient = useQueryClient();
  const { mutateAsync, isPending } = useApiMutation<AccessRequestAdminView, AccessRequestDecisionsBody>({
    endpoint: `/access-requests/${encodeURIComponent(requestId)}/decisions`,
    method: 'POST',
    showErrorNotification: false,
  });

  const decide = useCallback(
    async ({ datasetSlug, approve, reason }: AccessRequestDecisionInput) => {
      const trimmed = reason.trim();
      try {
        return await mutateAsync({ decisions: [{ dataset: datasetSlug, approve, ...(trimmed && { reason: trimmed }) }] });
      } finally {
        // Refused or not, the list shows where the request stands now: awaited, so the caller's
        // row isn't shown as still pending in between. An approval also adds the requester to the
        // Dataset's access list, which is only read again later.
        if (approve) {
          void queryClient.invalidateQueries({ queryKey: ['dataset-entitlements', datasetSlug] });
        }
        await queryClient.invalidateQueries({ queryKey: ADMIN_ACCESS_REQUESTS_QUERY_KEY });
      }
    },
    [mutateAsync, queryClient],
  );

  return { decide, isPending };
}
