import { useCallback, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { MultiSelect } from 'primereact/multiselect';

import { DeleteMoreDataRequestDialog } from 'components/Profile/DeleteMoreDataRequestDialog/DeleteMoreDataRequestDialog';
import { MyMoreDataRequestsTable } from 'components/Profile/MyMoreDataRequestsTable/MyMoreDataRequestsTable';
import { FormMessage, Loader } from 'components/UI';
import { useMyMoreDataRequestRows, type MyMoreDataRequestRow, type MyMoreDataRequestStatus } from 'hooks/useMyMoreDataRequestRows';
import useNotifications from 'hooks/useNotifications';
import { useUserRequestWithdraw } from 'hooks/useUserRequestWithdraw';

import styles from '../DataRequestsTab.module.scss';

const STATUSES: MyMoreDataRequestStatus[] = ['pending', 'finished'];

// The user's own requests for more data, with the admins' messages on closing them (ADR 0087).
// Shown whether or not the deployment takes new ones: turning that off leaves the sent ones.
export function MyAdditionalDataRequests() {
  const { t } = useTranslation('profile');
  const { showNotification } = useNotifications();
  const { rows, isLoading, isError } = useMyMoreDataRequestRows();
  const { mutateAsync: withdraw, isPending: isDeleting } = useUserRequestWithdraw();
  const [statusFilter, setStatusFilter] = useState<MyMoreDataRequestStatus[]>([]);
  const [rowToDelete, setRowToDelete] = useState<MyMoreDataRequestRow | null>(null);

  const statusOptions = useMemo(() => STATUSES.map(status => ({ label: t(`additional_data.status.${status}`), value: status })), [t]);

  const filteredRows = useMemo(
    () => (statusFilter.length === 0 ? rows : rows.filter(row => statusFilter.includes(row.status))),
    [rows, statusFilter],
  );

  const deleteRequest = useCallback(async () => {
    if (!rowToDelete) return;
    try {
      await withdraw(rowToDelete.id);
    } catch (error) {
      // 409: an admin closed it since the list was read, and the list now shows it closed
      const isClosed = (error as { status?: number } | null)?.status === 409;
      showNotification({
        id: 'more_data_request_delete_failed',
        type: 'error',
        title: t('data_requests.delete_failed.title'),
        message: t(isClosed ? 'additional_data.delete_failed.already_closed' : 'data_requests.delete_failed.message'),
      });
    }
    setRowToDelete(null);
  }, [rowToDelete, withdraw, showNotification, t]);

  const closeDialog = useCallback(() => setRowToDelete(null), []);

  return (
    <div className={styles.DataRequestsTab}>
      {/* Nothing to dim yet: the spinner on the page's white */}
      {isLoading && <Loader transparent />}
      {/* Not an empty list, which would look like no requests at all */}
      {!isLoading && isError && <FormMessage type="error" withBackground message={t('data_requests.load_failed')} />}
      {!isLoading && !isError && (
        <>
          <div className={styles.Filters}>
            <MultiSelect
              className={styles.StatusFilter}
              panelClassName={styles.FilterPanel}
              value={statusFilter}
              onChange={e => setStatusFilter(e.value)}
              options={statusOptions}
              placeholder={t('data_requests.filter_by_status')}
              showSelectAll={false}
            />
          </div>
          <MyMoreDataRequestsTable rows={filteredRows} isFiltered={statusFilter.length > 0} onDelete={setRowToDelete} />
        </>
      )}
      {rowToDelete && (
        <DeleteMoreDataRequestDialog row={rowToDelete} isDeleting={isDeleting} onConfirm={deleteRequest} onCancel={closeDialog} />
      )}
    </div>
  );
}
