import classNames from 'classnames';
import { Tooltip } from 'react-tooltip';
import SoilhiveSimpleMap from 'components/Map/SoilhiveSimpleMap';
import { Button } from 'components/UI';
import styles from './DownloadDataSummary.module.scss';
import ExpandIcon from 'assets/icons/expand-icon.svg?react';
import ReduceIcon from 'assets/icons/reduce-icon.svg?react';
import LayersIcon from 'assets/icons/small-layers-icon.svg?react';
import MapPinIcon from 'assets/icons/small-map-pin-icon.svg?react';
import InfoIcon from 'assets/icons/small-info-icon.svg?react';
import WorldIcon from 'assets/icons/world-icon.svg?react';
import useDevice from 'hooks/useDevice';
import { useTranslation } from 'react-i18next';
import type { Feature, GeoJsonProperties, MultiPolygon, Point, Polygon } from 'geojson';
import type { SoilhiveMapSelectionType } from 'components/Map/SoilhiveMapSelectionChangeEvent';
import type { FilterGroups } from '../../domain/mapDescription';
import Skeleton from 'react-loading-skeleton';
import 'react-loading-skeleton/dist/skeleton.css';

// console.debug(numberFormatter.format(1234567));
// Output: "1.234.567"
const numberFormatter = new Intl.NumberFormat('de-DE');

/** What the Data Explorer's filters pick, and how many soil samples match them */
export interface CurrentSelection {
  datasetName?: string;
  soilPropertyName?: string;
  depth?: string;
  period?: string;
  // Undefined when the count is unknown (it failed to load): shown as a dash, not as 0
  soilSamples?: number;
  isLoading?: boolean;
}

// In the order and colors of the map's filter panel
const FILTER_GROUPS: { key: keyof FilterGroups; titleKey: string; className: string }[] = [
  { key: 'dataScope', titleKey: 'download_data_summary.data_scope', className: styles.DataScope },
  { key: 'soilParameters', titleKey: 'download_data_summary.soil_parameters', className: styles.SoilParameters },
  { key: 'landEnvironment', titleKey: 'download_data_summary.land_environment', className: styles.LandEnvironment },
];

interface DownloadDataSummaryProps {
  // Only to draw an H3 cell's grid
  selectionType?: SoilhiveMapSelectionType;
  areaName: string;
  initialViewBoundingBox?: [number, number, number, number];
  selectedFeature?: Feature<Point | Polygon | MultiPolygon, GeoJsonProperties>;
  geometryFeature?: any;
  dataPoints?: number;
  rasterLayers?: number;
  filterGroups?: FilterGroups;
  // Only on the Data Explorer, whose filters narrow the selection down
  currentSelection?: CurrentSelection;
  expanded?: boolean;
  onExpandClicked?: (expanded: boolean) => void;
  responsive?: boolean;
}

function DownloadDataSummary({
  selectionType,
  areaName,
  initialViewBoundingBox,
  geometryFeature,
  selectedFeature,
  dataPoints,
  rasterLayers,
  filterGroups,
  currentSelection,
  expanded = false,
  onExpandClicked,
  responsive = true,
}: DownloadDataSummaryProps) {
  const { isDesktopLayout } = useDevice();
  const { t } = useTranslation('download');

  const isDesktop = !responsive || isDesktopLayout;
  const appliedFilterGroups = FILTER_GROUPS.filter(({ key }) => filterGroups?.[key].length);

  return (
    <div
      className={classNames(responsive ? styles.DownloadDataSummary : styles.DownloadDataSummaryNonResponsive, {
        [styles.Expanded]: isDesktop && expanded,
      })}
    >
      <div className={styles.MapSection}>
        <div className={styles.Map}>
          <SoilhiveSimpleMap
            initialViewBoundingBox={initialViewBoundingBox}
            showH3Cells={selectionType === 'h3-cell'}
            showNavigation={expanded && isDesktop}
            selectedFeature={selectedFeature}
            geometryFeature={geometryFeature}
          />
          {isDesktop && expanded && (
            <Button
              dataTestId="reduce-download-data-summary-button"
              type="tertiary"
              isIconOnly={true}
              onClick={() => onExpandClicked?.(false)}
            >
              <ReduceIcon />
            </Button>
          )}
          {isDesktop && !expanded && (
            <Button
              dataTestId="expand-download-data-summary-button"
              type="tertiary"
              isIconOnly={true}
              onClick={() => onExpandClicked?.(true)}
            >
              <ExpandIcon />
            </Button>
          )}
        </div>
        <div className={styles.SubMap}>
          <div className={styles.SectionTitle}>{t('download_data_summary.area_title')}</div>
          <div className={styles.Location}>
            <WorldIcon />
            {areaName}
          </div>
        </div>
      </div>
      <div className={styles.Separator}></div>
      <div className={styles.DataSummary}>
        <div className={styles.SectionTitle}>{t('download_data_summary.data_summary')}</div>
        <div className={styles.DataSummaryContent}>
          <div className={styles.DataSummaryRow}>
            <div className={styles.DataSummaryRowTitle}>
              <MapPinIcon />
              {t('download_data_summary.soil_samples')}
              <InfoIcon
                className={styles.InfoIcon}
                data-tooltip-id="soil-samples-tooltip"
                data-tooltip-content={t('download_data_summary.soil_samples_tooltip')}
              />
              <Tooltip id="soil-samples-tooltip" className={styles.SoilSamplesTooltip} place="right" />
            </div>
            <div className={styles.DataSummaryRowData}>{dataPoints ? numberFormatter.format(dataPoints) : '0'}</div>
          </div>
          {currentSelection && (
            <div className={styles.CurrentSelection} data-testid="current-selection">
              {currentSelection.datasetName && <div className={styles.CurrentSelectionDataset}>{currentSelection.datasetName}</div>}
              {currentSelection.soilPropertyName && <div>{currentSelection.soilPropertyName}</div>}
              {currentSelection.depth && <div>{`${currentSelection.depth} ${t('download_data_summary.depth')}`}</div>}
              {currentSelection.period && <div>{currentSelection.period}</div>}
              <div className={styles.CurrentSelectionSeparator}></div>
              <div className={styles.CurrentSelectionSamples}>
                <div className={styles.DataSummaryRowTitle}>
                  <MapPinIcon />
                  {t('download_data_summary.soil_samples')}
                </div>
                <div className={styles.DataSummaryRowData}>
                  {currentSelection.isLoading ? (
                    <Skeleton width={28} />
                  ) : currentSelection.soilSamples === undefined ? (
                    '–'
                  ) : (
                    numberFormatter.format(currentSelection.soilSamples)
                  )}
                </div>
              </div>
            </div>
          )}
          <div className={styles.DataSummaryRow}>
            <div className={styles.DataSummaryRowTitle}>
              <LayersIcon className={styles.LayersIcon} />
              {t('download_data_summary.raster_layers')}
            </div>
            <div className={styles.DataSummaryRowData}>{rasterLayers ? numberFormatter.format(rasterLayers) : '0'}</div>
          </div>
        </div>
      </div>
      <div className={styles.Separator}></div>
      {appliedFilterGroups.length > 0 && (
        <div className={styles.AppliedFilters}>
          <div className={styles.SectionTitle}>{t('download_data_summary.applied_filters')}</div>
          <div className={styles.FiltersList}>
            {appliedFilterGroups.map(({ key, titleKey, className }) => (
              <div key={key} className={classNames(styles.Filter, className)}>
                <div className={styles.FilterName}>{t(titleKey)}</div>
                <div className={styles.FilterValue}>{filterGroups?.[key].join(', ')}</div>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

export default DownloadDataSummary;
