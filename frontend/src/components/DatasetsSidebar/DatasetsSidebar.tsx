import { DatasetsSidebarHeader } from './DatasetsSidebarHeader/DatasetsSidebarHeader';
import { DatasetsSidebarSummary } from './DatasetsSidebarSummary/DatasetsSidebarSummary';
import { DatasetsList } from './DatasetsList/DatasetsList';
import { Button, PageSidebar } from 'components/UI';
import DownloadIcon from 'assets/icons/small-download-icon.svg?react';
import useDevice from 'hooks/useDevice';
import useAvailability from 'hooks/useAvailability';
import useAvailabilityMap from 'hooks/useAvailabilityMap';
import { useTranslation } from 'react-i18next';
import { Capability, EntitlementScope } from 'types/backend';
import { useEntitlements } from 'hooks/useEntitlementsHook';
import { useIsSignInRequiredToDownload } from 'hooks/useIsSignInRequiredToDownload';
import { SignInDialog } from 'components/SignInDialog/SignInDialog';

import styles from './DatasetsSidebar.module.scss';
import { ANALYTICS_CLICKS } from 'configuration/analytics';
import { useNavigate } from 'react-router';
import { useCallback, useMemo, useState } from 'react';

interface Props {
  isOpened: boolean;
  onClose: () => void;
}

export function DatasetsSidebar({ isOpened, onClose }: Props) {
  const { t } = useTranslation(['availability', 'common']);

  const { isDesktopLayout, isMobileDevice } = useDevice();
  const { availableDatasets, filterId, isLoadingFilterId, datasetFrontendFilters, datasetsSummary, isCoverageLoading, isDatasetsLoading } =
    useAvailability();
  const { selection, selectionType, locationName } = useAvailabilityMap();
  // As in a Map link: none when nothing is selected, so Explore and Download say "Map view"
  const linkedSelectionType = selection.features.length > 0 ? selectionType : undefined;
  const { can } = useEntitlements(EntitlementScope.DATASETS);
  const isSignInRequired = useIsSignInRequiredToDownload();
  const [isSignInDialogOpen, setIsSignInDialogOpen] = useState(false);

  const navigate = useNavigate();

  // The list comes from the coverage filter and updates at once on a "Data type" / "Data access"
  // change; filterId (passed to Explore/Download) is the full filter, which is stale during the
  // debounce, undefined while its POST is pending, and stays undefined if the POST fails
  const isFilterIdReady = !!filterId && !isLoadingFilterId;

  const previewDatasetIds = useMemo(
    () =>
      availableDatasets
        .filter(dataset => dataset.visibility === 'public' || can(Capability.PREVIEW, dataset.id))
        .map(dataset => dataset.id),
    [availableDatasets, can],
  );
  const downloadDatasetIds = useMemo(
    () =>
      availableDatasets
        .filter(dataset => dataset.visibility === 'public' || can(Capability.DOWNLOAD, dataset.id))
        .map(dataset => dataset.id),
    [availableDatasets, can],
  );

  const handleDownloadClick = () => {
    // The Datasets a signed-in user may download can differ, so they click again once back on the map
    if (isSignInRequired) {
      setIsSignInDialogOpen(true);
      return;
    }
    navigate({ pathname: '/download', search: `?${getSearchParams(downloadDatasetIds, { source: 'availability' }).toString()}` });
  };

  const getSearchParams = useCallback(
    (datasetIds: string[], { source }: { source?: 'availability' } = {}) => {
      const params = new URLSearchParams();
      if (source) {
        params.append('source', source);
      }
      if (linkedSelectionType) params.append('selectionType', linkedSelectionType);
      if (locationName) params.append('locationName', `${locationName}`);
      params.append('filterId', `${filterId}`);
      params.append('datasets', datasetIds.join(','));
      return params;
    },
    [linkedSelectionType, locationName, filterId],
  );

  return (
    <PageSidebar className={styles.DatasetsSidebar} isOpened={isOpened} position="right">
      <div className={styles.Wrapper}>
        {isDesktopLayout && <DatasetsSidebarHeader onClose={onClose} />}
        <DatasetsSidebarSummary
          datasetsSummary={datasetsSummary}
          isLoading={isCoverageLoading}
          isCountLoading={isDatasetsLoading && isCoverageLoading}
        />
        <DatasetsList />
        <div className={styles.Action}>
          <Button
            className={styles.PreviewButton}
            dataAnalytics={ANALYTICS_CLICKS.EXPLORE_BUTTON}
            type="secondary"
            isDisabled={!isFilterIdReady || previewDatasetIds.length === 0}
            onClick={() => {
              const searchParams = getSearchParams(previewDatasetIds);
              if (datasetFrontendFilters.type.length) {
                searchParams.append('dataset-types', datasetFrontendFilters.type.join(','));
              }
              navigate({ pathname: '/explore', search: `?${searchParams.toString()}` });
            }}
          >
            {t('datasets_sidebar.explore')}
          </Button>
          <Button
            className={styles.DownloadButton}
            dataAnalytics={ANALYTICS_CLICKS.DOWNLOAD_BUTTON}
            dataAnalyticsValue="map"
            isDisabled={!isFilterIdReady || isMobileDevice || downloadDatasetIds.length === 0}
            onClick={handleDownloadClick}
          >
            <DownloadIcon />
            {t('datasets_sidebar.download')}
          </Button>
        </div>
      </div>
      <SignInDialog visible={isSignInDialogOpen} onClose={() => setIsSignInDialogOpen(false)} />
    </PageSidebar>
  );
}
