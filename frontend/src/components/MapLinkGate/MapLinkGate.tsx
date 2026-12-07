import { useEffect, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { useApiQuery } from 'hooks/useApiQuery';
import useNotifications from 'hooks/useNotifications';
import useTheme from 'hooks/useTheme';
import type { BackendStoredDataFilter } from 'types/backend';
import { clearRestoredPageState, peekRestoredPageState } from '../../auth/signinPageState';
import { BASE_PATH } from '../../configuration/basePath';
import { MAP_LINK_SIGNIN_STATE_KEY, parseMapLink, restoreMapLink } from '../../domain/mapLink';
import { setRestoredMapLink } from '../../utilities/restoredMapLink';

// Home's own query, or the Map link a sign-in started off Home carried (docs/adr/0089)
function mapLinkSearchOfThisLoad(): string {
  const { pathname, search } = window.location;
  if (pathname === BASE_PATH || pathname === `${BASE_PATH}/`) return search;
  const carried = peekRestoredPageState(MAP_LINK_SIGNIN_STATE_KEY);
  return typeof carried === 'string' ? new URL(carried, window.location.origin).search : '';
}

function useStoredFilter(id: string | undefined) {
  return useApiQuery<BackendStoredDataFilter | null>({
    endpoint: `/data-filters/${id}`,
    method: 'GET',
    queryKey: ['data-filter', id],
    enabled: !!id,
    notFoundAsNull: true,
    showErrorNotification: false,
    retry: 1,
  });
}

/**
 * Opens the Map link this page load names: renders nothing until both its Filters have loaded, then
 * mounts the page on them, used as they are. If either can't be used, the page opens plain with a
 * warning, and no Filter is created from the link.
 */
export function MapLinkGate({ children }: { children: ReactNode }) {
  const { t } = useTranslation('common');
  const { showNotification } = useNotifications();
  const { themeConfig, isLoadingThemeConfig } = useTheme();
  const [link] = useState(() => parseMapLink(mapLinkSearchOfThisLoad()));
  const [isReady, setIsReady] = useState(!link);
  const full = useStoredFilter(link?.filterId);
  const coverage = useStoredFilter(link?.coverageFilterId);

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
      showNotification({
        id: 'map-link-unavailable',
        type: 'warning',
        title: t('map_link.unavailable_title'),
        message: t('map_link.unavailable_message'),
      });
    }
    setIsReady(true);
  }, [isReady, link, isLoadingThemeConfig, themeConfig.daiConfig, full, coverage, showNotification, t]);

  return isReady ? <>{children}</> : null;
}
