import { useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import type { SavedSearchDTO } from 'types/backend';
import { areaName, describeFilter, type FilterNames } from '../domain/mapDescription';
import { savedMapLinkSearch } from '../domain/mapLink';
import { useFilterNames } from './useFilterDescription';
import { useSavedSearches } from './useSavedSearches';

// One of the user's own Saved Searches, as their profile page lists them (SP-6151)
export interface MySavedSearchRow {
  id: string;
  name: string;
  // The Area name: the place searched for, or "My polygon", "My map cell", "Map view"
  location: string;
  areaM2: number;
  // The Filter description; empty when the search filters nothing but its area
  filtersApplied: string;
  createdAt: string;
  showInFilterPanel: boolean;
  // The full Filter, whose geometries are the search's area
  filterId: string;
  // Home's query that opens it
  mapLinkSearch: string;
}

const rowOf = (savedSearch: SavedSearchDTO, t: (key: string) => string, names: FilterNames): MySavedSearchRow => ({
  id: savedSearch.id,
  name: savedSearch.name,
  location: areaName(t, savedSearch.map_link.selection_type ?? undefined, savedSearch.map_link.location_name ?? undefined),
  areaM2: savedSearch.area_m2,
  filtersApplied: describeFilter(savedSearch.parameters ?? {}, names),
  createdAt: savedSearch.created_at,
  showInFilterPanel: savedSearch.show_in_filter_panel,
  filterId: savedSearch.map_link.filter_id,
  mapLinkSearch: savedMapLinkSearch(savedSearch.map_link),
});

// The signed-in user's own Saved Searches, newest first, each described as the map describes it.
// Loading until the names of the filters have loaded too, and while offline with nothing read yet.
// An error only without a list to show: one already read stays when reading it again fails.
export function useMySavedSearchRows() {
  const { t } = useTranslation('common');
  const { data: savedSearches, isPending, isLoadingError } = useSavedSearches();
  const names = useFilterNames();

  const rows = useMemo(
    () => (savedSearches && names ? savedSearches.map(savedSearch => rowOf(savedSearch, key => t(key), names)) : []),
    [savedSearches, names, t],
  );

  return { rows, isLoading: isPending || (!isLoadingError && !names), isError: isLoadingError };
}
