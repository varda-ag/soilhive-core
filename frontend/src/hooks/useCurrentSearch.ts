import { useMemo } from 'react';
import type { SavedSearchDTO } from 'types/backend';
import { joinAreaAndFilter } from '../domain/mapDescription';
import { parseMapLink } from '../domain/mapLink';
import useAvailabilityMap from './useAvailabilityMap';
import { useMapDescription } from './useMapDescription';
import { useMapLinkSearch } from './useMapLink';
import { useSavedSearches } from './useSavedSearches';

export type CurrentSearch = {
  // Home's state as a Map link; undefined while its Filters are being saved, or at the starting view
  mapLink?: string;
  // What a saved search of it is named at first: the Area name and the Filter description (SP-6149).
  // Empty with nothing selected, as the map view has no name to keep; undefined until the names load.
  summary?: string;
  // The Saved Search of this search's Filter, if there is one: the backend keeps one per Filter
  // (docs/adr/0094), so saving it again writes over that one
  savedSearch?: SavedSearchDTO;
};

/** The search the map shows, as it would be saved (SP-6150). */
export function useCurrentSearch(): CurrentSearch {
  const { selection } = useAvailabilityMap();
  const { areaName, filterDescription } = useMapDescription();
  const mapLinkSearch = useMapLinkSearch();
  const { data: savedSearches } = useSavedSearches();

  // The starting view's link is empty: it names no Filter to open again
  const mapLink = mapLinkSearch || undefined;

  const isSelected = selection.features.length > 0;
  const summary = !isSelected ? '' : filterDescription === undefined ? undefined : joinAreaAndFilter(areaName, filterDescription);

  const savedSearch = useMemo(() => {
    const filterId = mapLink ? parseMapLink(mapLink)?.filterId : undefined;
    return filterId ? savedSearches?.find(search => search.map_link.filter_id === filterId) : undefined;
  }, [mapLink, savedSearches]);

  return { mapLink, summary, savedSearch };
}
