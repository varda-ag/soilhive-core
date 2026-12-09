import { useCallback, useMemo } from 'react';
import { Link } from 'react-router';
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
import { compareMoreDataStatus, type MoreDataRequestRow } from 'hooks/useAdminMoreDataRequests';
import type { TableColumn } from 'types/components';
import { MoreDataRequestReview } from './MoreDataRequestReview/MoreDataRequestReview';

import styles from './MoreDataRequestsTable.module.scss';

interface Props {
  rows: MoreDataRequestRow[];
  isFiltered: boolean;
}

// The requests for more data, one row each. "Review" opens a row to show the request and close it.
export function MoreDataRequestsTable({ rows, isFiltered }: Props) {
  const { t } = useTranslation('admin');
  const { expandedRows, toggle } = useExpandedRows();
  const { unsavedNotes, onUnsavedNotesChange } = useUnsavedAdminNotes();

  const statusSortFunction = useCallback(
    (event: ColumnSortEvent) =>
      [...event.data].sort(
        (a: MoreDataRequestRow, b: MoreDataRequestRow) => (event.order || 0) * compareMoreDataStatus(a.status, b.status),
      ),
    [],
  );

  const columns: TableColumn<MoreDataRequestRow>[] = useMemo(
    () => [
      {
        name: t('user_requests.columns.requester'),
        value: 'requesterName',
        sortable: true,
        bodyTemplate: row => <RequesterCell name={row.requesterName} email={row.email} />,
      },
      {
        name: t('user_requests.additional_data.columns.location'),
        value: 'locationName',
        sortable: true,
        // Its own tab, so the admin keeps their place in the list
        bodyTemplate: row =>
          row.mapLinkSearch ? (
            <Link
              data-testid="sh-more-data-request-location"
              className={styles.LocationLink}
              to={`/?${row.mapLinkSearch}`}
              target="_blank"
              rel="noopener noreferrer"
              title={t('user_requests.additional_data.location_link')}
            >
              {row.locationName}
            </Link>
          ) : (
            row.locationName
          ),
      },
      {
        name: t('user_requests.columns.requested_at'),
        value: 'createdAt',
        sortable: true,
        bodyTemplate: row => <RequestDateCell iso={row.createdAt} />,
      },
      {
        name: t('user_requests.additional_data.columns.requested_data'),
        value: 'requestedData',
        // Cut to three lines: the panel has all of it
        bodyTemplate: row => <span className={styles.RequestedData}>{row.requestedData}</span>,
      },
      {
        name: t('user_requests.columns.status'),
        value: 'status',
        sortable: true,
        sortFunction: statusSortFunction,
        bodyTemplate: row => <StatusTag status={row.status} text={t(`user_requests.additional_data.status.${row.status}`)} />,
      },
      {
        name: '',
        value: 'review',
        bodyTemplate: row => (
          <ReviewButton
            dataTestId="sh-more-data-request-review-toggle"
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
    (row: MoreDataRequestRow) => (
      <MoreDataRequestReview row={row} unsavedNotes={unsavedNotes[row.id]} onUnsavedNotesChange={onUnsavedNotesChange} />
    ),
    [unsavedNotes, onUnsavedNotesChange],
  );

  return (
    <div className={styles.MoreDataRequestsTable}>
      <Table
        value={rows}
        columns={columns}
        columnClassName={styles.TableColumn}
        dataKey="id"
        expandedRows={expandedRows}
        rowExpansionTemplate={rowExpansionTemplate}
        emptyMessage={t(isFiltered ? 'user_requests.additional_data.empty_search_message' : 'user_requests.additional_data.empty_message')}
      />
    </div>
  );
}
