import { useCallback, useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import type { ColumnSortEvent } from 'primereact/column';
import classnames from 'classnames';

import { RequestDateCell, useExpandedRows } from 'components/AdminPortal/UserRequestCells/UserRequestCells';
import { AdminMessage, DeleteButton, ExpandButton, StatusTag } from 'components/Profile/MyUserRequestCells/MyUserRequestCells';
import { Table } from 'components/Table/Table';
import { compareMoreDataStatus } from 'hooks/useAdminMoreDataRequests';
import type { MyMoreDataRequestRow } from 'hooks/useMyMoreDataRequestRows';
import type { TableColumn } from 'types/components';

import cellStyles from 'components/Profile/MyUserRequestCells/MyUserRequestCells.module.scss';
import styles from './MyMoreDataRequestsTable.module.scss';

interface Props {
  rows: MyMoreDataRequestRow[];
  isFiltered: boolean;
  onDelete: (row: MyMoreDataRequestRow) => void;
}

// The user's own requests for more data. A row opens on the admin's message, and only a pending one
// can be deleted: the backend withdraws nothing else.
export function MyMoreDataRequestsTable({ rows, isFiltered, onDelete }: Props) {
  const { t } = useTranslation('profile');
  const { expandedRows, toggle } = useExpandedRows();

  const statusSortFunction = useCallback(
    (event: ColumnSortEvent) =>
      [...event.data].sort(
        (a: MyMoreDataRequestRow, b: MyMoreDataRequestRow) => (event.order || 0) * compareMoreDataStatus(a.status, b.status),
      ),
    [],
  );

  const columns: TableColumn<MyMoreDataRequestRow>[] = useMemo(
    () => [
      {
        name: '',
        value: 'expand',
        bodyTemplate: row => <ExpandButton reason={row.reason} isExpanded={!!expandedRows[row.id]} onToggle={() => toggle(row.id)} />,
      },
      {
        name: t('additional_data.columns.location'),
        value: 'locationName',
        sortable: true,
        bodyTemplate: row => <span className={cellStyles.Text}>{row.locationName}</span>,
      },
      {
        name: t('additional_data.columns.requested_data'),
        value: 'requestedData',
        // In full: the user has nowhere else to read it
        bodyTemplate: row => <span className={cellStyles.Text}>{row.requestedData}</span>,
      },
      {
        name: t('data_requests.columns.requested_at'),
        value: 'createdAt',
        sortable: true,
        bodyTemplate: row => <RequestDateCell iso={row.createdAt} />,
      },
      {
        name: t('data_requests.columns.status'),
        value: 'status',
        sortable: true,
        sortFunction: statusSortFunction,
        bodyTemplate: row => <StatusTag status={row.status} text={t(`additional_data.status.${row.status}`)} />,
      },
      {
        name: '',
        value: 'delete',
        // null, not false: the table prints a false body as text
        bodyTemplate: row => (row.status === 'pending' ? <DeleteButton onClick={() => onDelete(row)} /> : null),
      },
    ],
    [t, statusSortFunction, expandedRows, toggle, onDelete],
  );

  const rowExpansionTemplate = useCallback((row: MyMoreDataRequestRow) => <AdminMessage reason={row.reason} />, []);

  return (
    <div className={cellStyles.Table}>
      <Table
        value={rows}
        columns={columns}
        columnClassName={classnames(cellStyles.TableColumn, styles.Column)}
        dataKey="id"
        expandedRows={expandedRows}
        rowExpansionTemplate={rowExpansionTemplate}
        emptyMessage={t(isFiltered ? 'data_requests.empty_filtered_message' : 'additional_data.empty_message')}
      />
    </div>
  );
}
