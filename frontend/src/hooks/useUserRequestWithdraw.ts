import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useRequest } from '../api-client';
import { BACKEND_BASE_URL } from '../configuration/api';
import { MY_ACCESS_REQUESTS_QUERY_KEY } from './useMyAccessRequests';

// Deletes one of the signed-in user's own requests. The backend withdraws what is still pending in
// it, every Dataset at once, and answers 409 when nothing is (an admin decided it meanwhile). No
// toast: the caller says what went wrong. Sent without a body, which a DELETE doesn't take.
export function useUserRequestWithdraw() {
  const queryClient = useQueryClient();
  const { request } = useRequest();

  return useMutation({
    mutationFn: async (requestId: string) => {
      await request({
        url: `${BACKEND_BASE_URL}/user-requests/${encodeURIComponent(requestId)}`,
        method: 'DELETE',
        showErrorNotification: false,
      });
    },
    // Read again after a failure too: a 409 means the list on screen is out of date. Returned, so
    // the deletion only resolves once the list no longer shows the request.
    onSettled: () => queryClient.invalidateQueries({ queryKey: MY_ACCESS_REQUESTS_QUERY_KEY }),
  });
}
