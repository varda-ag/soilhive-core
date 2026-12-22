import { useMemo } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { SavedSearchCreateBody, SavedSearchDTO, SavedSearchUpdateBody } from 'types/backend';
import { useRequest } from '../api-client';
import { BACKEND_BASE_URL } from '../configuration/api';
import { useAuthContext } from '../auth/AuthContextProvider';
import { toSavedMapLink } from '../domain/mapLink';

// The signed-in user's Saved Searches (SP-6150), from /saved-searches (SP-6147, docs/adr/0094)

export const SAVED_SEARCHES_QUERY_KEY = ['saved-searches'];

// The longest name the backend takes
export const SAVED_SEARCH_NAME_MAX_LENGTH = 200;

const ENDPOINT = `${BACKEND_BASE_URL}/saved-searches`;

// A failed change is told where it was asked for (the form, the list), and a 409 may be no failure
const quiet = { showErrorNotification: false };

function useSavedSearchesApi() {
  const { request } = useRequest();

  return useMemo(
    () => ({
      list: async () => ((await request({ url: ENDPOINT, method: 'GET' })) ?? []) as SavedSearchDTO[],
      create: async (body: SavedSearchCreateBody) => (await request({ url: ENDPOINT, method: 'POST', body, ...quiet })) as SavedSearchDTO,
      update: async (id: string, body: SavedSearchUpdateBody) =>
        (await request({ url: `${ENDPOINT}/${id}`, method: 'PATCH', body, ...quiet })) as SavedSearchDTO,
      remove: async (id: string) => {
        await request({ url: `${ENDPOINT}/${id}`, method: 'DELETE', ...quiet });
      },
    }),
    [request],
  );
}

const newestFirst = (a: SavedSearchDTO, b: SavedSearchDTO) => b.created_at.localeCompare(a.created_at);
// At module level, so the sorted list is made again only when the data changes
const sortNewestFirst = (searches: SavedSearchDTO[]) => [...searches].sort(newestFirst);

/** The signed-in user's Saved Searches, newest first. Nothing is asked for a guest. */
export function useSavedSearches() {
  const { isAuthenticated } = useAuthContext();
  const api = useSavedSearchesApi();

  return useQuery({
    queryKey: SAVED_SEARCHES_QUERY_KEY,
    queryFn: api.list,
    enabled: isAuthenticated,
    select: sortNewestFirst,
  });
}

/**
 * The Saved Searches the map's filter panel lists (`show_in_filter_panel`; the profile lists them all).
 * Empty for a guest and until the list has loaded: the panel shows no "Saved searches" without any.
 */
export function useFilterPanelSavedSearches(): SavedSearchDTO[] {
  const { data } = useSavedSearches();
  return useMemo(() => (data ?? []).filter(search => search.show_in_filter_panel), [data]);
}

export type SaveSearchInput = {
  name: string;
  // Listed in the map's filter panel
  showInFilterPanel: boolean;
  // Home's Map link, as its URL writes it
  mapLink: string;
  // The Saved Search to write over; a new one is made without it
  id?: string;
};

// The id of the Saved Search a 409 Conflict says already keeps this Filter
const alreadySavedId = (error: unknown): string | undefined => {
  const { status, raw } = (error ?? {}) as { status?: number; raw?: { saved_search_id?: unknown } };
  return status === 409 && typeof raw?.saved_search_id === 'string' ? raw.saved_search_id : undefined;
};

/**
 * Saves the map's search as a new Saved Search, or writes its name, filter panel choice and search
 * over the one with the given id. One saved meanwhile for the same Filter (another tab) is written
 * over too, as the backend keeps one per Filter. Rejects with the backend's error, e.g. a 429 at the
 * limit.
 */
export function useSaveSearch() {
  const queryClient = useQueryClient();
  const api = useSavedSearchesApi();

  return useMutation({
    mutationFn: async ({ id, name, showInFilterPanel, mapLink }: SaveSearchInput) => {
      const map_link = toSavedMapLink(mapLink);
      if (!map_link) throw new Error('The map has no link to save');
      const body = { name, show_in_filter_panel: showInFilterPanel, map_link };
      if (id) return api.update(id, body);
      try {
        return await api.create(body);
      } catch (error) {
        const savedId = alreadySavedId(error);
        if (!savedId) throw error;
        return api.update(savedId, body);
      }
    },
    onSettled: () => queryClient.invalidateQueries({ queryKey: SAVED_SEARCHES_QUERY_KEY }),
  });
}

export function useDeleteSavedSearch() {
  const queryClient = useQueryClient();
  const api = useSavedSearchesApi();

  return useMutation({
    mutationFn: (id: string) => api.remove(id),
    // Off the list at once: if reading it again fails, the list already read is what stays on the page
    onSuccess: (_, id) =>
      queryClient.setQueryData<SavedSearchDTO[]>(SAVED_SEARCHES_QUERY_KEY, searches => searches?.filter(search => search.id !== id)),
    onSettled: () => queryClient.invalidateQueries({ queryKey: SAVED_SEARCHES_QUERY_KEY }),
  });
}

/** Lists a Saved Search in the map's filter panel, or stops listing it there (the profile, SP-6151). */
export function useSavedSearchFilterPanelToggle() {
  const queryClient = useQueryClient();
  const api = useSavedSearchesApi();

  return useMutation({
    mutationFn: ({ id, showInFilterPanel }: { id: string; showInFilterPanel: boolean }) =>
      api.update(id, { show_in_filter_panel: showInFilterPanel }),
    // In the list at once, as for a deletion
    onSuccess: updated =>
      queryClient.setQueryData<SavedSearchDTO[]>(SAVED_SEARCHES_QUERY_KEY, searches =>
        searches?.map(search => (search.id === updated.id ? updated : search)),
      ),
    onSettled: () => queryClient.invalidateQueries({ queryKey: SAVED_SEARCHES_QUERY_KEY }),
  });
}
