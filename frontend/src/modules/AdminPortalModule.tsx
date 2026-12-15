import { useTranslation } from 'react-i18next';
import { Navigate, Route, Routes } from 'react-router';
import PageTitle from 'components/PageTitle';
import {
  TermsAndConditions,
  DatasetsPublication,
  ExportSettings,
  LookAndFeel,
  MapBasedFilters,
  MapSettings,
  NotificationBanner,
  Plugins,
  PrivacyPolicy,
  UserRequests,
} from '../pages/AdminPortal';
import { ADMIN_ROOT, ADMIN_ROUTES, FILTERS_ROUTES, PLUGIN_ACCESS_ROUTE } from '../configuration/admin';
import {
  ADMIN_PORTAL_DATA_MENU,
  ADMIN_PORTAL_LEGAL_MENU,
  ADMIN_PORTAL_UI_MENU,
  ADMIN_PORTAL_USERS_MENU,
  MAP_BASED_FILTERS,
  useEntitlements,
} from 'hooks/useEntitlementsHook';
import { DatasetsGeneralInfoStep } from '../pages/AdminPortal/DatasetsGeneralInfoStep/DatasetsGeneralInfoStep';
import { DatasetsPublicationStepsLayout } from '../layouts/DatasetsPublicationStepsLayout/DatasetsPublicationStepsLayout';
import { DatasetsSoilDataStep } from '../pages/AdminPortal/DatasetsSoilDataStep/DatasetsSoilDataStep';
import { DatasetsMappingsStep } from '../pages/AdminPortal/DatasetsMappingsStep/DatasetsMappingsStep';
import { DatasetsPreviewStep } from '../pages/AdminPortal/DatasetsPreviewStep/DatasetsPreviewStep';
import { DatasetsSettingsPage } from '../pages/AdminPortal/DatasetsSettingsPage/DatasetsSettingsPage';
import { PluginAccessPage } from '../pages/AdminPortal/PluginAccessPage/PluginAccessPage';
import { DatasetsEditRedirect } from '../pages/AdminPortal/DatasetsEditRedirect';
import { IngestionFlowProvider } from '../contexts/IngestionFlowContext';
import { IngestionFlowGuard } from '../guards/IngestionFlowGuard';
import { CreateFilter } from 'pages/AdminPortal/CreateFilter/CreateFilter';
import { EditFilter } from 'pages/AdminPortal/EditFilter/EditFilter';

function DatasetsRoutes() {
  const { t } = useTranslation('admin');

  return (
    <Routes>
      <Route
        index
        element={
          <>
            <PageTitle title={t('page_titles.datasets')} />
            <DatasetsPublication />
          </>
        }
      />
      <Route element={<DatasetsPublicationStepsLayout />}>
        <Route
          path={'new'}
          element={
            <>
              <PageTitle title={`${t('page_titles.datasets')} - ${t('datasets.general_info.title')}`} />
              <DatasetsGeneralInfoStep />
            </>
          }
        />
      </Route>
      <Route path="/edit/:id" element={<DatasetsPublicationStepsLayout />}>
        <Route index element={<DatasetsEditRedirect />} />
        <Route
          path={'general-info'}
          element={
            <>
              <PageTitle title={`${t('page_titles.datasets')} - ${t('datasets.general_info.title')}`} />
              <DatasetsGeneralInfoStep />
            </>
          }
        />
        <Route
          path={'soil-data'}
          element={
            <>
              <PageTitle title={`${t('page_titles.datasets')} - ${t('datasets.soil_data.title')}`} />
              <DatasetsSoilDataStep />
            </>
          }
        />
        <Route
          path={'mappings'}
          element={
            <>
              <PageTitle title={`${t('page_titles.datasets')} - ${t('datasets.mappings.title')}`} />
              <DatasetsMappingsStep />
            </>
          }
        />
        <Route
          path={'preview'}
          element={
            <>
              <PageTitle title={`${t('page_titles.datasets')} - ${t('datasets.preview.title')}`} />
              <DatasetsPreviewStep />
            </>
          }
        />
        {/* TODO: quality check step will be implemented in a future version */}
        {/* <Route
          path={'quality-check'}
          element={
            <>
              <PageTitle title={`${t('page_titles.datasets')} - ${t('datasets.quality_check.title')}`} />
              <DatasetsQualityCheckStep />
            </>
          }
        /> */}
      </Route>
      <Route
        path={'/edit/:id/settings'}
        element={
          <>
            <PageTitle title={`${t('page_titles.datasets')} - ${t('datasets.settings.title')}`} />
            <DatasetsSettingsPage />
          </>
        }
      />
    </Routes>
  );
}

