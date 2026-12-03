// First, so asset URLs in the pages below are set under APP_BASE_PATH.
import './publicPath';
import fs from 'node:fs';
import path from 'node:path';
import express, { type Request } from 'express';
import compression from 'compression';
import { render, matchSSRRoute } from '../src/entry-server';
import { isTokenExpired } from '../src/auth/tokenClaims';
import { BASE_PATH, normaliseBasePath, withBasePath } from '../src/configuration/basePath';
import { anchorRelativeUrls } from './indexHtml';
import { DATA_CATALOGUE_ROUTE, DATASETS_ROUTE } from '../src/configuration/routes';

// Rsbuild compiles this to dist/server/index.cjs so __dirname is always
// dist/server/ at runtime.  Client assets are always at dist/client/.
const CLIENT_DIST = path.resolve(__dirname, '../client');

const PORT = Number(process.env.PORT ?? 3000);

// Serving at '/' instead of an unusable APP_BASE_PATH would 404 every asset, so refuse to start (ADR 0084).
if (normaliseBasePath(process.env.APP_BASE_PATH) === undefined) {
  console.error(
    `APP_BASE_PATH "${process.env.APP_BASE_PATH}" is not usable: give path segments of letters, digits, '-', '_' and '.', other than '.' and '..', e.g. /app`,
  );
  process.exit(1);
}

// Runtime env vars are injected at process start (Docker / CI) and never
// change during the process lifetime, so build the inline env script once and
// splice it into the served index.html for every response (see baseHtml
// below).  This replaces the external <script src="/env-config.js"> reference
// so runtime env vars are available before any JS bundle executes — with no
// extra network round-trip and no cache-busting concern.
const _envVars = {
  BACKEND_BASE_URL: process.env.BACKEND_BASE_URL ?? '',
  APP_BASE_URL: process.env.APP_BASE_URL ?? '',
  APP_BASE_PATH: BASE_PATH,
  MAPBOX_ACCESS_TOKEN: process.env.MAPBOX_ACCESS_TOKEN ?? '',
  GTM_CONTAINER_ID: process.env.GTM_CONTAINER_ID ?? '',
  COOKIE_DOMAIN: process.env.COOKIE_DOMAIN ?? '',
  FEATURE_FLAGS: process.env.FEATURE_FLAGS ?? '',
};
const ENV_SCRIPT = `<script>window._env_=${JSON.stringify(_envVars)};</script>`;

// Preconnect to the API origin so the browser can warm DNS/TCP/TLS in parallel
// with bundle execution, cutting handshake latency off the first API request.
// Built once at startup — the env var never changes during the process lifetime.
const PRECONNECT_LINK = (() => {
  const raw = process.env.BACKEND_BASE_URL;
  if (!raw) return null;
  try {
    // `crossorigin` is required: API calls are CORS fetches, and only an
    // anonymous-CORS preconnected socket is reused for them.
    return `<${new URL(raw).origin}>; rel=preconnect; crossorigin`;
  } catch {
    console.warn('BACKEND_BASE_URL is not a valid absolute URL; skipping preconnect header');
    return null;
  }
})();

// Preconnect to the CARTO basemap tile CDNs so the map on the availability page
// (served at both `/` and `/availability`) can start fetching tiles without
// paying DNS/TCP/TLS setup first. Tiles are fetched as anonymous-CORS requests,
// so `crossorigin` is required for the preconnected socket to be reused.
const CARTO_PRECONNECT_LINKS = [
  '<https://basemaps.cartocdn.com>; rel=preconnect; crossorigin',
  '<https://tiles.basemaps.cartocdn.com>; rel=preconnect; crossorigin',
];
const CARTO_PRECONNECT_PATHS = new Set(['/', '/availability']);

// The Data catalogue's still maps are OpenStreetMap tiles (docs/adr/0088)
const OSM_PRECONNECT_LINK = '<https://tile.openstreetmap.org>; rel=preconnect';
const OSM_PRECONNECT_PATHS = new Set([DATASETS_ROUTE, DATA_CATALOGUE_ROUTE]);

// ---------------------------------------------------------------------------
// Bootstrap Express
// ---------------------------------------------------------------------------

const app = express();
// The token cookie's path is case-sensitive, so the mount path must be too:
// '/APP/x' would otherwise be served, and render signed out. Set before the first app.use.
app.set('case sensitive routing', true);
app.use(compression());

// Everything but the probes is served under APP_BASE_PATH, which the proxy
// forwards with the prefix kept (ADR 0084). Paths outside it are a 404.
const appRouter = express.Router();

// Static assets with long-lived cache for hashed filenames.
// index: false so the app's root falls through to the catch-all below and is
// served the env-inlined SPA shell (baseHtml) rather than the raw index.html on disk.
// redirect: false so `/app` is served as it is, not 301'd to `/app/`.
appRouter.use(express.static(CLIENT_DIST, { index: false, redirect: false }));

