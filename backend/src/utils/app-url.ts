// Where the frontend is served, for the links the backend writes. Read on every call, never at module
// load, so a change of env in a test applies at once.

export interface AppAddress {
  /** Host, with its port if it has one. Names this deployment in an email. */
  host: string;
  /** Origin, then the base path, with no trailing slash. */
  baseUrl: string;
}

const SEGMENT = /^[A-Za-z0-9._-]+$/;

/** APP_BASE_PATH as '' or '/a/b', or undefined when unusable: the frontend's normaliseBasePath (configuration/basePath.ts). */
const getBasePath = (): string | undefined => {
  const trimmed = (process.env.APP_BASE_PATH ?? '').replace(/^\/+|\/+$/g, '');
  if (!trimmed) return '';
  const segments = trimmed.split('/');
  if (segments.some(segment => !SEGMENT.test(segment) || segment === '.' || segment === '..')) return undefined;
  return `/${segments.join('/')}`;
};

/**
 * Undefined while APP_BASE_URL is unset, or when it or APP_BASE_PATH is unusable: no link can be built then.
 * Both mean what they do on the frontend (docs/adr/0084), so a path in APP_BASE_URL is ignored.
 */
export const getAppAddress = (): AppAddress | undefined => {
  const url = URL.parse(process.env.APP_BASE_URL ?? '');
  const basePath = getBasePath();
  if (!url || !['http:', 'https:'].includes(url.protocol) || basePath === undefined) return undefined;
  return { host: url.host, baseUrl: `${url.origin}${basePath}` };
};
