import { useCallback, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { ColumnSortEvent } from 'primereact/column';
import classnames from 'classnames';

import ArrowIcon from 'assets/icons/arrow-down-icon.svg?react';
import TrashIcon from 'assets/icons/trash-icon.svg?react';
import { Table } from 'components/Table/Table';
import { Tag } from 'components/UI';
import { compareStatus } from 'hooks/useAdminAccessRequests';
import type { MyAccessRequestRow } from 'hooks/useMyAccessRequestRows';
import type { TableColumn } from 'types/components';
import { formatShortDate, formatTimeOfDay } from 'utilities/date';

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
  const [expandedRows, setExpandedRows] = useState<Record<string, boolean>>({});

  const toggle = useCallback((id: string) => {
    setExpandedRows(({ [id]: isExpanded, ...others }) => (isExpanded ? others : { ...others, [id]: true }));
  }, []);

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
        bodyTemplate: row => {
          // Nothing to open without a message from the admin
          const hasMessage = !!row.reason?.trim();
          const isExpanded = hasMessage && !!expandedRows[row.id];
          const label = !hasMessage ? 'no_message' : isExpanded ? 'hide_message' : 'show_message';
          return (
            <button
              type="button"
              data-testid="sh-my-access-request-expand"
              className={classnames(styles.ExpandButton, { [styles.Expanded]: isExpanded })}
              disabled={!hasMessage}
              aria-expanded={hasMessage ? isExpanded : undefined}
              aria-label={t(`private_datasets.${label}`)}
              title={t(`private_datasets.${label}`)}
              onClick={() => toggle(row.id)}
            >
              <ArrowIcon />
            </button>
          );
        },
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
        bodyTemplate: row => <span className={styles.IntendedUse}>{row.message?.trim() || '—'}</span>,
      },
      {
        name: t('private_datasets.columns.requested_at'),
        value: 'createdAt',
        sortable: true,
        bodyTemplate: row => (
          <time className={styles.Date} dateTime={row.createdAt}>
            <span>{formatShortDate(row.createdAt)}</span>
            <span>{formatTimeOfDay(row.createdAt)}</span>
          </time>
        ),
      },
      {
        name: t('private_datasets.columns.status'),
        value: 'status',
        sortable: true,
        sortFunction: statusSortFunction,
        bodyTemplate: row => (
          <Tag text={t(`private_datasets.status.${row.status}`)} className={classnames(styles.Status, styles[row.status])} />
        ),
      },
      {
        name: '',
        value: 'delete',
        // null, not false: the table prints a false body as text
        bodyTemplate: row =>
          row.status === 'pending' ? (
            <button
              type="button"
              data-testid="sh-my-access-request-delete"
              className={styles.DeleteButton}
              aria-label={t('private_datasets.delete')}
              title={t('private_datasets.delete')}
              onClick={() => onDelete(row)}
            >
              <TrashIcon />
            </button>
          ) : null,
      },
    ],
    [t, statusSortFunction, expandedRows, toggle, onDelete],
  );

  const rowExpansionTemplate = useCallback(
    (row: MyAccessRequestRow) => (
      <div className={styles.Message} data-testid="sh-my-access-request-message">
        <p className={styles.MessageTitle}>{t('private_datasets.message_from_admin')}</p>
        <p className={styles.MessageText}>{row.reason}</p>
      </div>
    ),
    [t],
  );

  return (
    <div className={styles.MyAccessRequestsTable}>
      <Table
        value={rows}
        columns={columns}
        columnClassName={styles.TableColumn}
        dataKey="id"
        expandedRows={expandedRows}
        rowExpansionTemplate={rowExpansionTemplate}
        emptyMessage={t(isFiltered ? 'private_datasets.empty_filtered_message' : 'private_datasets.empty_message')}
      />
    </div>
  );
}