// ---------------------------------------------------------------------------
// SSR auth resolution
//
// On a document navigation the browser cannot attach an Authorization header
// (the token lives in localStorage, which is never transmitted). The client
// mirrors the token into a `token` cookie (see src/auth/tokenStore.ts) so it
// rides along with the navigation. Read the cookie first, then fall back to
// the Authorization header for any programmatic callers.
// ---------------------------------------------------------------------------

function readTokenCookie(req: Request): string | null {
  const cookieHeader = req.headers.cookie;
  if (!cookieHeader) return null;
  for (const part of cookieHeader.split(';')) {
    const eq = part.indexOf('=');
    if (eq === -1) continue;
    if (part.slice(0, eq).trim() === 'token') {
      return decodeURIComponent(part.slice(eq + 1).trim()) || null;
    }
  }
  return null;
}

function resolveAuthToken(req: Request): string | null {
  const bearer = readTokenCookie(req) ?? req.headers.authorization?.match(/^Bearer (.+)$/)?.[1];
  // Same check as SsrAuthContextProvider on the client, so the hydrated page agrees with this render.
  if (!bearer || isTokenExpired(bearer)) return null;
  return bearer;
}

// ---------------------------------------------------------------------------
// Health check — used by load balancers and Docker HEALTHCHECK. At the root
// whatever APP_BASE_PATH is, since probes hit the pod directly.
// ---------------------------------------------------------------------------

app.get('/health', (_req, res) => {
  res.json({ status: 'ok' });
});

app.get('/ready', (_req, res) => {
  res.json({ status: 'ok' });
});

// ---------------------------------------------------------------------------
// SSR + SPA fallback handler
// ---------------------------------------------------------------------------

const indexHtml = anchorRelativeUrls(fs.readFileSync(path.join(CLIENT_DIST, 'index.html'), 'utf-8'), BASE_PATH);

// Inline the runtime env config into the SPA shell so it is served with every
// response — no separate /env-config.js request. All response paths (SSR, SPA
// fallback, error fallback) build on this.
const baseHtml = indexHtml.replace('<script src="/env-config.js"></script>', ENV_SCRIPT);

// Use use() as the catch-all — compatible with Express 4 and Express 5
// (Express 5 removed support for the bare `*` wildcard in app.get).
// req.url is the in-app URL: the router's mount path (APP_BASE_PATH) is removed.
appRouter.use((req, res) => {
  const url = req.url;
  const pathname = new URL(url, 'http://localhost').pathname;

  const linkValues = PRECONNECT_LINK ? [PRECONNECT_LINK] : [];
  if (CARTO_PRECONNECT_PATHS.has(pathname)) linkValues.push(...CARTO_PRECONNECT_LINKS);
  if (OSM_PRECONNECT_PATHS.has(pathname)) linkValues.push(OSM_PRECONNECT_LINK);
  if (linkValues.length > 0) res.setHeader('Link', linkValues.join(', '));

  // Only spend cycles on auth resolution for routes that actually SSR.
  let authToken: string | null = null;
  const matchedPattern = matchSSRRoute(pathname);
  if (matchedPattern) {
    authToken = resolveAuthToken(req);
  }

  render(url, { authToken })
    .then(result => {
      if (result !== null && 'redirect' in result) {
        res.redirect(302, withBasePath(result.redirect));
        return;
      }
      if (result !== null) {
        const { html: ssrContent, dehydratedState, head } = result;
        // SSR route: inject server-rendered HTML and mark the root element so
        // the client-side hydration path is chosen instead of a full SPA boot.
        // baseHtml already has window._env_ inlined (see ENV_SCRIPT); append the
        // React Query state right after it so both are set before any bundle runs.
        const headReplaced = head ? baseHtml.replace('<!--ssr-head-->\n    <title>SoilHive</title>', head) : baseHtml;
        const html = headReplaced
          .replace('<div id="root"><!--ssr-outlet--></div>', `<div id="root" data-ssr-page="${matchedPattern}">${ssrContent}</div>`)
          .replace(ENV_SCRIPT, `${ENV_SCRIPT}<script>window.__REACT_QUERY_STATE__=${JSON.stringify(dehydratedState)};</script>`);

        res.status(200).set({ 'Content-Type': 'text/html' }).send(html);
      } else {
        // Non-SSR route: serve the SPA shell and let client-side routing handle it.
        res.status(200).set({ 'Content-Type': 'text/html' }).send(baseHtml);
      }
    })
    .catch(err => {
      console.error('SSR render error:', err);
      // On render failure fall back to the SPA shell so the user sees the app.
      res.status(200).set({ 'Content-Type': 'text/html' }).send(baseHtml);
    });
});

app.use(BASE_PATH || '/', appRouter);
app.use((_req, res) => {
  res.sendStatus(404);
});

app.listen(PORT, () => {
  console.log(`Server listening on http://localhost:${PORT}`);
});
