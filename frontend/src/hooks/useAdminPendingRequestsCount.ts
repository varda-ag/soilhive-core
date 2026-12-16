import { useEffect, useMemo } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import type { AccessRequestAdminView, MoreDataUserRequestAdminView, UserRequestKind } from 'types/backend';
import { useApiQuery } from './useApiQuery';

export const ADMIN_PENDING_REQUESTS_COUNT_QUERY_KEY = ['user-requests', 'admin', 'pending-count'];

type PendingUserRequest =
  | AccessRequestAdminView
  | MoreDataUserRequestAdminView
  | { kind: Exclude<UserRequestKind, 'access' | 'more_data'> };

// What an admin still has to answer, counted as the rows of the User requests tables: each Dataset of
// an Access Request is decided on its own, a request for more data is one row. The other kinds are
// shown nowhere in the app yet, so they are left out.
const pendingRowsOf = (request: PendingUserRequest): number => {
  switch (request.kind) {
    case 'access':
      return request.items.filter(item => item.status === 'pending').length;
    case 'more_data':
      return 1;
    default:
      return 0;
  }
};

// The number on the User requests item of the admin sidebar. `status=pending` lists only the requests
// still pending, of every kind, so this reads much less than the tables do.
export function useAdminPendingRequestsCount(enabled: boolean) {
  const { data } = useApiQuery<PendingUserRequest[]>({
    endpoint: '/user-requests',
    method: 'GET',
    parameters: [['status', 'pending']],
    queryKey: ADMIN_PENDING_REQUESTS_COUNT_QUERY_KEY,
    enabled,
    // Another admin may have decided meanwhile, or a user withdrawn their request
    disableCache: true,
    showErrorNotification: false,
  });

  return useMemo(() => (data ?? []).reduce((count, request) => count + pendingRowsOf(request), 0), [data]);
}

// Reads the count again each time a User requests table is read, after an admin's decision too, so
// the sidebar never shows another number than the table next to it. The sidebar stays mounted while
// the admin moves around the portal, so it would not read the count again on its own.
export function useRefreshPendingRequestsCount(listUpdatedAt: number) {
  const queryClient = useQueryClient();

  useEffect(() => {
    if (listUpdatedAt) {
      void queryClient.invalidateQueries({ queryKey: ADMIN_PENDING_REQUESTS_COUNT_QUERY_KEY });
    }
  }, [listUpdatedAt, queryClient]);
}
