export const ADMIN_ROOT = '/admin';

export const ADMIN_ROUTES = {
  TERMS_AND_CONDITIONS: 'terms-and-conditions',
  PRIVACY_POLICY: 'privacy-policy',
  NOTIFICATION_BANNER: 'notification-banner',
  MAP: 'map-settings',
  LOOK_AND_FEEL: 'look-and-feel',
  PLUGINS: 'plugins',
  DATASETS: 'datasets',
  FILTERS: 'filters',
  EXPORT_SETTINGS: 'export-settings',
  USER_REQUESTS: 'user-requests',
};

export const LOOK_AND_FEEL_ROUTES = {
  LOGO: 'logo',
  COLORS: 'colors',
};

export const FILTERS_ROUTES = {
  NEW: 'new',
  EDIT: 'edit',
};

// The tabs of User requests
export const USER_REQUESTS_ROUTES = {
  PRIVATE_DATASETS: 'private-datasets',
  ADDITIONAL_DATA: 'additional-data',
};

export const ADMIN_PATHS = {
  TERMS_AND_CONDITIONS: `${ADMIN_ROOT}/${ADMIN_ROUTES.TERMS_AND_CONDITIONS}`,
  PRIVACY_POLICY: `${ADMIN_ROOT}/${ADMIN_ROUTES.PRIVACY_POLICY}`,
  NOTIFICATION_BANNER: `${ADMIN_ROOT}/${ADMIN_ROUTES.NOTIFICATION_BANNER}`,
  MAP: `${ADMIN_ROOT}/${ADMIN_ROUTES.MAP}`,
  LOOK_AND_FEEL: `${ADMIN_ROOT}/${ADMIN_ROUTES.LOOK_AND_FEEL}`,
  LOOK_AND_FEEL_LOGO: `${ADMIN_ROOT}/${ADMIN_ROUTES.LOOK_AND_FEEL}/${LOOK_AND_FEEL_ROUTES.LOGO}`,
  LOOK_AND_FEEL_COLORS: `${ADMIN_ROOT}/${ADMIN_ROUTES.LOOK_AND_FEEL}/${LOOK_AND_FEEL_ROUTES.COLORS}`,
  PLUGINS: `${ADMIN_ROOT}/${ADMIN_ROUTES.PLUGINS}`,
  DATASETS: `${ADMIN_ROOT}/${ADMIN_ROUTES.DATASETS}`,
  FILTERS: `${ADMIN_ROOT}/${ADMIN_ROUTES.FILTERS}`,
  FILTERS_NEW: `${ADMIN_ROOT}/${ADMIN_ROUTES.FILTERS}/${FILTERS_ROUTES.NEW}`,
  FILTERS_EDIT: `${ADMIN_ROOT}/${ADMIN_ROUTES.FILTERS}/${FILTERS_ROUTES.EDIT}`, // followed by /:filterId
  EXPORT_SETTINGS: `${ADMIN_ROOT}/${ADMIN_ROUTES.EXPORT_SETTINGS}`,
  USER_REQUESTS: `${ADMIN_ROOT}/${ADMIN_ROUTES.USER_REQUESTS}`,
  USER_REQUESTS_PRIVATE_DATASETS: `${ADMIN_ROOT}/${ADMIN_ROUTES.USER_REQUESTS}/${USER_REQUESTS_ROUTES.PRIVATE_DATASETS}`,
  USER_REQUESTS_ADDITIONAL_DATA: `${ADMIN_ROOT}/${ADMIN_ROUTES.USER_REQUESTS}/${USER_REQUESTS_ROUTES.ADDITIONAL_DATA}`,
};

// The settings page of a Dataset, where its access list is
export const datasetSettingsPath = (datasetId: string) => `${ADMIN_PATHS.DATASETS}/edit/${datasetId}/settings`;

// The page where an admin restricts or opens a Plugin, by its pluginId (ADR 0092)
export const PLUGIN_ACCESS_ROUTE = `${ADMIN_ROUTES.PLUGINS}/:pluginId/access`;
export const pluginAccessPath = (pluginId: string) => `${ADMIN_PATHS.PLUGINS}/${encodeURIComponent(pluginId)}/access`;

export const PAGE_TITLE_KEYS = {
  [ADMIN_PATHS.TERMS_AND_CONDITIONS]: 'terms_and_conditions.title',
  [ADMIN_PATHS.PRIVACY_POLICY]: 'privacy_policy.title',
  [ADMIN_PATHS.NOTIFICATION_BANNER]: 'notification_banner.title',
  [ADMIN_PATHS.MAP]: 'map_settings.title',
  [ADMIN_PATHS.LOOK_AND_FEEL]: 'look_and_feel.title',
  [ADMIN_PATHS.LOOK_AND_FEEL_LOGO]: 'look_and_feel.title',
  [ADMIN_PATHS.LOOK_AND_FEEL_COLORS]: 'look_and_feel.title',
  [ADMIN_PATHS.PLUGINS]: 'plugins.title',
  [ADMIN_PATHS.DATASETS]: 'datasets.title',
  [ADMIN_PATHS.FILTERS]: 'filters.title',
  [ADMIN_PATHS.EXPORT_SETTINGS]: 'export_settings.title',
  [ADMIN_PATHS.USER_REQUESTS]: 'user_requests.title',
  [ADMIN_PATHS.USER_REQUESTS_PRIVATE_DATASETS]: 'user_requests.title',
  [ADMIN_PATHS.USER_REQUESTS_ADDITIONAL_DATA]: 'user_requests.title',
};
