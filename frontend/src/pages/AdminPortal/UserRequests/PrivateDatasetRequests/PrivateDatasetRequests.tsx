import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { MultiSelect } from 'primereact/multiselect';

import { AccessRequestsTable } from 'components/AdminPortal/AccessRequestsTable/AccessRequestsTable';
import { FormMessage, Loader, TextInput } from 'components/UI';
import { useAdminAccessRequests } from 'hooks/useAdminAccessRequests';
import type { AccessRequestItemStatus } from 'types/backend';

import tabStyles from '../UserRequestsTab.module.scss';
import styles from './PrivateDatasetRequests.module.scss';

const STATUSES: AccessRequestItemStatus[] = ['pending', 'approved', 'denied', 'withdrawn'];

// The Access Requests to private Datasets, for data admins to accept or decline (ADR 0082)
export function PrivateDatasetRequests() {
  const { t } = useTranslation('admin');
  const { rows, isLoading, isError } = useAdminAccessRequests();
  const [searchValue, setSearchValue] = useState('');
  const [statusFilter, setStatusFilter] = useState<AccessRequestItemStatus[]>([]);
  const [datasetFilter, setDatasetFilter] = useState<string[]>([]);

  const statusOptions = useMemo(
    () => STATUSES.map(status => ({ label: t(`user_requests.private_datasets.status.${status}`), value: status })),
    [t],
  );

  // The Datasets that have requests, by name
  const datasetOptions = useMemo(() => {
    const names = new Map(rows.map(row => [row.datasetSlug, row.datasetName]));
    return [...names].map(([value, label]) => ({ label, value })).sort((a, b) => a.label.localeCompare(b.label));
  }, [rows]);

  const filteredRows = useMemo(() => {
    const search = searchValue.trim().toLowerCase();
    return rows.filter(
      row =>
        (!search || row.requesterName.toLowerCase().includes(search) || row.email.toLowerCase().includes(search)) &&
        (statusFilter.length === 0 || statusFilter.includes(row.status)) &&
        (datasetFilter.length === 0 || datasetFilter.includes(row.datasetSlug)),
    );
  }, [rows, searchValue, statusFilter, datasetFilter]);

  return (
    <div className={tabStyles.Tab}>
      <div className={tabStyles.Wrapper}>
        <div className={tabStyles.Header}>
          <h2 className={tabStyles.Title}>{t('user_requests.private_datasets.title')}</h2>
          <p className={tabStyles.Description}>{t('user_requests.private_datasets.description')}</p>
        </div>
        {isLoading && <Loader />}
        {/* Not an empty or partial list, which would look like nothing (or nothing older) to decide */}
        {!isLoading && isError && <FormMessage type="error" withBackground message={t('user_requests.private_datasets.load_failed')} />}
        {!isLoading && !isError && (
          <>
            <div className={tabStyles.Filters}>
              <TextInput
                className={tabStyles.Search}
                size="small"
                value={searchValue}
                placeholder={t('user_requests.search_placeholder')}
                isSearch
                isClearable
                onChange={setSearchValue}
              />
              <MultiSelect
                className={tabStyles.StatusFilter}
                panelClassName={tabStyles.FilterPanel}
                value={statusFilter}
                onChange={e => setStatusFilter(e.value)}
                options={statusOptions}
                placeholder={t('user_requests.filter_by_status')}
                showSelectAll={false}
              />
              <MultiSelect
                className={styles.DatasetFilter}
                panelClassName={tabStyles.FilterPanel}
                value={datasetFilter}
                onChange={e => setDatasetFilter(e.value)}
                options={datasetOptions}
                placeholder={t('user_requests.private_datasets.filter_by_dataset')}
                showSelectAll={false}
              />
            </div>
            <AccessRequestsTable
              rows={filteredRows}
              isFiltered={!!searchValue.trim() || statusFilter.length > 0 || datasetFilter.length > 0}
            />
          </>
        )}
      </div>
    </div>
  );
}
