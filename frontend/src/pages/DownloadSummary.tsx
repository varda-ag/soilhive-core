import { useState } from 'react';
import useDevice from 'hooks/useDevice';
import { Button } from 'components/UI';
import styles from './DownloadSummary.module.scss';
import ArrowLeftIcon from 'assets/icons/arrow-left-icon.svg?react';
import DownloadIcon from 'assets/icons/download-icon.svg?react';
import { useNavigate, useSearchParams } from 'react-router';
import { Checkbox } from 'primereact/checkbox';
import { useDownloadSummary, type DownloadSummaryDataset } from 'hooks/useDownloadSummary';
import DownloadDataSummary from 'components/DownloadDataSummary/DownloadDataSummary';
import classNames from 'classnames';
import { useTranslation } from 'react-i18next';
import CloudDownload from 'assets/images/cloud-download.svg?react';
import CheckIcon from 'assets/icons/small-check-mark-icon.svg?react';
import { Dropdown, type DropdownChangeEvent } from 'primereact/dropdown';
import { PrimeReactProvider } from 'primereact/api';
import { DataTable } from 'primereact/datatable';
import { Column } from 'primereact/column';
import useDownloads from 'hooks/useDownloads';
import { useIsSignInRequiredToDownload } from 'hooks/useIsSignInRequiredToDownload';
import { SignInDialog } from 'components/SignInDialog/SignInDialog';
import { useOnceDefined } from 'hooks/useOnceDefined';
import { useGoBack } from 'hooks/useGoBack';
import { useMapLinkPath } from 'hooks/useMapLink';
import { useAreaName } from 'hooks/useMapDescription';
import { parseSelectionType } from '../domain';
import { useRestoredPageState } from '../auth/signinPageState';
import Skeleton from 'react-loading-skeleton';
import { GISDataType } from '../types/backend';
import { VardaFoundationAttribution } from 'components/VardaFoundationAttribution/VardaFoundationAttribution';
import { TERMS_OF_USE_ROUTE } from 'configuration/routes';
import { withBasePath } from 'configuration/basePath';
import { ANALYTICS_CLICKS, ANALYTICS_EVENTS } from 'configuration/analytics';
import { trackEvent } from 'utilities/analytics';

// console.debug(numberFormatter.format(1234567));
// Output: "1.234.567"
const numberFormatter = new Intl.NumberFormat('de-DE');

export type FormatOption = { id: string; name: string; formats: string[] };

export const VECTOR_FORMAT_OPTIONS: FormatOption[] = [
  { id: 'csv', name: 'CSV', formats: ['csv'] },
  { id: 'gpkg', name: 'Geopackage', formats: ['gpkg'] },
  { id: 'geojson', name: 'GeoJSON', formats: ['geojson'] },
  { id: 'shp', name: 'Shapefile', formats: ['shp'] },
  { id: 'xlsx', name: 'XLSX', formats: ['xlsx'] },
];

export const RASTER_FORMAT_OPTIONS: FormatOption[] = [
  { id: 'tiff', name: 'Geotiff', formats: ['tiff'] },
  { id: 'gpkg', name: 'Geopackage', formats: ['gpkg'] },
];

export const MIXED_FORMAT_OPTIONS: FormatOption[] = [
  { id: 'csv+tiff', name: 'CSV + Geotiff', formats: ['csv', 'tiff'] },
  { id: 'gpkg', name: 'Geopackage', formats: ['gpkg'] },
  { id: 'geojson+tiff', name: 'GeoJSON + Geotiff', formats: ['geojson', 'tiff'] },
  { id: 'shp+tiff', name: 'Shapefile + Geotiff', formats: ['shp', 'tiff'] },
  { id: 'xlsx+tiff', name: 'XLSX + Geotiff', formats: ['xlsx', 'tiff'] },
];

const SCENARIO_FORMATS = {
  vector: { options: VECTOR_FORMAT_OPTIONS, defaultFormat: 'csv' },
  raster: { options: RASTER_FORMAT_OPTIONS, defaultFormat: 'tiff' },
  mixed: { options: MIXED_FORMAT_OPTIONS, defaultFormat: 'gpkg' },
};

