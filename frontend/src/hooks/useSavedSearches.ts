import { useMutation, useQueryClient } from '@tanstack/react-query';
import type { SavedSearch } from 'types/backend';
import { useRequest } from '../api-client';
import { BACKEND_BASE_URL } from '../configuration/api';
import { useApiQuery } from './useApiQuery';

export const SAVED_SEARCHES_QUERY_KEY = ['saved-searches'];

const savedSearchUrl = (id: string) => `${BACKEND_BASE_URL}/saved-searches/${encodeURIComponent(id)}`;

// The signed-in user's own Saved Searches (docs/adr/0094), newest first as the backend sends them.
// Read again each time a page opens it, since the map may have saved one meanwhile, and loading
// until then: a list cached from an earlier visit would show what is gone. No toast: the page says
// the read failed.
export function useSavedSearches() {
  const { data, isLoading, isFetchedAfterMount, isError } = useApiQuery<SavedSearch[]>({
    endpoint: '/saved-searches',
    method: 'GET',
    queryKey: SAVED_SEARCHES_QUERY_KEY,
    enabled: true,
    showErrorNotification: false,
    disableCache: true,
  });

  return {
    savedSearches: isFetchedAfterMount && !isError ? data : undefined,
    // Not loading while the list is read again later, e.g. after a change: the table stays meanwhile
    isLoading: isLoading || !isFetchedAfterMount,
    isError,
  };
}

// The list is read again after a change, whether it worked or not: a 404 Not Found means another tab
// deleted the Saved Search. Returned, so a change only resolves once the list shows it.
function useSavedSearchMutation<TVariables>(
  mutate: (request: ReturnType<typeof useRequest>['request'], variables: TVariables) => Promise<unknown>,
) {
  const queryClient = useQueryClient();
  const { request } = useRequest();

  return useMutation({
    mutationFn: (variables: TVariables) => mutate(request, variables),
    onSettled: () => queryClient.invalidateQueries({ queryKey: SAVED_SEARCHES_QUERY_KEY }),
  });
}

// Lists a Saved Search in the map's filter panel, or stops listing it there. No toast: the caller
// says what went wrong.
export function useSavedSearchFilterPanelToggle() {
  return useSavedSearchMutation((request, { id, showInFilterPanel }: { id: string; showInFilterPanel: boolean }) =>
    request({
      url: savedSearchUrl(id),
      method: 'PATCH',
      body: { show_in_filter_panel: showInFilterPanel },
      showErrorNotification: false,
    }),
  );
}

// Deletes a Saved Search; its Filters stay. No toast: the caller says what went wrong. Sent without a
// body, which a DELETE doesn't take.
export function useSavedSearchDelete() {
  return useSavedSearchMutation((request, id: string) =>
    request({ url: savedSearchUrl(id), method: 'DELETE', showErrorNotification: false }),
  );
}
