import { useCallback, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { MultiSelect } from 'primereact/multiselect';

import { DeleteAccessRequestDialog } from 'components/Profile/DeleteAccessRequestDialog/DeleteAccessRequestDialog';
import { MyAccessRequestsTable } from 'components/Profile/MyAccessRequestsTable/MyAccessRequestsTable';
import { FormMessage, Loader } from 'components/UI';
import { useMyAccessRequestRows, type MyAccessRequestRow, type MyAccessRequestStatus } from 'hooks/useMyAccessRequestRows';
import useNotifications from 'hooks/useNotifications';
import { useUserRequestWithdraw } from 'hooks/useUserRequestWithdraw';

import styles from './MyPrivateDatasetRequests.module.scss';

const STATUSES: MyAccessRequestStatus[] = ['pending', 'approved', 'denied'];

// The user's own requests for access to private Datasets, with the admins' answers (ADR 0082)
export function MyPrivateDatasetRequests() {
  const { t } = useTranslation('profile');
  const { showNotification } = useNotifications();
  const { rows, isLoading, isError } = useMyAccessRequestRows();
  const { mutateAsync: withdraw, isPending: isDeleting } = useUserRequestWithdraw();
  const [statusFilter, setStatusFilter] = useState<MyAccessRequestStatus[]>([]);
  const [rowToDelete, setRowToDelete] = useState<MyAccessRequestRow | null>(null);

  const statusOptions = useMemo(() => STATUSES.map(status => ({ label: t(`private_datasets.status.${status}`), value: status })), [t]);

  const filteredRows = useMemo(
    () => (statusFilter.length === 0 ? rows : rows.filter(row => statusFilter.includes(row.status))),
    [rows, statusFilter],
  );

  const deleteRequest = useCallback(async () => {
    if (!rowToDelete) return;
    try {
      await withdraw(rowToDelete.requestId);
    } catch (error) {
      // 409: an admin answered it since the list was read, and the list now shows the answer
      const isAnswered = (error as { status?: number } | null)?.status === 409;
      showNotification({
        id: 'access_request_delete_failed',
        type: 'error',
        title: t('private_datasets.delete_failed.title'),
        message: t(isAnswered ? 'private_datasets.delete_failed.already_decided' : 'private_datasets.delete_failed.message'),
      });
    }
    setRowToDelete(null);
  }, [rowToDelete, withdraw, showNotification, t]);

  const closeDialog = useCallback(() => setRowToDelete(null), []);

  return (
    <div className={styles.MyPrivateDatasetRequests}>
      {/* Nothing to dim yet: the spinner on the page's white */}
      {isLoading && <Loader transparent />}
      {/* Not an empty list, which would look like no requests at all */}
      {!isLoading && isError && <FormMessage type="error" withBackground message={t('private_datasets.load_failed')} />}
      {!isLoading && !isError && (
        <>
          <div className={styles.Filters}>
            <MultiSelect
              className={styles.StatusFilter}
              panelClassName={styles.FilterPanel}
              value={statusFilter}
              onChange={e => setStatusFilter(e.value)}
              options={statusOptions}
              placeholder={t('private_datasets.filter_by_status')}
              showSelectAll={false}
            />
          </div>
          <MyAccessRequestsTable rows={filteredRows} isFiltered={statusFilter.length > 0} onDelete={setRowToDelete} />
        </>
      )}
      {rowToDelete && (
        <DeleteAccessRequestDialog row={rowToDelete} isDeleting={isDeleting} onConfirm={deleteRequest} onCancel={closeDialog} />
      )}
    </div>
  );
}