type Scenario = keyof typeof SCENARIO_FORMATS;

// The Datasets and the format chosen here, carried through an OIDC sign-in so the visitor comes back to
// them (docs/adr/0075). The terms are left for the signed-in user to agree to.
const DOWNLOAD_SUMMARY_SIGNIN_STATE_KEY = 'downloadSummary';
type DownloadSummarySigninState = { datasetIds: string[]; format: string };

const getScenario = (datasets: DownloadSummaryDataset[]): Scenario => {
  if (datasets.every(d => d.dataType !== GISDataType.RASTER)) return 'vector';
  if (datasets.every(d => d.dataType === GISDataType.RASTER)) return 'raster';
  return 'mixed';
};

function DownloadSummary() {
  const navigate = useNavigate();
  const { t } = useTranslation('download');
  const { isMobileDevice } = useDevice();
  const { startDownload, setIsOpened } = useDownloads();
  const isSignInRequired = useIsSignInRequiredToDownload();

  const [searchParams] = useSearchParams();
  const comingFromDataExplorer = searchParams.get('source') === 'explore';
  // No selectionType when nothing was selected on the map
  const selectionType = parseSelectionType(searchParams.get('selectionType'));
  const locationName = searchParams.get('locationName') ?? undefined;
  const areaName = useAreaName(selectionType, locationName);
  const filterId = searchParams.get('filterId') ?? null;
  const datasetsParam = searchParams.get('datasets') ?? undefined;
  const datasetsIds = datasetsParam ? datasetsParam.split(',') : [];

  const [summaryExpanded, setSummaryExpanded] = useState(false);
  const [selectedDatasets, setSelectedDatasets] = useState<DownloadSummaryDataset[]>([]);
  const [scenario, setScenario] = useState<Scenario>('vector');
  const [selectedFormat, setSelectedFormat] = useState<string>(SCENARIO_FORMATS.vector.defaultFormat);
  const [showUpdatedMessage, setShowUpdatedMessage] = useState(false);
  const [termsAgreed, setTermsAgreed] = useState(false);
  const [isStarting, setIsStarting] = useState(false);
  const [isSignInDialogOpen, setIsSignInDialogOpen] = useState(false);
  const restored = useRestoredPageState<DownloadSummarySigninState>(DOWNLOAD_SUMMARY_SIGNIN_STATE_KEY);

  // With no page of this app behind this one (after a sign-in, or opened from a link), Back still goes where
  // it says. The Data Explorer is rebuilt from its URL and the map from its Map link (docs/adr/0089).
  const explorerParams = new URLSearchParams();
  if (selectionType) explorerParams.append('selectionType', selectionType);
  if (locationName) explorerParams.append('locationName', locationName);
  if (filterId) explorerParams.append('filterId', filterId);
  if (datasetsParam) explorerParams.append('datasets', datasetsParam);
  const mapLinkPath = useMapLinkPath();
  const goBack = useGoBack(comingFromDataExplorer ? { pathname: '/explore', search: `?${explorerParams.toString()}` } : mapLinkPath);

  const activeFormatOptions = SCENARIO_FORMATS[scenario].options;

  const onSelectedDatasetsChange = (datasets: DownloadSummaryDataset[]) => {
    setSelectedDatasets(datasets);
    // With nothing selected, keep the current options and format
    if (datasets.length === 0) return;
    const newScenario = getScenario(datasets);
    if (newScenario !== scenario) {
      setScenario(newScenario);
      setSelectedFormat(SCENARIO_FORMATS[newScenario].defaultFormat);
    }
  };

  const onFormatDropdownChange = (e: DropdownChangeEvent) => {
    setSelectedFormat(e.value);
    if (e.value !== selectedFormat) {
      setShowUpdatedMessage(true);
      // Sent from here, not caught by a GTM click trigger on the format list: that trigger would read
      // PrimeReact's class names and labels, which an upgrade can change without any test failing
      trackEvent(ANALYTICS_EVENTS.DOWNLOAD_FORMAT_SELECT, { format: e.value });
    }
  };

  // Waits for the Export to start: one over its limits is refused, and the selection stays here to change
  const onDownloadButtonClick = async () => {
    if (!filterId) return;
    if (isSignInRequired) {
      // Signing in comes back to this page, with the Datasets and the format chosen here
      setIsSignInDialogOpen(true);
      return;
    }
    const option = activeFormatOptions.find(o => o.id === selectedFormat)!;
    setIsStarting(true);
    const id = await startDownload({
      filter_id: filterId,
      dataset_ids: selectedDatasets.map(dataset => dataset.id),
      formats: option.formats,
    });
    if (!id) {
      setIsStarting(false);
      return;
    }
    trackEvent(ANALYTICS_EVENTS.DOWNLOAD_DATA_REQUEST, {
      format: option.id,
      data_scenario: scenario,
      download_source: comingFromDataExplorer ? 'explore' : 'map',
      dataset_count: selectedDatasets.length,
      selection_type: selectionType,
      // Only the map's filters: the Data Explorer passes on the map's Filter, without its own
      filters_applied: appliedFilterCount > 0 ? 'yes' : 'no',
      filter_count: appliedFilterCount,
    });
    setIsOpened(true);
    navigate('/');
  };

  const licensesCell = ({ licenses }: DownloadSummaryDataset) => {
    return (
      <>
        {licenses.map(({ id, name, url }, index) => (
          <span key={id}>
            <a href={url} target="_blank" rel="noopener noreferrer">
              {name}
            </a>
            {index < licenses.length - 1 && <>, </>}
          </span>
        ))}
      </>
    );
  };

  // A polygon Dataset counts its polygons, not soil samples; the count picks the singular or the plural
  const dataCountLabel = (dataType: string | undefined, count: number) => {
    if (dataType === GISDataType.RASTER) return t('download_summary.raster_layers', { count });
    if (dataType === GISDataType.POLYGONAL) return t('download_summary.polygons', { count });
    return t('download_summary.soil_samples', { count });
  };

  const dataCountCell = ({ dataType, layerCount }: DownloadSummaryDataset) => {
    const formattedCount = numberFormatter.format(layerCount);
    return (
      <>
        {formattedCount} {dataCountLabel(dataType, layerCount)}
      </>
    );
  };

  const loaderCell = () => <Skeleton count={1} height={12} width="100%" />;
  const { datasets, geometryFeature, datasetsSummary, filterDescription, depthRange, appliedFilterCount, isLoading } = useDownloadSummary({
    filterId,
    datasetsIds,
  });

  // Select all datasets the first time they are loaded, or those chosen here before a sign-in
  const onDatasetsLoaded = (loaded: DownloadSummaryDataset[]) => {
    const chosen = loaded.filter(dataset => restored?.datasetIds?.includes(dataset.id));
    const initial = chosen.length > 0 ? chosen : loaded;
    onSelectedDatasetsChange(initial);
    const isFormatAvailable = SCENARIO_FORMATS[getScenario(initial)].options.some(option => option.id === restored?.format);
    if (restored?.format && isFormatAvailable) setSelectedFormat(restored.format);
  };
  useOnceDefined(datasets, onDatasetsLoaded);

  return (
    <div className={styles.DownloadSummary}>
      <div className={styles.Header}>
        <div className={styles.Titles}>
          <span className={styles.Title}>{t('download_summary.page_title')}</span>
          <span className={styles.SubTitle}>{t('download_summary.page_subtitle')}</span>
        </div>
        <div className={styles.Buttons}>
          <Button dataTestId="download-preview-back-button" className={styles.BackButton} type="secondary" onClick={goBack}>
            <ArrowLeftIcon />
            {comingFromDataExplorer ? t('download_summary.back_to_data_explorer') : t('download_summary.back_to_map')}
          </Button>
        </div>
      </div>
      <div className={styles.Content}>
        <div className={styles.Sidebar}>
          <DownloadDataSummary
            responsive={false}
            selectionType={selectionType}
            geometryFeature={geometryFeature}
            areaName={areaName}
            dataPoints={datasetsSummary.dataPoints}
            rasterLayers={datasetsSummary.layers}
            depthRange={depthRange}
            filterDescription={filterDescription}
            expanded={summaryExpanded}
            onExpandClicked={newExpanded => setSummaryExpanded(newExpanded)}
          />
          <VardaFoundationAttribution className={styles.Attribution} />
        </div>
        <div className={styles.Main}>
          <div className={styles.MainContent}>
            <div className={styles.MainContentHeader}>
              <CloudDownload />
              <div className={styles.MainContentHeaderText}>{t('download_summary.datasets_included_in_download')}</div>
            </div>
            {/* Without PrimeReact's context, the open format list throws on a window resize and stays where it opened */}
            <PrimeReactProvider>
              <div className={styles.FormatPicker}>
                <div className={styles.FormatPickerHeader}>
                  <DownloadIcon className={styles.FormatPickerHeaderIcon} />
                  <div>{t('download_summary.download_format')}</div>
                </div>
                <div className={styles.FormatPickerContent}>
                  <Dropdown
                    className={styles.FormatPickerDropdown}
                    panelClassName={styles.FormatPickerDropdownPanel}
                    value={selectedFormat}
                    options={activeFormatOptions}
                    onChange={onFormatDropdownChange}
                    optionValue="id"
                    optionLabel="name"
                  />
                  {showUpdatedMessage && (
                    <div className={styles.FormatPickerUpdatedMessage}>
                      <CheckIcon /> {t('download_summary.download_format_updated')}
                    </div>
                  )}
                </div>
              </div>
              <div className={styles.TableContainer}>
                <DataTable
                  disabled={isLoading}
                  value={datasets}
                  selectionMode="checkbox"
                  selection={selectedDatasets}
                  onSelectionChange={e => {
                    onSelectedDatasetsChange(e.value);
                  }}
                  dataKey="id"
                  scrollable
                  scrollHeight="flex"
                  emptyMessage={t('download_summary.loading')}
                >
                  <Column selectionMode="multiple"></Column>
                  <Column field="name" header={t('download_summary.dataset_column_header')}></Column>
                  <Column
                    field="licenses"
                    header={t('download_summary.licenses_column_header')}
                    body={isLoading ? loaderCell : licensesCell}
                  ></Column>
                  <Column
                    field="layerCount"
                    header={t('download_summary.amount_of_data_column_header')}
                    body={isLoading ? loaderCell : dataCountCell}
                  ></Column>
                </DataTable>
              </div>
            </PrimeReactProvider>
          </div>
          <div className={classNames(styles.Footer, { [styles.Expanded]: summaryExpanded })}>
            <div className={styles.TermsOfUse}>
              <Checkbox
                inputId="agree-to-terms-for-download"
                name="agree-to-terms-for-download"
                checked={termsAgreed}
                onChange={e => {
                  setTermsAgreed(e.checked ?? false);
                }}
              />
              <label htmlFor="agree-to-terms-for-download">
                {t('download_summary.terms_label_prefix')}{' '}
                <a href={withBasePath(TERMS_OF_USE_ROUTE)} target="_blank" rel="noreferrer">
                  {t('download_summary.terms_link')}
                </a>
              </label>
            </div>
            <Button
              size="medium"
              type="primary"
              className={styles.DownloadButton}
              dataAnalytics={ANALYTICS_CLICKS.DOWNLOAD_BUTTON}
              dataAnalyticsValue="summary"
              isDisabled={isMobileDevice || isLoading || isStarting || !termsAgreed || selectedDatasets.length === 0}
              onClick={onDownloadButtonClick}
            >
              <DownloadIcon />
              {isStarting ? t('download_summary.starting_download') : t('download_summary.download_button')}
            </Button>
          </div>
        </div>
      </div>
      <SignInDialog
        visible={isSignInDialogOpen}
        pageState={{
          [DOWNLOAD_SUMMARY_SIGNIN_STATE_KEY]: {
            datasetIds: selectedDatasets.map(dataset => dataset.id),
            format: selectedFormat,
          } satisfies DownloadSummarySigninState,
        }}
        onClose={() => setIsSignInDialogOpen(false)}
      />
    </div>
  );
}

export default DownloadSummary;
