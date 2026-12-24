/* SoilDataFileRow.tsx */
import { useTranslation } from 'react-i18next';
import { AutoComplete, type AutoCompleteCompleteEvent } from 'primereact/autocomplete';
import { Dialog } from 'components/Dialog/Dialog';
import { Button, FormMessage } from 'components/UI';
import classnames from 'classnames';
import styles from './SoilDataFileRow.module.scss';
import { type SoilDataFile } from '../../../../types/soilDataFile';
import { MapPreviewDialog } from '../MapPreviewDialog/MapPreviewDialog';
import { formatRasterNoData } from 'utilities/noData';
import CrossIcon from 'assets/icons/cross-icon.svg?react';
import MapIcon from 'assets/icons/map-icon.svg?react';
import QuestionIcon from 'assets/icons/question-round-icon.svg?react';
import { useMemo, useRef, useState } from 'react';

interface Props {
  soilDataFile: SoilDataFile;
  onCrsChange: (fileId: string, crs: string | null) => void;
  onCrsSelect: (fileId: string, crs: string) => void;
  onRemove: (fileId: string) => void;
  // False for a loaded vector file, which can't be removed: the button stays, disabled, with the reason
  isRemovable?: boolean;
  isCrsDisabled?: boolean;
  crsOptions: { code: number; name: string }[];
  showNoData?: boolean;
}

// Matches .p-autocomplete-item's font (prime.react.override.scss) plus its 16px
// horizontal padding on each side, so the panel can be sized to the longest name.
const CRS_ITEM_FONT = '16px Inter, Arial, Helvetica, sans-serif';
const CRS_ITEM_HORIZONTAL_PADDING = 32;

function getLongestTextWidth(options: string[]): number | undefined {
  if (options.length === 0) return undefined;
  const context = document.createElement('canvas').getContext('2d');
  if (!context) return undefined;
  context.font = CRS_ITEM_FONT;
  // Longest by character count as a stand-in for widest rendered: measuring every
  // option would be needlessly expensive when this list can have thousands of entries.
  const longestOption = options.reduce((longest, option) => (option.length > longest.length ? option : longest));
  return context.measureText(longestOption).width;
}

function formatFileSize(bytes: number | undefined): string {
  if (bytes === undefined) return '-';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} Kb`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} Mb`;
}

