import { useCallback, useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import type { ColumnSortEvent } from 'primereact/column';
import classnames from 'classnames';

import { RequestDateCell, useExpandedRows } from 'components/AdminPortal/UserRequestCells/UserRequestCells';
import { AdminMessage, DeleteButton, ExpandButton, StatusTag } from 'components/Profile/MyUserRequestCells/MyUserRequestCells';
import { Table } from 'components/Table/Table';
import { compareStatus } from 'hooks/useAdminAccessRequests';
import type { MyAccessRequestRow } from 'hooks/useMyAccessRequestRows';
import type { TableColumn } from 'types/components';

import cellStyles from 'components/Profile/MyUserRequestCells/MyUserRequestCells.module.scss';
import styles from './MyAccessRequestsTable.module.scss';

interface Props {
  rows: MyAccessRequestRow[];
  isFiltered: boolean;
  onDelete: (row: MyAccessRequestRow) => void;
}

// The user's own Access Requests, one row per Dataset. A row opens on the admin's message, and only
// a pending one can be deleted: the backend withdraws nothing else.
export function MyAccessRequestsTable({ rows, isFiltered, onDelete }: Props) {
  const { t } = useTranslation('profile');
  const { expandedRows, toggle } = useExpandedRows();

  const statusSortFunction = useCallback(
    (event: ColumnSortEvent) =>
      [...event.data].sort((a: MyAccessRequestRow, b: MyAccessRequestRow) => (event.order || 0) * compareStatus(a.status, b.status)),
    [],
  );

  const columns: TableColumn<MyAccessRequestRow>[] = useMemo(
    () => [
      {
        name: '',
        value: 'expand',
        bodyTemplate: row => <ExpandButton reason={row.reason} isExpanded={!!expandedRows[row.id]} onToggle={() => toggle(row.id)} />,
      },
      {
        name: t('private_datasets.columns.dataset'),
        value: 'datasetName',
        sortable: true,
        bodyTemplate: row => <span className={styles.Dataset}>{row.datasetName}</span>,
      },
      {
        name: t('private_datasets.columns.intended_use'),
        value: 'message',
        bodyTemplate: row => <span className={cellStyles.Text}>{row.message?.trim() || '—'}</span>,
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
        bodyTemplate: row => <StatusTag status={row.status} text={t(`private_datasets.status.${row.status}`)} />,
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

  const rowExpansionTemplate = useCallback((row: MyAccessRequestRow) => <AdminMessage reason={row.reason} />, []);

  return (
    <div className={cellStyles.Table}>
      <Table
        value={rows}
        columns={columns}
        columnClassName={classnames(cellStyles.TableColumn, styles.Column)}
        dataKey="id"
        expandedRows={expandedRows}
        rowExpansionTemplate={rowExpansionTemplate}
        emptyMessage={t(isFiltered ? 'data_requests.empty_filtered_message' : 'private_datasets.empty_message')}
      />
    </div>
  );
}
