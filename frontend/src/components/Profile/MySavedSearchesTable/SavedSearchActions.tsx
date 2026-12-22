import { useCallback, type FunctionComponent, type SVGProps } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import classnames from 'classnames';

import BookmarkFilledIcon from 'assets/icons/bookmark-filled-icon.svg?react';
import BookmarkIcon from 'assets/icons/bookmark-outline-icon.svg?react';
import DownloadIcon from 'assets/icons/download-icon.svg?react';
import SearchIcon from 'assets/icons/search-outline-icon.svg?react';
import TrashIcon from 'assets/icons/trash-icon.svg?react';
import type { MySavedSearchRow } from 'hooks/useMySavedSearchRows';
import useNotifications from 'hooks/useNotifications';
import { useSavedSearchGeoJsonDownload } from 'hooks/useSavedSearchGeoJsonDownload';
import { useSavedSearchFilterPanelToggle } from 'hooks/useSavedSearches';

import styles from './MySavedSearchesTable.module.scss';

interface ActionButtonProps {
  testId: string;
  label: string;
  tooltipId: string;
  Icon: FunctionComponent<SVGProps<SVGSVGElement>>;
  isBusy?: boolean;
  isDanger?: boolean;
  onClick: () => void;
}

function ActionButton({ testId, label, tooltipId, Icon, isBusy = false, isDanger = false, onClick }: ActionButtonProps) {
  return (
    <button
      type="button"
      data-testid={testId}
      className={classnames(styles.Action, { [styles.Danger]: isDanger })}
      aria-label={label}
      data-tooltip-id={tooltipId}
      data-tooltip-content={label}
      disabled={isBusy}
      aria-busy={isBusy || undefined}
      onClick={onClick}
    >
      <Icon />
    </button>
  );
}

interface Props {
  row: MySavedSearchRow;
  tooltipId: string;
  onDelete: (row: MySavedSearchRow) => void;
}

// What a Saved Search's row can do. Its own component, so a change in progress shows in the row:
// the table re-renders a cell only when its row changes.
export function SavedSearchActions({ row, tooltipId, onDelete }: Props) {
  const { t } = useTranslation('profile');
  const { showNotification } = useNotifications();
  const { mutate: download, isPending: isDownloading } = useSavedSearchGeoJsonDownload();
  const { mutate: toggleFilterPanel, isPending: isToggling } = useSavedSearchFilterPanelToggle();

  const onDownload = useCallback(
    () =>
      download(
        { name: row.name, filterId: row.filterId },
        {
          onError: () =>
            showNotification({
              id: 'saved_search_download_failed',
              type: 'error',
              title: t('saved_searches.download_failed.title'),
              message: t('saved_searches.download_failed.message'),
            }),
        },
      ),
    [download, row.name, row.filterId, showNotification, t],
  );

  const onToggleFilterPanel = useCallback(
    () =>
      toggleFilterPanel(
        { id: row.id, showInFilterPanel: !row.showInFilterPanel },
        {
          onError: () =>
            showNotification({
              id: 'saved_search_filter_panel_failed',
              type: 'error',
              title: t('saved_searches.filter_panel_failed.title'),
              message: t('saved_searches.filter_panel_failed.message'),
            }),
        },
      ),
    [toggleFilterPanel, row.id, row.showInFilterPanel, showNotification, t],
  );

  const showInMapLabel = t('saved_searches.actions.show_in_map');

  return (
    <div className={styles.Actions}>
      <ActionButton
        testId="sh-saved-search-download"
        label={t('saved_searches.actions.download_geojson')}
        tooltipId={tooltipId}
        Icon={DownloadIcon}
        isBusy={isDownloading}
        onClick={onDownload}
      />
      <ActionButton
        testId="sh-saved-search-filter-panel"
        label={t(row.showInFilterPanel ? 'saved_searches.actions.hide_from_filter_panel' : 'saved_searches.actions.show_in_filter_panel')}
        tooltipId={tooltipId}
        Icon={row.showInFilterPanel ? BookmarkFilledIcon : BookmarkIcon}
        isBusy={isToggling}
        onClick={onToggleFilterPanel}
      />
      {/* A new page load: Home reads a Map link only when the page loads (docs/adr/0089) */}
      <Link
        data-testid="sh-saved-search-show-in-map"
        className={styles.Action}
        to={`/?${row.mapLinkSearch}`}
        reloadDocument
        aria-label={showInMapLabel}
        data-tooltip-id={tooltipId}
        data-tooltip-content={showInMapLabel}
      >
        <SearchIcon />
      </Link>
      <ActionButton
        testId="sh-saved-search-delete"
        label={t('saved_searches.actions.delete')}
        tooltipId={tooltipId}
        Icon={TrashIcon}
        isDanger
        onClick={() => onDelete(row)}
      />
    </div>
  );
}