export function SoilDataFileRow({
  soilDataFile,
  onCrsChange,
  onCrsSelect,
  onRemove,
  isRemovable = true,
  isCrsDisabled = false,
  crsOptions,
  showNoData = true,
}: Props) {
  const { t } = useTranslation('admin');
  const {
    id,
    name,
    sizeBytes,
    file,
    crs,
    inferredCrs,
    suppliedCrs,
    hasCustomCrs,
    isRaster,
    rasterBands,
    error,
    missingFields,
    extraFields,
    georeferenceWgs84,
    isUngeoreferencedRaster,
    isLoaded,
  } = soilDataFile;
  const [filteredCrs, setFilteredCrs] = useState<string[]>([]);
  const [diffOpen, setDiffOpen] = useState(false);
  const [mapPreviewOpen, setMapPreviewOpen] = useState(false);
  const autoCompleteRef = useRef<AutoComplete>(null);
  // PrimeReact refocuses the input after a selection, and once a dialog opened by it closes; this flag
  // keeps that programmatic focus from reopening the panel
  const skipNextFocusOpen = useRef(false);

  const isCustomCrsRaster = !!isRaster && !!hasCustomCrs;
  const isReadOnly = !!inferredCrs || isCustomCrsRaster;
  // The data was loaded with it. A loaded file without a CRS can still be given one, as the step needs it
  const isLockedByLoad = !!isLoaded && !!suppliedCrs;

  const allCrsOptions = useMemo(() => crsOptions.map(o => `EPSG:${o.code} - ${o.name}`), [crsOptions]);

  // What the backend already holds, shown until the user types or erases: detected, or chosen earlier
  const savedCrs = inferredCrs || suppliedCrs;
  const savedCrsOption = useMemo(
    () => (savedCrs ? (allCrsOptions.find(option => option.startsWith(`${savedCrs} -`)) ?? savedCrs) : ''),
    [allCrsOptions, savedCrs],
  );

  const crsPanelWidth = useMemo(() => {
    const longestTextWidth = getLongestTextWidth(allCrsOptions);
    return longestTextWidth === undefined ? undefined : Math.ceil(longestTextWidth) + CRS_ITEM_HORIZONTAL_PADDING;
  }, [allCrsOptions]);

  const filterCrsOptions = (e: AutoCompleteCompleteEvent) => {
    const query = e.query.trim().toLowerCase();
    setFilteredCrs(query ? allCrsOptions.filter(option => option.toLowerCase().includes(query)) : [...allCrsOptions]);
  };

  const handleFocus = (e: React.FocusEvent<HTMLInputElement>) => {
    if (skipNextFocusOpen.current) {
      skipNextFocusOpen.current = false;
      return;
    }
    autoCompleteRef.current?.search(e, e.target.value, 'dropdown');
  };

  const handleBlur = (e: React.FocusEvent<HTMLInputElement>) => {
    skipNextFocusOpen.current = !!e.relatedTarget?.closest('[role="dialog"]');
    // Drop a half-typed entry: the field shows what the backend holds again
    if (crs && !allCrsOptions.includes(crs)) {
      onCrsChange(id, null);
    }
  };

  return (
    <div className={styles.Container}>
      <div className={classnames(styles.SoilDataFileRow)}>
        <div className={styles.FileInfo}>
          <div className={styles.FileName}>{name}</div>
          <div className={styles.FileSize}>
            {formatFileSize(sizeBytes ?? file?.size)}
            {isRaster && showNoData && (
              <span className={styles.NoData}>
                {t('datasets.soil_data.nodata', {
                  value: formatRasterNoData(rasterBands, (limit, dataType) =>
                    t(limit === 'min' ? 'datasets.soil_data.nodata_type_min' : 'datasets.soil_data.nodata_type_max', { type: dataType }),
                  ),
                })}
              </span>
            )}
          </div>
        </div>

        <div className={styles.CrsSection}>
          {georeferenceWgs84 && (
            <Button
              type="tertiary"
              size="tiny"
              isIconOnly
              ariaLabel={t('datasets.soil_data.map_preview.button')}
              title={t('datasets.soil_data.map_preview.button')}
              dataTestId="sh-map-preview-button"
              onClick={() => setMapPreviewOpen(true)}
            >
              <MapIcon className={styles.MapPreviewIcon} />
            </Button>
          )}
          <label className={styles.CrsLabel} htmlFor={`crs-${id}`}>
            {isReadOnly ? t('datasets.soil_data.crs_label_readonly') : t('datasets.soil_data.crs_label')}
          </label>
          <AutoComplete
            ref={autoCompleteRef}
            inputId={`crs-${id}`}
            value={isCustomCrsRaster ? t('datasets.soil_data.crs_custom_detected') : (crs ?? savedCrsOption)}
            suggestions={filteredCrs}
            completeMethod={filterCrsOptions}
            virtualScrollerOptions={{ itemSize: 38 }}
            onChange={e => onCrsChange(id, e.value)}
            onSelect={e => {
              skipNextFocusOpen.current = true;
              onCrsSelect(id, e.value);
            }}
            placeholder={t('datasets.soil_data.crs_placeholder')}
            className={styles.CrsDropdown}
            inputClassName={styles.CrsInput}
            panelClassName={styles.CrsPanel}
            panelStyle={crsPanelWidth === undefined ? undefined : { width: crsPanelWidth }}
            dropdown={false}
            disabled={isReadOnly || isUngeoreferencedRaster || isLockedByLoad || isCrsDisabled}
            onFocus={handleFocus}
            onBlur={handleBlur}
          />
        </div>

        <Button
          type="tertiary"
          size="tiny"
          onClick={() => onRemove(id)}
          isIconOnly
          isDisabled={!isRemovable}
          title={isRemovable ? undefined : t('datasets.soil_data.loaded_vector_not_removable')}
          dataTestId="sh-soil-data-remove-file"
        >
          <CrossIcon className={styles.RemoveButtonIcon} />
        </Button>
      </div>
      {error && (
        <div className={styles.ErrorRow}>
          <FormMessage message={error} type="error" />
          {!isUngeoreferencedRaster && (
            <Button
              type="custom"
              size="tiny"
              isIconOnly
              className={styles.DiffButton}
              dataTestId="sh-diff-button"
              onClick={() => setDiffOpen(true)}
            >
              <QuestionIcon />
            </Button>
          )}
        </div>
      )}
      {georeferenceWgs84 && (
        <MapPreviewDialog
          visible={mapPreviewOpen}
          fileName={name}
          georeference={georeferenceWgs84}
          onClose={() => setMapPreviewOpen(false)}
        />
      )}
      <Dialog
        visible={diffOpen}
        header={t('datasets.soil_data.diff_dialog.header')}
        primaryText={t('common:close')}
        onPrimary={() => setDiffOpen(false)}
        onSecondary={() => setDiffOpen(false)}
      >
        <div className={styles.DiffContent}>
          {!!missingFields?.length && (
            <div className={styles.DiffSection}>
              <p className={styles.DiffSectionTitle}>{t('datasets.soil_data.diff_dialog.missing_fields')}</p>
              <ul className={styles.DiffList}>
                {missingFields.map(field => (
                  <li key={field}>{field}</li>
                ))}
              </ul>
            </div>
          )}
          {!!extraFields?.length && (
            <div className={styles.DiffSection}>
              <p className={styles.DiffSectionTitle}>{t('datasets.soil_data.diff_dialog.extra_fields')}</p>
              <ul className={styles.DiffList}>
                {extraFields.map(field => (
                  <li key={field}>{field}</li>
                ))}
              </ul>
            </div>
          )}
        </div>
      </Dialog>
    </div>
  );
}
