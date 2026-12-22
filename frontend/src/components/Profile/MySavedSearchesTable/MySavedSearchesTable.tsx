import { useId, useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { Tooltip } from 'react-tooltip';

import { RequestDateCell } from 'components/AdminPortal/UserRequestCells/UserRequestCells';
import { Table } from 'components/Table/Table';
import type { MySavedSearchRow } from 'hooks/useMySavedSearchRows';
import type { TableColumn } from 'types/components';
import { SavedSearchActions } from './SavedSearchActions';

import styles from './MySavedSearchesTable.module.scss';

// Whole km² with dots between thousands, as the app writes counts
const areaFormat = new Intl.NumberFormat('de-DE', { maximumFractionDigits: 0 });

interface Props {
  rows: MySavedSearchRow[];
  // Narrowed by the page's search box, which changes what an empty table says
  isFiltered: boolean;
  onDelete: (row: MySavedSearchRow) => void;
}

// The user's own Saved Searches, newest first until a column is sorted
export function MySavedSearchesTable({ rows, isFiltered, onDelete }: Props) {
  const { t } = useTranslation('profile');
  const tooltipId = useId();

  const columns: TableColumn<MySavedSearchRow>[] = useMemo(
    () => [
      {
        name: t('saved_searches.columns.name'),
        value: 'name',
        sortable: true,
        bodyTemplate: row => <span className={styles.Name}>{row.name}</span>,
      },
      {
        name: t('saved_searches.columns.location'),
        value: 'location',
        sortable: true,
        bodyTemplate: row => {
          const km2 = row.areaM2 / 1_000_000;
          return (
            <span className={styles.Location}>
              <span className={styles.Name}>{row.location}</span>
              <span className={styles.Area}>
                {km2 < 1 ? t('saved_searches.area_below_one') : t('saved_searches.area', { area: areaFormat.format(km2) })}
              </span>
            </span>
          );
        },
      },
      {
        name: t('saved_searches.columns.filters_applied'),
        value: 'filtersApplied',
        sortable: true,
        bodyTemplate: row => (
          <span className={row.filtersApplied ? styles.Text : styles.NoFilters}>
            {row.filtersApplied || t('saved_searches.no_filters')}
          </span>
        ),
      },
      {
        name: t('saved_searches.columns.created_at'),
        value: 'createdAt',
        sortable: true,
        bodyTemplate: row => <RequestDateCell iso={row.createdAt} />,
      },
      {
        name: '',
        value: 'actions',
        bodyTemplate: row => <SavedSearchActions row={row} tooltipId={tooltipId} onDelete={onDelete} />,
      },
    ],
    [t, tooltipId, onDelete],
  );

  return (
    <div className={styles.Table}>
      <Table
        value={rows}
        columns={columns}
        columnClassName={styles.Column}
        dataKey="id"
        emptyMessage={t(isFiltered ? 'saved_searches.empty_filtered_message' : 'saved_searches.empty_message')}
      />
      {/* Fixed: the table's wrapper scrolls and would clip it */}
      <Tooltip id={tooltipId} className={styles.Tooltip} place="top" positionStrategy="fixed" />
    </div>
  );
}
