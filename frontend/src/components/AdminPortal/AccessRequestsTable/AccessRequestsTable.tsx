import { useCallback, useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import type { ColumnSortEvent } from 'primereact/column';

import { Table } from 'components/Table/Table';
import { useUnsavedAdminNotes } from 'components/AdminPortal/UserRequestAdminNotes/UserRequestAdminNotes';
import {
  RequestDateCell,
  RequesterCell,
  ReviewButton,
  StatusTag,
  useExpandedRows,
} from 'components/AdminPortal/UserRequestCells/UserRequestCells';
import { compareStatus, type AccessRequestRow } from 'hooks/useAdminAccessRequests';
import type { TableColumn } from 'types/components';
import { AccessRequestReview } from './AccessRequestReview/AccessRequestReview';

import styles from './AccessRequestsTable.module.scss';

interface Props {
  rows: AccessRequestRow[];
  isFiltered: boolean;
}

// The Access Requests one row per Dataset. "Review" opens a row to show the request and decide it.
export function AccessRequestsTable({ rows, isFiltered }: Props) {
  const { t } = useTranslation('admin');
  const { expandedRows, toggle } = useExpandedRows();
  const { unsavedNotes, onUnsavedNotesChange } = useUnsavedAdminNotes();

  const statusSortFunction = useCallback(
    (event: ColumnSortEvent) =>
      [...event.data].sort((a: AccessRequestRow, b: AccessRequestRow) => (event.order || 0) * compareStatus(a.status, b.status)),
    [],
  );

  const columns: TableColumn<AccessRequestRow>[] = useMemo(
    () => [
      {
        name: t('user_requests.columns.requester'),
        value: 'requesterName',
        sortable: true,
        bodyTemplate: row => <RequesterCell name={row.requesterName} email={row.email} />,
      },
      { name: t('user_requests.private_datasets.columns.dataset'), value: 'datasetName', sortable: true },
      {
        name: t('user_requests.columns.requested_at'),
        value: 'createdAt',
        sortable: true,
        bodyTemplate: row => <RequestDateCell iso={row.createdAt} />,
      },
      {
        name: t('user_requests.columns.status'),
        value: 'status',
        sortable: true,
        sortFunction: statusSortFunction,
        bodyTemplate: row => <StatusTag status={row.status} text={t(`user_requests.private_datasets.status.${row.status}`)} />,
      },
      {
        name: '',
        value: 'review',
        bodyTemplate: row => (
          <ReviewButton
            dataTestId="sh-access-request-review-toggle"
            isExpanded={!!expandedRows[row.id]}
            text={t('user_requests.review')}
            onClick={() => toggle(row.id)}
          />
        ),
      },
    ],
    [t, statusSortFunction, expandedRows, toggle],
  );

  const rowExpansionTemplate = useCallback(
    (row: AccessRequestRow) => (
      <AccessRequestReview row={row} unsavedNotes={unsavedNotes[row.id]} onUnsavedNotesChange={onUnsavedNotesChange} />
    ),
    [unsavedNotes, onUnsavedNotesChange],
  );

  return (
    <div className={styles.AccessRequestsTable}>
      <Table
        value={rows}
        columns={columns}
        columnClassName={styles.TableColumn}
        dataKey="id"
        expandedRows={expandedRows}
        rowExpansionTemplate={rowExpansionTemplate}
        emptyMessage={t(
          isFiltered ? 'user_requests.private_datasets.empty_search_message' : 'user_requests.private_datasets.empty_message',
        )}
      />
    </div>
  );
}
