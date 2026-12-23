import { APP_BASE_URL } from '../utilities/environmentVariables';
import { BASE_PATH, withBasePath } from './basePath';

/**
 * Route pattern for the dataset metadata page. Shared by the router, the SSR
 * route table and the hydration lookup in bootstrap.tsx — those three must
 * match exactly (bootstrap resolves the page component by this literal string),
 * so they read it from here rather than repeating it.
 */
export const METADATA_ROUTE = '/datasets/:id';

// The Data catalogue: server-rendered with no header at DATASETS_ROUTE, in the app at DATA_CATALOGUE_ROUTE (docs/adr/0088)
export const DATASETS_ROUTE = '/datasets';
export const DATA_CATALOGUE_ROUTE = '/data-catalogue';

export const TERMS_OF_USE_ROUTE = '/terms-of-use';
export const PRIVACY_POLICY_ROUTE = '/privacy-policy';

// The signed-in user's own pages (SP-5989), one per item of their side menu (SP-6151)
export const PROFILE_ROUTE = '/profile';

// The user's own pages, in the order of the profile menu
export const PROFILE_ROUTES = {
  MY_PROFILE: 'my-profile',
  SAVED_SEARCHES: 'saved-searches',
  DATA_REQUESTS: 'data-requests',
};

// The tabs of the data requests page, one per kind of request
export const DATA_REQUESTS_ROUTES = {
  PRIVATE_DATASETS: 'private-datasets',
  ADDITIONAL_DATA: 'additional-data',
};

export const PROFILE_PATHS = {
  MY_PROFILE: `${PROFILE_ROUTE}/${PROFILE_ROUTES.MY_PROFILE}`,
  SAVED_SEARCHES: `${PROFILE_ROUTE}/${PROFILE_ROUTES.SAVED_SEARCHES}`,
  DATA_REQUESTS: `${PROFILE_ROUTE}/${PROFILE_ROUTES.DATA_REQUESTS}`,
  DATA_REQUESTS_PRIVATE_DATASETS: `${PROFILE_ROUTE}/${PROFILE_ROUTES.DATA_REQUESTS}/${DATA_REQUESTS_ROUTES.PRIVATE_DATASETS}`,
  DATA_REQUESTS_ADDITIONAL_DATA: `${PROFILE_ROUTE}/${PROFILE_ROUTES.DATA_REQUESTS}/${DATA_REQUESTS_ROUTES.ADDITIONAL_DATA}`,
};

/** In-app path to a dataset's metadata page, for router links; a plain href needs withBasePath. */
export function metadataPath(datasetId: string): string {
  return `/datasets/${encodeURIComponent(datasetId)}`;
}

/**
 * APP_BASE_URL reduced to its origin. Computed once at module load: the value
 * cannot change during the process, so a misconfigured one warns once here
 * instead of on every call. undefined when unset or unparseable.
 */
const configuredBase: string | undefined = (() => {
  if (!APP_BASE_URL) return undefined;
  let url: URL;
  try {
    url = new URL(APP_BASE_URL);
  } catch {
    console.warn('APP_BASE_URL is not a valid absolute URL; falling back to relative app URLs');
    return undefined;
  }
  if (url.pathname !== '/') {
    // The path comes from APP_BASE_PATH alone (ADR 0084), so the two can't disagree.
    console.warn(`APP_BASE_URL must not contain a path; ignoring "${url.pathname}". Set APP_BASE_PATH to serve the app under a path.`);
  }
  return url.origin;
})();

/**
 * Absolute origin the app is served from, with no trailing slash.
 * APP_BASE_URL is the only source under SSR; in the browser
 * window.location.origin is the fallback, so local dev works with the variable
 * unset. Empty when neither is available, which callers read as "stay
 * relative".
 */
function appOrigin(): string {
  if (configuredBase) return configuredBase;
  return typeof window !== 'undefined' ? window.location.origin : '';
}

/**
 * Absolute URL of the app's home: the origin, then APP_BASE_PATH, with no
 * trailing slash. Only the base path when there is no origin.
 */
export function appBaseUrl(): string {
  return `${appOrigin()}${BASE_PATH}`;
}

/** appBaseUrl() as the server renders it, with no window.location fallback: hydrate with this */
export function serverAppBaseUrl(): string {
  return `${configuredBase ?? ''}${BASE_PATH}`;
}

/**
 * Absolute URL for an in-app path — for anything that leaves the app: og:url,
 * export payloads, links handed to plugins.
 */
export function appUrl(path: string): string {
  const origin = appOrigin();
  if (!origin) return withBasePath(path);
  return new URL(withBasePath(path), origin).href;
}

/** Absolute URL of a dataset's metadata page. */
export function metadataUrl(datasetId: string): string {
  return appUrl(metadataPath(datasetId));
}

/** Absolute URL of the Data catalogue, the canonical one of its two addresses. */
export function dataCatalogueUrl(): string {
  return appUrl(DATASETS_ROUTE);
}