export function AdminPortalModule() {
  const { t } = useTranslation('admin');
  const { can } = useEntitlements();

  return (
    <IngestionFlowProvider>
      <IngestionFlowGuard />
      <Routes>
        <Route
          index
          element={<Navigate to={can(ADMIN_PORTAL_DATA_MENU) ? ADMIN_ROUTES.DATASETS : ADMIN_ROUTES.TERMS_AND_CONDITIONS} replace />}
        />
        {can(ADMIN_PORTAL_UI_MENU) && (
          <>
            <Route
              path={ADMIN_ROUTES.NOTIFICATION_BANNER}
              element={
                <>
                  <PageTitle title={t('page_titles.notification_banner')} />
                  <NotificationBanner />
                </>
              }
            />
            <Route
              path={ADMIN_ROUTES.MAP}
              element={
                <>
                  <PageTitle title={t('page_titles.map_settings')} />
                  <MapSettings />
                </>
              }
            />
            <Route
              path={`${ADMIN_ROUTES.LOOK_AND_FEEL}/*`}
              element={
                <>
                  <PageTitle title={t('page_titles.look_and_feel')} />
                  <LookAndFeel />
                </>
              }
            />
            <Route
              path={ADMIN_ROUTES.PLUGINS}
              element={
                <>
                  <PageTitle title={t('page_titles.plugins')} />
                  <Plugins />
                </>
              }
            />
            <Route
              path={PLUGIN_ACCESS_ROUTE}
              element={
                <>
                  <PageTitle title={`${t('page_titles.plugins')} - ${t('plugin_access.title')}`} />
                  <PluginAccessPage />
                </>
              }
            />
          </>
        )}

        {can(ADMIN_PORTAL_DATA_MENU) && (
          <>
            <Route path={`${ADMIN_ROUTES.DATASETS}/*`}>
              <Route path="*" element={<DatasetsRoutes />} />
            </Route>
            <Route
              path={ADMIN_ROUTES.EXPORT_SETTINGS}
              element={
                <>
                  <PageTitle title={t('page_titles.export_settings')} />
                  <ExportSettings />
                </>
              }
            />
          </>
        )}
        {can(MAP_BASED_FILTERS) && (
          <>
            <Route
              path={ADMIN_ROUTES.FILTERS}
              element={
                <>
                  <PageTitle title={t('page_titles.filters')} />
                  <MapBasedFilters />
                </>
              }
            />
            <Route
              path={`${ADMIN_ROUTES.FILTERS}/${FILTERS_ROUTES.NEW}`}
              element={
                <>
                  <PageTitle title={t('page_titles.filters')} />
                  <CreateFilter />
                </>
              }
            />
            <Route
              path={`${ADMIN_ROUTES.FILTERS}/${FILTERS_ROUTES.EDIT}/:filterId`}
              element={
                <>
                  <PageTitle title={t('page_titles.filters')} />
                  <EditFilter />
                </>
              }
            />
          </>
        )}
        {can(ADMIN_PORTAL_USERS_MENU) && (
          <>
            <Route
              path={`${ADMIN_ROUTES.USER_REQUESTS}/*`}
              element={
                <>
                  <PageTitle title={t('page_titles.user_requests')} />
                  <UserRequests />
                </>
              }
            />
          </>
        )}
        {can(ADMIN_PORTAL_LEGAL_MENU) && (
          <>
            <Route
              path={ADMIN_ROUTES.TERMS_AND_CONDITIONS}
              element={
                <>
                  <PageTitle title={t('page_titles.terms_and_conditions')} />
                  <TermsAndConditions />
                </>
              }
            />
            <Route
              path={ADMIN_ROUTES.PRIVACY_POLICY}
              element={
                <>
                  <PageTitle title={t('page_titles.privacy_policy')} />
                  <PrivacyPolicy />
                </>
              }
            />
          </>
        )}
        <Route path="*" element={<Navigate to={ADMIN_ROOT} replace />} />
      </Routes>
    </IngestionFlowProvider>
  );
}
