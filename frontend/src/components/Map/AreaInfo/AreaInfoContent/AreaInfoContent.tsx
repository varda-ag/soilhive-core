import { Suspense, useCallback, useMemo } from 'react';
import { Trans, useTranslation } from 'react-i18next';
import classnames from 'classnames';

import PinIcon from 'assets/icons/small-map-pin-icon.svg?react';
import GridIcon from 'assets/icons/small-view-grid-icon.svg?react';
import DownloadIcon from 'assets/icons/small-download-icon.svg?react';

import { Button } from 'components/UI';
import ErrorBoundary from 'components/ErrorBoundary';
import { SaveSearchButton } from 'components/SavedSearches/SaveSearchButton/SaveSearchButton';
import { MoreDataUserRequestLink } from 'components/MoreDataUserRequest/MoreDataUserRequestLink/MoreDataUserRequestLink';
import useAvailability from 'hooks/useAvailability';
import { useMapInfoCardsHook } from 'hooks/useMapInfoCardsHook';
import { downloadFile } from '../../../../utilities/download';
import { formatAreaKm2, selectionAreaKm2 } from '../../../../utilities/geometry';
import type { MapSelection } from '../../../../contexts/AvailabilityMapContext';

import styles from './AreaInfoContent.module.scss';

interface Props {
  selection: MapSelection;
  locationName?: string;
}

export function AreaInfoContent({ selection, locationName }: Props) {
  const { t } = useTranslation('availability');
  const { cards } = useMapInfoCardsHook(selection);
  const { isNoData, isCoverageLoading } = useAvailability();
  // An area with no data at all gets the dataset list's request link instead. Hidden until known.
  const showRequestLink = !isNoData && !isCoverageLoading;

  const onDownloadGeoJSON = useCallback(() => {
    const blob = new Blob([JSON.stringify(selection, null, 2)], { type: 'application/geo+json' });
    const url = URL.createObjectURL(blob);
    const fileName = locationName ? `${locationName}.geojson` : 'location.geojson';

    downloadFile(url, fileName);

    URL.revokeObjectURL(url);
  }, [selection, locationName]);

  const areaCoveredKm2 = useMemo(() => {
    const km2 = selectionAreaKm2(selection);
    return km2 === undefined ? undefined : formatAreaKm2(km2);
  }, [selection]);

  return (
    <div className={styles.AreaInfoContent}>
      <div className={styles.AreaInfoBody}>
        {locationName && (
          <div className={styles.AreaInfoBodyItem}>
            <div className={styles.AreaInfoBodyItemLabel}>
              <PinIcon /> <span>{t('map_popup.location_label')}</span>
            </div>
            <div className={styles.AreaInfoBodyItemValue}>{locationName}</div>
          </div>
        )}
        {areaCoveredKm2 !== undefined && (
          <div className={styles.AreaInfoBodyItem}>
            <div className={styles.AreaInfoBodyItemLabel}>
              <GridIcon /> <span>{t('map_popup.area_label')}</span>
            </div>
            <div className={classnames(styles.AreaInfoBodyItemValue, styles.AreaInfoAreaValue)}>
              {areaCoveredKm2}
              <span className={styles.AreaInfoAreaUnit}>
                <Trans
                  t={t}
                  i18nKey="map_popup.area_unit"
                  components={{
                    sup: <sup />,
                  }}
                />
              </span>
            </div>
          </div>
        )}
      </div>
      {cards.map(({ key, Page, context }) => (
        // A plugin bug renders nothing instead of breaking the map page. A card that suspends (e.g. a
        // useTranslation loading a namespace the plugin did not register for the visitor's language)
        // hides only itself until it is ready: without its own Suspense it reached the app's root one
        // and the whole page went blank.
        <ErrorBoundary key={key}>
          <Suspense fallback={null}>
            <Page context={context} />
          </Suspense>
        </ErrorBoundary>
      ))}
      {/* Icons, so the plugins' buttons above stay the card's only ones (SP-6150) */}
      <div className={classnames(styles.AreaInfoFooter, styles.AreaInfoActions)}>
        <Button
          type="tertiary"
          size="tiny"
          isIconOnly
          dataTestId="sh-download-geojson-button"
          ariaLabel={t('map_popup.download_geojson')}
          title={t('map_popup.download_geojson')}
          onClick={onDownloadGeoJSON}
        >
          <DownloadIcon />
        </Button>
        {showRequestLink && <MoreDataUserRequestLink isIconOnly label={t('map_popup.request_more_data')} />}
        <SaveSearchButton />
      </div>
    </div>
  );
}
