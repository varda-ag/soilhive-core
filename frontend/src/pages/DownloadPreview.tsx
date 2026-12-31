import { useEffect, useMemo, useState } from 'react';
import { Button } from 'components/UI';
import styles from './DownloadPreview.module.scss';
import { useAreaName } from 'hooks/useMapDescription';
import DownloadDataSummary, { type CurrentSelection } from 'components/DownloadDataSummary/DownloadDataSummary';
import DownloadIcon from 'assets/icons/small-download-icon.svg?react';
import ArrowLeftIcon from 'assets/icons/arrow-left-icon.svg?react';
import classNames from 'classnames';
import DownloadPreviewDataSection from 'components/DownloadPreview/DownloadPreviewDataSection/DownloadPreviewDataSection';
import { useSoilData } from 'hooks/useSoilData';
import { useDataFilterQuery } from 'hooks/useDataFilterQuery';
import { useFilteredCoverageQuery } from 'hooks/useFilteredCoverageQuery';
import type { PreviewFilters } from 'types/downloadPreview';
import { computeDatasetSummary, depthRange, parseSelectionType } from '../domain';
import type { Nullable } from 'primereact/ts-helpers';
import type { Feature, GeoJsonProperties, MultiPolygon, Point, Polygon } from 'geojson';
import { useNavigate, useSearchParams } from 'react-router';
import { backendToLocalFrontendDate } from '../utilities/date';
import { useTranslation } from 'react-i18next';

import { useDownloadPreview } from 'hooks/useDownloadPreview';

import useDevice from 'hooks/useDevice';
import { useIsSignInRequiredToDownload } from 'hooks/useIsSignInRequiredToDownload';
import { useGoBack } from 'hooks/useGoBack';
import { useMapLinkPath } from 'hooks/useMapLink';
import { SignInDialog } from 'components/SignInDialog/SignInDialog';
import { VardaFoundationAttribution } from 'components/VardaFoundationAttribution/VardaFoundationAttribution';
import { ANALYTICS_CLICKS } from 'configuration/analytics';

const MAXIMUM_SOIL_DATA_PER_REQUEST = 100;

