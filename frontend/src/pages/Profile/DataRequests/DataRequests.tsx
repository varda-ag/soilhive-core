import { useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { Navigate, Outlet, Route, Routes, useLocation, useNavigate } from 'react-router';

import { Tabs } from 'components/UI';
import { DATA_REQUESTS_ROUTES, PROFILE_PATHS } from 'configuration/routes';
import { MyPrivateDatasetRequests } from './MyPrivateDatasetRequests/MyPrivateDatasetRequests';

import styles from './DataRequests.module.scss';

function DataRequestsLayout() {
  const { t } = useTranslation('profile');
  const { pathname } = useLocation();
  const navigate = useNavigate();

  // Requests for additional data will be a tab of their own
  const tabsData = useMemo(
    () => [{ value: PROFILE_PATHS.DATA_REQUESTS_PRIVATE_DATASETS, label: t('data_requests.tabs.private_datasets') }],
    [t],
  );

  return (
    <div className={styles.DataRequests}>
      <section className={styles.Card}>
        <div className={styles.Header}>
          <h1 className={styles.Title}>{t('data_requests.title')}</h1>
          <p className={styles.Description}>{t('data_requests.description')}</p>
        </div>
        <Tabs className={styles.Tabs} tabsData={tabsData} activeTab={pathname} onChange={navigate} />
        <Outlet />
      </section>
    </div>
  );
}

// What the user asked the admins for, one tab per kind of request
export function DataRequests() {
  return (
    <Routes>
      <Route element={<DataRequestsLayout />}>
        <Route index element={<Navigate to={DATA_REQUESTS_ROUTES.PRIVATE_DATASETS} replace />} />
        <Route path={DATA_REQUESTS_ROUTES.PRIVATE_DATASETS} element={<MyPrivateDatasetRequests />} />
        <Route path="*" element={<Navigate to={PROFILE_PATHS.DATA_REQUESTS} replace />} />
      </Route>
    </Routes>
  );
}
