import React from 'react';
import { renderToString } from 'react-dom/server';
import { StaticRouter, Routes, Route } from 'react-router';
import { QueryClient, QueryClientProvider, dehydrate } from '@tanstack/react-query';
import i18n from 'i18next';
import { initReactI18next } from 'react-i18next';

import adminTranslations from '../public/locales/en/admin.json';
import catalogueTranslations from '../public/locales/en/catalogue.json';
import commonTranslations from '../public/locales/en/common.json';
import metadataTranslations from '../public/locales/en/metadata.json';
import { NotificationProvider, ThemeProvider } from './contexts';
import MetadataPage from './pages/Metadata';
import DataCataloguePage from './pages/DataCatalogue';
import { ssrAuthStore } from './auth/ssrAuthStore';
import { SsrAuthContextProvider } from './auth/AuthContextProvider';
import { buildMetadataHeadHtml } from './utilities/buildMetadataHead';
import { buildCatalogueHeadHtml } from './utilities/buildCatalogueHead';
import { CATALOGUE_DATASETS_QUERY_KEY } from './hooks/useCatalogueDatasets';
import { DATASETS_ROUTE, METADATA_ROUTE } from './configuration/routes';
import { ROUTER_BASENAME, withBasePath } from './configuration/basePath';
import type { Dataset } from 'types/backend';

// Initialize i18next synchronously for SSR — no HTTP backend, no browser
// language detector.  Translation files are imported directly so server
// rendering produces real strings rather than raw keys.
if (!i18n.isInitialized) {
  i18n.use(initReactI18next).init({
    resources: {
      en: {
        admin: adminTranslations,
        catalogue: catalogueTranslations,
        common: commonTranslations,
        metadata: metadataTranslations,
      },
    },
    lng: 'en',
    fallbackLng: 'en',
    interpolation: { escapeValue: false },
  });
}

/**
 * Map of URL path patterns to their SSR-capable page components.
 * Only pages listed here will be server-side rendered; all other
 * routes fall through to the standard SPA index.html.
 */
const SSR_ROUTES: Record<string, React.ComponentType> = {
  [METADATA_ROUTE]: MetadataPage,
  [DATASETS_ROUTE]: DataCataloguePage,
};

/**
 * The list of URL path patterns that have SSR-capable components.
 * Exported so server/index.ts can decide whether to resolve auth
 * before calling render() — without duplicating the route list.
 */
export const SSR_ROUTE_PATHS: string[] = Object.keys(SSR_ROUTES);

/** Percent-decodes one path segment, leaving a malformed one as-is. */
function decodePathSegment(segment: string): string {
  try {
    return decodeURIComponent(segment);
  } catch {
    return segment;
  }
}

function pathMatchesPattern(pattern: string, pathname: string): boolean {
  const re = new RegExp('^' + pattern.replace(/:[^/]+/g, '[^/]+') + '$');
  return re.test(pathname);
}

/** The pathname without one trailing slash, as react-router matches it: "/datasets/" is "/datasets" */
export function withoutTrailingSlash(pathname: string): string {
  return pathname.length > 1 && pathname.endsWith('/') ? pathname.slice(0, -1) : pathname;
}

/**
 * Returns the matched route pattern (e.g. '/datasets/:id') for a given
 * pathname, or null if no SSR route matches. A trailing slash is ignored.
 */
export function matchSSRRoute(pathname: string): string | null {
  const path = withoutTrailingSlash(pathname);
  return SSR_ROUTE_PATHS.find(p => pathMatchesPattern(p, path)) ?? null;
}

/**
 * Render an in-app URL (the base path already removed) to an HTML string.
 *
 * Called by the Express server for each incoming request whose path
 * matches one of the SSR_ROUTES above.
 *
 * `context.authToken` — when provided by the server (read from the auth header),
 * it is placed into ssrAuthStore so that any httpClient calls made
 * during renderToString can attach a Bearer token to backend requests.
 *
 * Returns null when no matching SSR component is registered so the
 * server can fall back to serving the SPA shell instead.
 */