function DownloadPreview() {
  const navigate = useNavigate();
  const { t } = useTranslation(['download', 'common']);
  const { isMobileDevice } = useDevice();
  const isSignInRequired = useIsSignInRequiredToDownload();
  const [isSignInDialogOpen, setIsSignInDialogOpen] = useState(false);
  // The map keeps its selection, restored after a sign-in too: Home's state is its Map link (docs/adr/0089)
  const goBack = useGoBack(useMapLinkPath());

  const [searchParams] = useSearchParams();
  // No selectionType when nothing was selected on the map
  const selectionType = parseSelectionType(searchParams.get('selectionType'));
  const locationName = searchParams.get('locationName') ?? undefined;
  const areaName = useAreaName(selectionType, locationName);
  const filterId = searchParams.get('filterId') ?? null;
  const datasetsParam = searchParams.get('datasets') ?? undefined;
  const datasetsIds = useMemo(() => (datasetsParam ? datasetsParam.split(',') : []), [datasetsParam]);
  const datasetTypesParam = searchParams.get('dataset-types') ?? undefined;
  const datasetTypesParams = useMemo(() => (datasetTypesParam ? datasetTypesParam.split(',') : []), [datasetTypesParam]);

  const {
    datasetsSummary,
    availableFixedDatasets,
    availabilitySelectedFilters,
    availabilityFilteredSoilProperties,
    selectedDatasets,
    setSelectedDatasets,
    geometryFilter,
    filterGroups,
    isLoading: isDownloadPreviewLoading,
    isSelectedDatasetRaster,
  } = useDownloadPreview({ filterId, datasetsIds, datasetTypesParams });

  const [summaryExpanded, setSummaryExpanded] = useState(false);
  const [selectedFeature, setSelectedFeature] = useState<Feature<Point | Polygon | MultiPolygon, GeoJsonProperties>>();
  const [sort, setSort] = useState<string>();

  const availableSoilProperties = useMemo(() => {
    const soilPropertiesIds = [
      ...new Set(
        availableFixedDatasets.filter(dataset => selectedDatasets.includes(dataset.id)).flatMap(dataset => dataset.soil_properties ?? []),
      ),
    ];
    return availabilityFilteredSoilProperties
      .filter(soilProperty => soilPropertiesIds.includes(soilProperty.id))
      .sort((a, b) => a.property_name.localeCompare(b.property_name, 'en', { sensitivity: 'base' }));
  }, [availableFixedDatasets, availabilityFilteredSoilProperties, selectedDatasets]);

  const [filters, setFilters] = useState<PreviewFilters>({
    soil_properties: availableSoilProperties?.[0]?.id ? [availableSoilProperties[0].id] : [],
  });

  // Synchronously resolve the effective soil property so `enabled` is true on the same render
  // that `availableSoilProperties` first becomes non-empty, closing the async-effect gap.
  const effectiveSoilProperties = useMemo(() => {
    const currentId = filters.soil_properties[0];
    if (currentId && availableSoilProperties.some(p => p.id === currentId)) return filters.soil_properties;
    const firstId = availableSoilProperties[0]?.id;
    return firstId ? [firstId] : [];
  }, [filters.soil_properties, availableSoilProperties]);

  useEffect(() => {
    const selectedSoilPropertyId = filters.soil_properties[0];
    // The user has selected another dataset, so the list of available soil properties has changed. If the selected soil
    // property is not available in the newly selected dataset, then we select the first available soil property of the
    // newly selected dataset, otherwise we maintain the selection.
    if (!availableSoilProperties.some(soilProperty => soilProperty.id === selectedSoilPropertyId)) {
      const firstAvailableId = availableSoilProperties?.[0]?.id;
      const nextSoilProperties = firstAvailableId ? [firstAvailableId] : [];
      if (JSON.stringify(filters.soil_properties) !== JSON.stringify(nextSoilProperties)) {
        setFilters(prevFilters => ({
          ...prevFilters,
          soil_properties: nextSoilProperties,
        }));
      }
    }
  }, [availableSoilProperties, filters.soil_properties]);

  const parameters = {
    geometries: geometryFilter,
    parameters: {
      ...(availabilitySelectedFilters?.filter.parameters ?? {}),
      ...filters,
      soil_properties: effectiveSoilProperties,
    },
  };

  const { filterId: downloadPreviewFilterId, isLoading: isLoadingFilter } = useDataFilterQuery(
    parameters,
    effectiveSoilProperties.length > 0,
    0, // No debounce
  );

  // Raster Datasets have no soil samples, so their selection has no count to show
  const currentSelectionFilterId = isSelectedDatasetRaster || isLoadingFilter ? undefined : downloadPreviewFilterId;
  const {
    data: currentSelectionCoverage,
    isLoading: isCurrentSelectionCoverageLoading,
    isError: isCurrentSelectionCoverageError,
  } = useFilteredCoverageQuery(currentSelectionFilterId);

  const selectedDataset = availableFixedDatasets.find(dataset => dataset.id === selectedDatasets[0]);
  const currentSelection: CurrentSelection | undefined =
    selectedDataset && !isSelectedDatasetRaster
      ? {
          datasetName: selectedDataset.name,
          soilPropertyName: availableSoilProperties.find(property => property.id === effectiveSoilProperties[0])?.property_name,
          depth: depthRange(parameters.parameters),
          period: periodLabel(parameters.parameters),
          // Unknown when the count failed to load. A Dataset the coverage leaves out has no matching samples.
          soilSamples: isCurrentSelectionCoverageError
            ? undefined
            : (currentSelectionCoverage?.datasets.find(dataset => dataset.id === selectedDataset.id)?.dataset_layer_count ?? 0),
          isLoading: isLoadingFilter || isCurrentSelectionCoverageLoading,
        }
      : undefined;

  const { min_sampling_date, max_sampling_date, min_depth, max_depth, depth_ranges } = availabilitySelectedFilters?.filter.parameters ?? {};

  const fixedCalendarRange =
    min_sampling_date && max_sampling_date
      ? [backendToLocalFrontendDate(min_sampling_date), backendToLocalFrontendDate(max_sampling_date)]
      : null;
  // The opening Filter's depth locks the dropdown. Its depth_ranges must: the dropdown sends min_depth/max_depth, and the
  // API refuses a Filter with both (until the dropdown picks Standard Depth Ranges itself)
  const fixedDepth: Nullable<string> = depth_ranges
    ? (depthRange({ depth_ranges }) ?? null)
    : min_depth != null && max_depth != null
      ? `${min_depth}cm - ${max_depth}cm`
      : null;

  const { globalDateStart, globalDateEnd /*globalMinDepth, globalMaxDepth*/ } = computeDatasetSummary(availableFixedDatasets);
  const calendarMinMaxRange: [Date | undefined, Date | undefined] =
    globalDateStart && globalDateEnd
      ? [backendToLocalFrontendDate(globalDateStart), backendToLocalFrontendDate(globalDateEnd)]
      : [undefined, undefined];

  // Implementation of min/max depth range where it changes with the datasets available
  // const depthMinMaxRange: [number | undefined, number | undefined] =
  //   globalMinDepth !== null && globalMaxDepth !== null ? [globalMinDepth, globalMaxDepth] : [undefined, undefined];

  // Implementation of min/max depth range where it stays the same that was in availability page
  const depthMinMaxRange: [number | undefined, number | undefined] =
    datasetsSummary.globalMinDepth !== null && datasetsSummary.globalMaxDepth !== null
      ? [datasetsSummary.globalMinDepth, datasetsSummary.globalMaxDepth]
      : [undefined, undefined];

  const {
    allData,
    isLoading: isDataLoading,
    loadMore,
  } = useSoilData({
    selectedDatasets,
    availableDatasets: availableFixedDatasets.map(dataset => dataset.id),
    // While a new /data-filters request is pending, `downloadPreviewFilterId` is the previous filter's.
    // Without this gate, a Dataset change (which also changes the filter's soil properties) would send
    // one /soil-data request with the stale filter and one with the fresh.
    filterId: isLoadingFilter ? undefined : downloadPreviewFilterId,
    limit: MAXIMUM_SOIL_DATA_PER_REQUEST + 1,
    // Raster rows come in a fixed order (docs/adr/0045), so a raster Dataset's table is not sortable
    sort: isSelectedDatasetRaster ? undefined : sort,
  });

  const [selectedTab, setSelectedTab] = useState<'summary' | 'availability'>('summary');

  const navigateToDownload = () => {
    if (isSignInRequired) {
      setIsSignInDialogOpen(true);
      return;
    }
    const params = new URLSearchParams();
    params.append('source', 'explore');
    if (selectionType) params.append('selectionType', selectionType);
    if (locationName) params.append('locationName', `${locationName}`);
    params.append('filterId', `${filterId}`);
    params.append('datasets', availableFixedDatasets.map(dataset => dataset.id).join(','));
    navigate({ pathname: '/download', search: `?${params.toString()}` });
  };

  return (
    <div className={styles.Availability}>
      <div className={styles.Header}>
        <div className={styles.Titles}>
          <span className={styles.Title}>{t('download_preview.page_title')}</span>
          <span className={styles.SubTitle}>{t('download_preview.page_subtitle')}</span>
        </div>
        <div className={styles.Buttons}>
          <Button dataTestId="download-preview-back-button" className={styles.BackButton} type="secondary" onClick={goBack}>
            <ArrowLeftIcon />
            {t('download_preview.back')}
          </Button>
          <Button
            type="primary"
            className={styles.DownloadButton}
            dataAnalytics={ANALYTICS_CLICKS.DOWNLOAD_BUTTON}
            dataAnalyticsValue="explore"
            isDisabled={isMobileDevice}
            onClick={navigateToDownload}
          >
            <DownloadIcon />
            {t('download_preview.download_button')}
          </Button>
        </div>
      </div>
      <div className={styles.Content}>
        <div className={classNames(styles.Sidebar, { [styles.HideInMobile]: selectedTab !== 'summary' })}>
          <DownloadDataSummary
            selectionType={selectionType}
            selectedFeature={selectedFeature}
            geometryFeature={
              geometryFilter
                ? {
                    type: 'FeatureCollection',
                    features: geometryFilter.map(geometry => ({ geometry })),
                  }
                : undefined
            }
            areaName={areaName}
            dataPoints={datasetsSummary.dataPoints}
            rasterLayers={datasetsSummary.layers}
            filterGroups={filterGroups}
            currentSelection={currentSelection}
            expanded={summaryExpanded}
            onExpandClicked={newExpanded => setSummaryExpanded(newExpanded)}
          />
          <VardaFoundationAttribution className={styles.Attribution} />
        </div>
        <div className={classNames(styles.Data, { [styles.HideInMobile]: selectedTab !== 'availability' })}>
          <DownloadPreviewDataSection
            datasets={availableFixedDatasets}
            selectedDatasets={selectedDatasets}
            isRasterDataset={isSelectedDatasetRaster}
            onDatasetsChange={setSelectedDatasets}
            soilProperties={availableSoilProperties}
            calendarMinMaxRange={calendarMinMaxRange}
            fixedCalendarRange={fixedCalendarRange}
            depthMinMaxRange={depthMinMaxRange}
            fixedDepth={fixedDepth}
            filters={filters}
            onFiltersChange={setFilters}
            data={allData}
            isDataLoading={isLoadingFilter || isDataLoading || isDownloadPreviewLoading}
            onTableSort={setSort}
            onTableLastPage={loadMore}
            onFeatureSelected={feature => {
              setSummaryExpanded(true);
              setSelectedFeature(feature);
            }}
          />
        </div>
      </div>
      <div className={styles.TabsHeader}>
        <Button
          type="custom"
          className={classNames({ [styles.SelectedTabButton]: selectedTab === 'summary' })}
          onClick={() => setSelectedTab('summary')}
        >
          {t('download_preview.tab_summary')}
        </Button>
        <Button
          type="custom"
          className={classNames({ [styles.SelectedTabButton]: selectedTab === 'availability' })}
          onClick={() => setSelectedTab('availability')}
        >
          {t('download_preview.tab_table')}
        </Button>
      </div>
      <SignInDialog visible={isSignInDialogOpen} onClose={() => setIsSignInDialogOpen(false)} />
    </div>
  );
}

// Months, as the date filter picks them, e.g. "02-2015 / 05-2025"
function periodLabel({
  min_sampling_date,
  max_sampling_date,
}: {
  min_sampling_date?: string;
  max_sampling_date?: string;
}): string | undefined {
  const month = (date: string) => `${date.slice(5, 7)}-${date.slice(0, 4)}`;
  return min_sampling_date && max_sampling_date ? `${month(min_sampling_date)} / ${month(max_sampling_date)}` : undefined;
}

export default DownloadPreview;
