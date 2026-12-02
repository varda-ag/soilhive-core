import { useCallback, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { ColumnSortEvent } from 'primereact/column';
import classnames from 'classnames';

import { Table } from 'components/Table/Table';
import { Button, Tag } from 'components/UI';
import { compareStatus, type AccessRequestRow } from 'hooks/useAdminAccessRequests';
import type { TableColumn } from 'types/components';
import { AccessRequestReview } from './AccessRequestReview/AccessRequestReview';

import styles from './AccessRequestsTable.module.scss';

// "17 Nov 2026" and "13:09:21", in the admin's time zone
const dateOf = (iso: string) => new Date(iso).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
const timeOf = (iso: string) => new Date(iso).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', second: '2-digit' });

interface Props {
  rows: AccessRequestRow[];
  isFiltered: boolean;
}

// The Access Requests one row per Dataset. "Review" opens a row to show the request and decide it.
export function AccessRequestsTable({ rows, isFiltered }: Props) {
  const { t } = useTranslation('admin');
  // Several can be open at once, so a message typed in one isn't lost by opening another
  const [expandedRows, setExpandedRows] = useState<Record<string, boolean>>({});

  const toggle = useCallback((id: string) => {
    setExpandedRows(({ [id]: isExpanded, ...others }) => (isExpanded ? others : { ...others, [id]: true }));
  }, []);
  // By row, the internal comments a save failed on: closing a row removes its panel, so they're
  // kept here and shown again when it's opened
  const [unsavedNotes, setUnsavedNotes] = useState<Record<string, string>>({});
  const handleUnsavedNotesChange = useCallback((id: string, notes: string | null) => {
    setUnsavedNotes(current => {
      if (notes !== null) return { ...current, [id]: notes };
      if (!(id in current)) return current;
      const { [id]: _saved, ...others } = current;
      return others;
    });
  }, []);

  const statusSortFunction = useCallback(
    (event: ColumnSortEvent) =>
      [...event.data].sort((a: AccessRequestRow, b: AccessRequestRow) => (event.order || 0) * compareStatus(a.status, b.status)),
    [],
  );

  const columns: TableColumn<AccessRequestRow>[] = useMemo(
    () => [
      {
        name: t('user_requests.private_datasets.columns.requester'),
        value: 'requesterName',
        sortable: true,
        bodyTemplate: row => (
          <div className={styles.Requester}>
            <span className={styles.RequesterName}>{row.requesterName}</span>
            {row.requesterName !== row.email && <span className={styles.RequesterEmail}>{row.email}</span>}
          </div>
        ),
      },
      { name: t('user_requests.private_datasets.columns.dataset'), value: 'datasetName', sortable: true },
      {
        name: t('user_requests.private_datasets.columns.requested_at'),
        value: 'createdAt',
        sortable: true,
        bodyTemplate: row => (
          <time className={styles.Date} dateTime={row.createdAt}>
            <span>{dateOf(row.createdAt)}</span>
            <span>{timeOf(row.createdAt)}</span>
          </time>
        ),
      },
      {
        name: t('user_requests.private_datasets.columns.status'),
        value: 'status',
        sortable: true,
        sortFunction: statusSortFunction,
        bodyTemplate: row => (
          <Tag text={t(`user_requests.private_datasets.status.${row.status}`)} className={classnames(styles.Status, styles[row.status])} />
        ),
      },
      {
        name: '',
        value: 'review',
        bodyTemplate: row => {
          const isExpanded = !!expandedRows[row.id];
          return (
            <Button
              dataTestId="sh-access-request-review-toggle"
              className={styles.ReviewButton}
              type={isExpanded ? 'tertiary' : 'secondary'}
              size="tiny"
              ariaExpanded={isExpanded}
              onClick={() => toggle(row.id)}
            >
              {t('user_requests.private_datasets.review')}
            </Button>
          );
        },
      },
    ],
    [t, statusSortFunction, expandedRows, toggle],
  );

  const rowExpansionTemplate = useCallback(
    (row: AccessRequestRow) => (
      <AccessRequestReview row={row} unsavedNotes={unsavedNotes[row.id]} onUnsavedNotesChange={handleUnsavedNotesChange} />
    ),
    [unsavedNotes, handleUnsavedNotesChange],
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
