import { useEffect, useMemo } from 'react';
import { hashKey } from '@tanstack/react-query';
import { useLocation, useNavigate } from 'react-router';
import { buildMapLinkSearch, MAP_LINK_PARAMS } from '../domain/mapLink';
import useAvailability from './useAvailability';
import useAvailabilityMap from './useAvailabilityMap';
import useTheme from './useTheme';

const isSameBox = (a: number[], b: number[]) => a.length === b.length && a.every((value, index) => value === b[index]);

/**
 * Home's state as a Map link's query, without the `?` (docs/adr/0089): '' while it is the theme's
 * starting view, so a plain `/` stays plain, and undefined while a Filter's id is not known yet.
 */
export function useMapLinkSearch(): string | undefined {
  const { selection, boundingBox, selectionType, locationName, isDaiEnabled } = useAvailabilityMap();
  const {
    filterId,
    coverageFilterId,
    isLoadingFilterId,
    isLoadingPartialFilter,
    datasetFilters,
    selectedDatasets,
    isAllSelected,
    searchValue,
  } = useAvailability();
  const { themeConfig } = useTheme();

  return useMemo(() => {
    if (!filterId || !coverageFilterId || isLoadingFilterId || isLoadingPartialFilter) return undefined;
    const isSelected = selection.features.length > 0;
    const isStartingView =
      !isSelected &&
      isSameBox(boundingBox, themeConfig.initialBbox) &&
      !!isDaiEnabled === !!(themeConfig.daiConfig?.isEnabled && themeConfig.daiConfig?.defaultValue) &&
      hashKey([datasetFilters]) === hashKey([{}]) &&
      !selectedDatasets.length &&
      !isAllSelected &&
      !searchValue;
    if (isStartingView) return '';
    return buildMapLinkSearch({
      filterId,
      coverageFilterId,
      boundingBox,
      selectionType: isSelected ? selectionType : undefined,
      locationName,
      selectedDatasets,
      isAllSelected,
      searchValue,
      isDaiEnabled: !!isDaiEnabled,
    });
  }, [
    filterId,
    coverageFilterId,
    isLoadingFilterId,
    isLoadingPartialFilter,
    selection,
    boundingBox,
    selectionType,
    locationName,
    isDaiEnabled,
    datasetFilters,
    selectedDatasets,
    isAllSelected,
    searchValue,
    themeConfig,
  ]);
}

/** Home's path as a Map link, for a link or a Back that leads to it; '/' until it is known. */
export function useMapLinkPath(): string {
  const search = useMapLinkSearch();
  return search ? `/?${search}` : '/';
}

/**
 * Keeps Home's URL a Map link of what it shows, replacing the history entry so Back still leaves
 * Home. Only written: the URL is read once, by MapLinkGate, when the page loads.
 */
export function useMapLinkWriter(): void {
  const search = useMapLinkSearch();
  const { search: currentSearch } = useLocation();
  const navigate = useNavigate();

  useEffect(() => {
    if (search === undefined) return;
    const next = search ? `?${search}` : '';
    if (next === currentSearch) return;
    // Params that are no Map link's, like `utm_source`, stay until the visitor changes something
    if (!search && !MAP_LINK_PARAMS.some(name => new URLSearchParams(currentSearch).has(name))) return;
    navigate({ search: next }, { replace: true, preventScrollReset: true });
  }, [search, currentSearch, navigate]);
}
