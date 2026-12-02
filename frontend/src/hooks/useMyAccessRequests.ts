import { useMemo } from 'react';
import type { PluginOwnAccessRequest, PluginQueryResult } from 'frontend-plugin-types';
import type { AccessRequestOwn, UserRequestOwn } from 'types/backend';
import { useApiQuery } from './useApiQuery';

export const MY_ACCESS_REQUESTS_QUERY_KEY = ['access-requests', 'mine'];

const isAccessRequest = (request: UserRequestOwn): request is AccessRequestOwn => request.kind === 'access';

// The signed-in user's own Access Requests (see ADR 0082), so a plugin knows which Datasets are
// already asked for. Their other kinds of User Request are left out (ADR 0087). No toast: a plugin that can't read them falls back to the 409 of a request.
// Read again each time a component starts using it, since an admin may have decided meanwhile, and
// loading until then, with no data: a list cached from before must not show for a moment, nor
// after a failed read.
export function useMyAccessRequests(): PluginQueryResult<PluginOwnAccessRequest[]> {
  const { data, isLoading, isFetchedAfterMount, isError, refetch } = useApiQuery<UserRequestOwn[]>({
    endpoint: '/user-requests/mine',
    method: 'GET',
    queryKey: MY_ACCESS_REQUESTS_QUERY_KEY,
    enabled: true,
    showErrorNotification: false,
    disableCache: true,
    // Not retried: the plugin falls back to the 409 of a request, so a failed read shouldn't keep it
    // loading for the seconds react-query's own retries take.
    retry: false,
  });

  const requests = useMemo(
    () =>
      data?.filter(isAccessRequest).map(request => ({
        id: request.id,
        status: request.status,
        createdAt: request.created_at,
        items: request.items.map(item => ({ dataset: { slug: item.dataset.slug, name: item.dataset.name }, status: item.status })),
      })),
    [data],
  );

  return { data: isFetchedAfterMount && !isError ? requests : undefined, isLoading: isLoading || !isFetchedAfterMount, isError, refetch };
}
