import { createContext, useCallback, useEffect, useState, type ReactNode } from 'react';
import { queryOptions, useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import useNotifications from 'hooks/useNotifications';
import useTheme from 'hooks/useTheme';
import type { BackendStoredDataFilter } from 'types/backend';
import { clearRestoredPageState, peekRestoredPageState } from '../../auth/signinPageState';
import { BASE_PATH } from '../../configuration/basePath';
import { MAP_LINK_SIGNIN_STATE_KEY, parseMapLink, restoreMapLink } from '../../domain/mapLink';
import { applyMapLinkInPlace, setRestoredMapLink } from '../../utilities/restoredMapLink';
import { areaInfoPointOf } from '../../utilities/geo';
import { httpClient } from '../../api-client';
import { buildApiUrl } from '../../utilities/buildApiUrl';
import { QUERY_STALE_TIME } from '../../configuration/api';

export type OpenMapLinkOptions = {
  // Opens the area card on the link's selection, as a click in it would
  showAreaInfo?: boolean;
};

/**
 * Opens another Map link in place of Home's state, without loading the page again (a saved search,
 * SP-6150): what is picked now is cleared, and the link's state takes its place. If its Filters can't
 * be used, Home stays as it is, with a warning. Undefined outside a MapLinkGate.
 */
export const MapLinkOpenerContext = createContext<((search: string, options?: OpenMapLinkOptions) => Promise<void>) | undefined>(undefined);

// Home's own query, or the Map link a sign-in started off Home carried (docs/adr/0089)
function mapLinkSearchOfThisLoad(): string {
  const { pathname, search } = window.location;
  if (pathname === BASE_PATH || pathname === `${BASE_PATH}/`) return search;
  const carried = peekRestoredPageState(MAP_LINK_SIGNIN_STATE_KEY);
  return typeof carried === 'string' ? new URL(carried, window.location.origin).search : '';
}

// A Map link's Filter: null once it's gone (a 404), and no error notification, as the gate warns
// itself. The one read for both the page load's link and one opened in place, so its cache entry
// always holds the same shape.
async function fetchStoredFilter(id: string): Promise<BackendStoredDataFilter | null> {
  try {
    return await httpClient<BackendStoredDataFilter>({ url: buildApiUrl(`/data-filters/${id}`), method: 'GET' });
  } catch (error) {
    if ((error as { status?: number })?.status === 404) return null;
    throw error;
  }
}

const storedFilterQuery = (id: string | undefined) =>
  queryOptions({
    queryKey: ['data-filter', id],
    queryFn: () => fetchStoredFilter(id!),
    staleTime: QUERY_STALE_TIME,
    retry: 1,
  });

function useStoredFilter(id: string | undefined) {
  return useQuery({ ...storedFilterQuery(id), enabled: !!id });
}

/**
 * Opens the Map link this page load names: renders nothing until both its Filters have loaded, then
 * mounts the page on them, used as they are. If either can't be used, the page opens plain with a
 * warning, and no Filter is created from the link. Later links are opened in place
 * (MapLinkOpenerContext).
 */
export function MapLinkGate({ children }: { children: ReactNode }) {
  const { t } = useTranslation('common');
  const queryClient = useQueryClient();
  const { showNotification } = useNotifications();
  const { themeConfig, isLoadingThemeConfig } = useTheme();
  const [link] = useState(() => parseMapLink(mapLinkSearchOfThisLoad()));
  const [isReady, setIsReady] = useState(!link);
  const full = useStoredFilter(link?.filterId);
  const coverage = useStoredFilter(link?.coverageFilterId);

  const warnUnavailable = useCallback(
    () =>
      showNotification({
        id: 'map-link-unavailable',
        type: 'warning',
        title: t('map_link.unavailable_title'),
        message: t('map_link.unavailable_message'),
      }),
    [showNotification, t],
  );

  useEffect(() => clearRestoredPageState(MAP_LINK_SIGNIN_STATE_KEY), []);

  useEffect(() => {
    if (isReady || !link || isLoadingThemeConfig) return;
    const isBroken = !link.coverageFilterId || full.isError || coverage.isError;
    if (!isBroken && (full.isPending || coverage.isPending)) return;

    const restored =
      !isBroken && full.data && coverage.data ? restoreMapLink(link, full.data, coverage.data, themeConfig.daiConfig) : undefined;
    if (restored) {
      setRestoredMapLink(restored);
    } else {
      warnUnavailable();
    }
    setIsReady(true);
  }, [isReady, link, isLoadingThemeConfig, themeConfig.daiConfig, full, coverage, warnUnavailable]);

  const openMapLink = useCallback(
    async (search: string, { showAreaInfo }: OpenMapLinkOptions = {}) => {
      const opened = parseMapLink(search);
      if (!opened) return;
      const fetchFilter = (id: string | undefined) =>
        id ? queryClient.fetchQuery(storedFilterQuery(id)).catch(() => null) : Promise.resolve(null);
      const [openedFull, openedCoverage] = await Promise.all([fetchFilter(opened.filterId), fetchFilter(opened.coverageFilterId)]);

      const restored = openedFull && openedCoverage ? restoreMapLink(opened, openedFull, openedCoverage, themeConfig.daiConfig) : undefined;
      if (!restored) {
        warnUnavailable();
        return;
      }
      const [geometry] = restored.map.geometryFilter;
      const isSelected = restored.map.selection.features.length > 0;
      applyMapLinkInPlace(
        showAreaInfo && isSelected && geometry
          ? { ...restored, map: { ...restored.map, selectedPoint: areaInfoPointOf(geometry) } }
          : restored,
      );
    },
    [queryClient, themeConfig.daiConfig, warnUnavailable],
  );

  return <MapLinkOpenerContext.Provider value={openMapLink}>{isReady ? <>{children}</> : null}</MapLinkOpenerContext.Provider>;
}
