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
import useDevice from 'hooks/useDevice';
import { useTranslation } from 'react-i18next';
import type { Feature, GeoJsonProperties, MultiPolygon, Point, Polygon } from 'geojson';
import type { SoilhiveMapSelectionType } from 'components/Map/SoilhiveMapSelectionChangeEvent';

// console.debug(numberFormatter.format(1234567));
// Output: "1.234.567"
const numberFormatter = new Intl.NumberFormat('de-DE');

interface DownloadDataSummaryProps {
  // Only to draw an H3 cell's grid
  selectionType?: SoilhiveMapSelectionType;
  areaName: string;
  initialViewBoundingBox?: [number, number, number, number];
  selectedFeature?: Feature<Point | Polygon | MultiPolygon, GeoJsonProperties>;
  geometryFeature?: any;
  dataPoints?: number;
  rasterLayers?: number;
  depthRange?: string;
  filterDescription?: string;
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
  depthRange,
  filterDescription,
  expanded = false,
  onExpandClicked,
  responsive = true,
}: DownloadDataSummaryProps) {
  const { isDesktopLayout } = useDevice();
  const { t } = useTranslation('download');

  const isDesktop = !responsive || isDesktopLayout;
  const isAppliedFiltersSectionVisible = depthRange !== undefined || !!filterDescription;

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
          <div className={styles.SectionTitle}>{areaName}</div>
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
      {isAppliedFiltersSectionVisible && (
        <div className={styles.AppliedFilters}>
          <div className={styles.SectionTitle}>{t('download_data_summary.applied_filters')}</div>
          <div className={styles.FiltersList}>
            {filterDescription && (
              <div className={styles.Filter}>
                <div className={styles.FilterValue}>{filterDescription}</div>
              </div>
            )}
            {depthRange !== undefined && (
              <div className={styles.Filter}>
                <div className={styles.FilterName}>{t('download_data_summary.depth_range')}</div>
                <div className={styles.FilterValue}>{depthRange}</div>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

export default DownloadDataSummary;
