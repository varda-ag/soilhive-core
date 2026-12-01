import { useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { Navigate, Outlet, Route, Routes, useLocation, useNavigate } from 'react-router';
import { AdminPageTabs } from 'components/AdminPortal/AdminPageTabs/AdminPageTabs';
import { ADMIN_PATHS, USER_REQUESTS_ROUTES } from '../../../configuration/admin';
import { PrivateDatasetRequests } from './PrivateDatasetRequests/PrivateDatasetRequests';

import styles from './UserRequests.module.scss';

function UserRequestsLayout() {
  const { t } = useTranslation('admin');
  const { pathname } = useLocation();
  const navigate = useNavigate();

  // Requests for additional data (SP-6063) will be a tab of their own
  const tabsConfig = useMemo(
    () => [{ value: ADMIN_PATHS.USER_REQUESTS_PRIVATE_DATASETS, label: t('user_requests.tabs.private_datasets') }],
    [t],
  );

  return (
    <div className={styles.Layout}>
      <AdminPageTabs tabsData={tabsConfig} activeTab={pathname} onChange={navigate} />
      <div className={styles.Content}>
        <Outlet />
      </div>
    </div>
  );
}

// The requests users send to the admins, one tab per kind
export function UserRequests() {
  return (
    <Routes>
      <Route element={<UserRequestsLayout />}>
        <Route index element={<Navigate to={USER_REQUESTS_ROUTES.PRIVATE_DATASETS} replace />} />
        <Route path={USER_REQUESTS_ROUTES.PRIVATE_DATASETS} element={<PrivateDatasetRequests />} />
        <Route path="*" element={<Navigate to={ADMIN_PATHS.USER_REQUESTS} replace />} />
      </Route>
    </Routes>
  );
}
