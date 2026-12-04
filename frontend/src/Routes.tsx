import { useMemo } from 'react';
import { QueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { createBrowserRouter, createRoutesFromElements, Route, RouterProvider } from 'react-router';
import PageTitle from './components/PageTitle';
import { PluginPage } from './components/PluginPage/PluginPage';
import PluginErrorPage from './components/PluginErrorPage/PluginErrorPage';
import { ADMIN_ROOT } from './configuration/admin';
import { ROUTER_BASENAME } from './configuration/basePath';
import {
  DATA_CATALOGUE_ROUTE,
  DATASETS_ROUTE,
  METADATA_ROUTE,
  PRIVACY_POLICY_ROUTE,
  PROFILE_ROUTE,
  TERMS_OF_USE_ROUTE,
} from './configuration/routes';
import { AdminPortalGuard } from './guards/AdminPortalGuard';
import useRemotes from './hooks/useRemotes';
import useTheme from './hooks/useTheme';
import { MainLayout } from './layouts';
import { AdminPortalModule } from './modules/AdminPortalModule';
import AvailabilityModule from './modules/AvailabilityModule';
import TermsOfUse from './pages/TermsOfUse';
import Metadata from './pages/Metadata';
import { Profile } from './pages/Profile/Profile';
import DataCatalogue from './pages/DataCatalogue';
import PrivacyPolicy from 'pages/PrivacyPolicy';
import { isSinglePageModule } from './utilities/moduleFederation';
import './utilities/i18n';

import './App.module.scss';

export const queryClient = new QueryClient();

function AppRoutes() {
  const { t } = useTranslation('common');
  const { isLoadingThemeConfig, themeConfig } = useTheme();
  const { plugins, isLoadingRemotes } = useRemotes();
  const pluginRoutes = useMemo(() => plugins.filter(isSinglePageModule), [plugins]);

  const router = useMemo(() => {
    if (isLoadingThemeConfig || isLoadingRemotes) return null;
    return createBrowserRouter(
      createRoutesFromElements(
        <>
          <Route element={<MainLayout />}>
            <Route path="/*" element={<AvailabilityModule />} />
            {!!themeConfig.termsAndConditionsHtml && (
              <Route
                path={TERMS_OF_USE_ROUTE}
                element={
                  <>
                    <PageTitle title={t('page_titles.terms_of_use')} />
                    <TermsOfUse />
                  </>
                }
              />
            )}
            {!!themeConfig.privacyPolicyHtml && (
              <Route
                path={PRIVACY_POLICY_ROUTE}
                element={
                  <>
                    <PageTitle title={t('page_titles.privacy_policy')} />
                    <PrivacyPolicy />
                  </>
                }
              />
            )}
            {[DATA_CATALOGUE_ROUTE, DATASETS_ROUTE].map(path => (
              <Route
                key={path}
                path={path}
                element={
                  <>
                    <PageTitle title={t('page_titles.data_catalogue')} />
                    <DataCatalogue />
                  </>
                }
              />
            ))}
            <Route
              path={METADATA_ROUTE}
              element={
                <>
                  <PageTitle title="SoilHive - Metadata" />
                  <Metadata />
                </>
              }
            />
            <Route
              path={`${PROFILE_ROUTE}/*`}
              element={
                <>
                  <PageTitle title={t('page_titles.profile')} />
                  <Profile />
                </>
              }
            />
            {pluginRoutes.map(({ name, route, requiresAuth, Page, LoginPage }) => (
              // Trailing "/*" delegates matching of every nested path (e.g. `/dashboards/list`,
              // `/dashboards/:id`) to the plugin's own router. Without it, react-router only
              // matches the exact `/${route}` URL, so any deeper/direct-linked plugin URL falls
              // through to the host's catch-all and gets redirected to "/".
              <Route
                key={`/${route}/*`}
                path={`/${route}/*`}
                element={
                  <>
                    <PageTitle title={`SoilHive - ${name}`} />
                    <PluginPage name={name} requiresAuth={requiresAuth} Page={Page} LoginPage={LoginPage} />
                  </>
                }
                // Contains an error thrown while rendering the plugin to its own route, instead of
                // react-router's default error screen replacing the whole app (header included).
                errorElement={<PluginErrorPage name={name} />}
              />
            ))}
          </Route>
          <Route path={`${ADMIN_ROOT}/*`} element={<AdminPortalGuard />}>
            <Route path="*" element={<AdminPortalModule />} />
          </Route>
        </>,
      ),
      { basename: ROUTER_BASENAME },
    );
  }, [isLoadingThemeConfig, isLoadingRemotes, pluginRoutes, t, themeConfig.termsAndConditionsHtml, themeConfig.privacyPolicyHtml]);

  if (!router) return <div />;
  return <RouterProvider router={router} />;
}

export default AppRoutes;
