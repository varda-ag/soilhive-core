import { useId, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { MultiSelect } from 'primereact/multiselect';

import { MoreDataRequestsTable } from 'components/AdminPortal/MoreDataRequestsTable/MoreDataRequestsTable';
import { FormMessage, Loader, TextInput, ToggleButton } from 'components/UI';
import { useAdminMoreDataRequests, type MoreDataRequestStatus } from 'hooks/useAdminMoreDataRequests';
import useTheme from 'hooks/useTheme';

import tabStyles from '../UserRequestsTab.module.scss';
import styles from './MoreDataRequests.module.scss';

const STATUSES: MoreDataRequestStatus[] = ['pending', 'finished', 'withdrawn'];

// Whether users may ask for more data, and the requests they sent, for admins to close (ADR 0087).
// The table shows while asking is off too: turning it off stops new requests only.
export function MoreDataRequests() {
  const { t } = useTranslation('admin');
  const { themeConfig, saveMoreDataRequestsEnabled } = useTheme();
  const { rows, isLoading, isError } = useAdminMoreDataRequests();
  const [searchValue, setSearchValue] = useState('');
  const [statusFilter, setStatusFilter] = useState<MoreDataRequestStatus[]>([]);
  // What the toggle was flipped to, until the save is answered: then the theme config says
  const [savingEnabled, setSavingEnabled] = useState<boolean | null>(null);
  const toggleDescriptionId = useId();

  const isEnabled = savingEnabled ?? themeConfig.userRequests?.moreData === true;

  const handleToggle = async (checked: boolean) => {
    setSavingEnabled(checked);
    try {
      await saveMoreDataRequestsEnabled(checked);
    } catch {
      // Already reported: the failed request shows its own error notification, and the toggle goes back
    } finally {
      setSavingEnabled(null);
    }
  };

  const statusOptions = useMemo(
    () => STATUSES.map(status => ({ label: t(`user_requests.additional_data.status.${status}`), value: status })),
    [t],
  );

  const filteredRows = useMemo(() => {
    const search = searchValue.trim().toLowerCase();
    return rows.filter(
      row =>
        (!search || row.requesterName.toLowerCase().includes(search) || row.email.toLowerCase().includes(search)) &&
        (statusFilter.length === 0 || statusFilter.includes(row.status)),
    );
  }, [rows, searchValue, statusFilter]);

  return (
    <div className={tabStyles.Tab}>
      <div className={tabStyles.Wrapper}>
        <div className={styles.ToggleCard} data-testid="more-data-requests-toggle">
          <div className={styles.ToggleText}>
            <p className={styles.ToggleTitle}>{t('user_requests.additional_data.toggle.title')}</p>
            <p id={toggleDescriptionId} className={styles.ToggleDescription}>
              {t('user_requests.additional_data.toggle.description')}
            </p>
          </div>
          <ToggleButton
            checked={isEnabled}
            disabled={savingEnabled !== null}
            ariaLabel={t('user_requests.additional_data.toggle.title')}
            ariaDescribedBy={toggleDescriptionId}
            onChange={checked => void handleToggle(checked)}
          />
        </div>
        <div className={tabStyles.Header}>
          <h2 className={tabStyles.Title}>{t('user_requests.additional_data.title')}</h2>
          <p className={tabStyles.Description}>{t('user_requests.additional_data.description')}</p>
        </div>
        {isLoading && <Loader />}
        {/* Not an empty or partial list, which would look like nothing (or nothing older) to close */}
        {!isLoading && isError && <FormMessage type="error" withBackground message={t('user_requests.additional_data.load_failed')} />}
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
            </div>
            <MoreDataRequestsTable rows={filteredRows} isFiltered={!!searchValue.trim() || statusFilter.length > 0} />
          </>
        )}
      </div>
    </div>
  );
}