export async function render(
  url: string,
  context?: { authToken?: string | null },
): Promise<{ html: string; dehydratedState: unknown; head: string } | { redirect: string } | null> {
  // Without a trailing slash, so the datasetMatch below reads "/datasets/abc/" as "/datasets/abc"
  const pathname = withoutTrailingSlash(new URL(url, 'http://localhost').pathname);
  const matchedPattern = matchSSRRoute(pathname);
  const PageComponent = matchedPattern ? SSR_ROUTES[matchedPattern] : null;

  if (!PageComponent) return null;

  // The Data catalogue renders as a signed-out visitor, the same for everyone (docs/adr/0088)
  const isCatalogue = matchedPattern === DATASETS_ROUTE;
  const authToken = isCatalogue ? null : (context?.authToken ?? null);
  ssrAuthStore.set(authToken);

  const queryClient = new QueryClient();

  const backendUrl = process.env.BACKEND_BASE_URL ?? '';

  const buildHeaders = (): HeadersInit => {
    const headers: HeadersInit = { 'Content-Type': 'application/json' };
    if (authToken) headers['Authorization'] = `Bearer ${authToken}`;
    return headers;
  };

  // Prefetch route-specific queries so renderToString sees real data.
  const datasetMatch = matchedPattern === METADATA_ROUTE ? pathname.match(/^\/datasets\/([^/]+)$/) : null;
  // Decoded, because react-router hands the client a decoded param: the prefetched
  // query key has to be the one the client reads, and metadataPath re-encodes when
  // building URLs. Anything putting it back into a URL must re-encode it.
  const datasetId = datasetMatch ? decodePathSegment(datasetMatch[1]) : undefined;
  if (datasetId) {
    // Set by the dataset prefetch below when the backend answers 404. The backend hides datasets
    // that are not PUBLISHED from a non-admin caller (ADR 0034), so unpublished, purged and
    // misspelt arrive here as one indistinguishable answer — and all three redirect home. This
    // replaces an SSR-side status check that decided the rule itself; the backend now owns it.
    let datasetMissing = false;
    await Promise.all([
      queryClient.prefetchQuery({
        queryKey: ['dataset', datasetId],
        queryFn: async () => {
          // Re-encoded: datasetId is decoded, so an id containing a slash would
          // otherwise split into two path segments and hit the wrong endpoint.
          const res = await fetch(`${backendUrl}/datasets/${encodeURIComponent(datasetId)}`, { headers: buildHeaders() });
          // Returned rather than thrown: a 404 is a definitive answer, and throwing would make
          // react-query retry it three times with backoff while SSR blocks on the response.
          if (res.status === 404) {
            datasetMissing = true;
            return null;
          }
          if (!res.ok) throw new Error(`HTTP ${res.status}`);
          return res.json();
        },
      }),
      queryClient.prefetchQuery({
        queryKey: ['licenses'],
        queryFn: async () => {
          const res = await fetch(`${backendUrl}/licenses`, { headers: buildHeaders() });
          if (!res.ok) throw new Error(`HTTP ${res.status}`);
          return res.json();
        },
      }),
      queryClient.prefetchQuery({
        queryKey: ['soilProperties'],
        queryFn: async () => {
          const res = await fetch(`${backendUrl}/soil-properties`, { headers: buildHeaders() });
          if (!res.ok) throw new Error(`HTTP ${res.status}`);
          return res.json();
        },
      }),
    ]);

    if (datasetMissing) {
      ssrAuthStore.set(null);
      return { redirect: '/' };
    }
  }

  if (isCatalogue) {
    await Promise.all([
      queryClient.prefetchQuery({
        queryKey: CATALOGUE_DATASETS_QUERY_KEY,
        queryFn: async () => {
          const res = await fetch(`${backendUrl}/datasets`, { headers: buildHeaders() });
          if (!res.ok) throw new Error(`HTTP ${res.status}`);
          return res.json();
        },
      }),
      // Without them the cards only lack their soil properties, which the browser fetches again
      queryClient.prefetchQuery({
        queryKey: ['soilProperties'],
        queryFn: async () => {
          const res = await fetch(`${backendUrl}/soil-properties`, { headers: buildHeaders() });
          if (!res.ok) throw new Error(`HTTP ${res.status}`);
          return res.json();
        },
      }),
    ]);

    // The SPA shell then fetches them in the browser
    if (!queryClient.getQueryData(CATALOGUE_DATASETS_QUERY_KEY)) {
      ssrAuthStore.set(null);
      return null;
    }
  }

  // Prefetch theme config so ThemeProvider has data during renderToString.
  // Logo is intentionally excluded — URL.createObjectURL() is browser-only.
  await queryClient.prefetchQuery({
    queryKey: ['/configs/theme'],
    queryFn: async () => {
      const res = await fetch(`${backendUrl}/configs/theme`, { headers: buildHeaders() });
      if (res.status === 404) return null;
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return res.json();
    },
  });

  const dehydratedState = dehydrate(queryClient);

  let head = '';
  if (isCatalogue) {
    head = buildCatalogueHeadHtml(i18n.t('common:page_titles.data_catalogue'), i18n.t('catalogue:head_description'));
  }
  if (datasetId) {
    const cachedDataset = queryClient.getQueryData<Dataset>(['dataset', datasetId]);
    if (cachedDataset?.name) {
      head = buildMetadataHeadHtml(cachedDataset.name, datasetId);
    }
  }

  try {
    const html = renderToString(
      <QueryClientProvider client={queryClient}>
        <NotificationProvider>
          <SsrAuthContextProvider>
            <ThemeProvider>
              <StaticRouter basename={ROUTER_BASENAME} location={withBasePath(pathname)}>
                <Routes>
                  <Route path={matchedPattern!} element={<PageComponent />} />
                </Routes>
              </StaticRouter>
            </ThemeProvider>
          </SsrAuthContextProvider>
        </NotificationProvider>
      </QueryClientProvider>,
    );

    return { html, dehydratedState, head };
  } finally {
    ssrAuthStore.set(null);
  }
}
