import type { UserRequestOwn } from 'types/backend';
import { useApiQuery } from './useApiQuery';
import { MY_ACCESS_REQUESTS_QUERY_KEY } from './useMyAccessRequests';

// The signed-in user's own User Requests of every kind, newest first as the backend sends them, for
// their profile page. Read again each time a tab opens, since an admin may have answered meanwhile,
// and loading until then: a list cached from an earlier visit, or by the map's Access popup on the
// same key, would show answered requests as pending. No toast: the page says the read failed.
export function useMyUserRequests() {
  const { data, isLoading, isFetchedAfterMount, isError } = useApiQuery<UserRequestOwn[]>({
    endpoint: '/user-requests/mine',
    method: 'GET',
    queryKey: MY_ACCESS_REQUESTS_QUERY_KEY,
    enabled: true,
    showErrorNotification: false,
    disableCache: true,
  });

  return {
    requests: isFetchedAfterMount && !isError ? data : undefined,
    // Not loading while the list is read again later, e.g. after a delete: the table stays meanwhile
    isLoading: isLoading || !isFetchedAfterMount,
    isError,
  };
}
