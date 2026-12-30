# Development Setup

## Prerequisites

- **Node.js 24** — use [nvm](https://github.com/nvm-sh/nvm) or [fnm](https://github.com/Schniz/fnm) to manage versions
- **pnpm** — do not use npm or yarn

## Install dependencies

`frontend/` is installed independently — it is **not** a member of the repo root's pnpm workspace (root's `pnpm-workspace.yaml` has no `packages:` list, so `pnpm install -r` from the repo root only installs the root's own tooling dependencies, not `frontend/`'s). Install from inside `frontend/` itself:

```sh
cd frontend
pnpm install
```

The same applies to `backend/` (npm-managed, installed via `npm i` from inside `backend/`) and to `frontend-plugin-example/` (see `docs/frontend/plugin-development.md`) — each subproject is installed on its own; there is no single command that installs all of them.

## Environment variables

The frontend reads runtime configuration from `frontend/public/env-config.js`. This file is loaded as a `<script>` tag before any JS bundle and exposes values on `window._env_`.

Create the file before starting the dev server:

```js
// frontend/public/env-config.js
window._env_ = {
  BACKEND_BASE_URL: 'http://localhost:4001',
  APP_BASE_URL: 'http://localhost:3000',
  APP_BASE_PATH: '',       // optional — path the app is served under, e.g. '/app'; '' for the domain root
  MAPBOX_ACCESS_TOKEN: '<your Mapbox token, or empty string to disable the map>',
  GTM_CONTAINER_ID: '',    // optional — Google Tag Manager container ID, for usage analytics (analytics.md)
  COOKIE_DOMAIN: '',       // optional — overrides cookie domain for consent banner
  FEATURE_FLAGS: '',       // optional — frontend feature flags
  IDP_LINK_EDIT_PERSONAL_DATA: '', // optional — see below
  IDP_LINK_CHANGE_PASSWORD: '',
  IDP_LINK_DELETE_ACCOUNT: '',
};
```

`BACKEND_BASE_URL` must point to a running backend. `APP_BASE_URL` is the public base serving the app itself; it is used to build absolute links to the app — `og:url` on the server-rendered metadata page, the metadata URLs sent with an export, and the URLs handed to plugins. It must be an origin with no path (`https://app.example.com`): the path comes from `APP_BASE_PATH` alone. A path, trailing slash, query or fragment is dropped with a warning at startup. In the browser it falls back to `window.location.origin` when unset; server-side rendering has no fallback at all. `MAPBOX_ACCESS_TOKEN` is required to render the map; the app will load without it but map tiles won't appear.

`APP_BASE_PATH` serves the app under a path, e.g. `/app` for `https://www.example.com/app` ([ADR 0084](../adr/0084-the-app-is-served-under-a-base-path-set-at-container-start.md)). `app`, `/app` and `/app/` all mean `/app`; unset, empty or `/` means the domain root. The server reads it at start, so one build serves any path, and it refuses to start on a value it can't use. A proxy in front must forward requests with the prefix kept. With `pnpm run dev:client`, set it both in the shell, for the dev server, and in `env-config.js`, for the router.

The `IDP_LINK_*` variables are full addresses of pages at the identity provider, where people edit their personal data, change their password or delete their sign-in account. With OIDC sign-in, My profile shows a link for each one that is set, and opens it in the same tab. They work with any identity provider: when the person comes back to the app, it signs them in again to show the new values, without a page unless the provider needs one (`prompt=none`, standard OIDC), or signs them out if the account is gone. For Keycloak, see [Link to Keycloak's account pages](../keycloak-setup.md#14-link-to-keycloaks-account-pages).

In production the Express server generates `env-config.js` at startup from OS environment variables, so the file in `public/` is only used during local development.

## Running the dev server

```sh
# from the repo root
pnpm run dev

# or from frontend/ directly
pnpm dev
```

This runs Rsbuild in watch mode for both the `web` (browser) and `ssr` (Node.js) environments simultaneously, then starts the Express server on **http://localhost:3000**.

The backend is expected at `http://localhost:4001` by default. See `docs/backend.md` for how to run it.

## Build for production

```sh
# full SSR + client build
pnpm build

# client-only build (static SPA, no SSR)
pnpm build:client
```

Output:

| Path | Contents |
|---|---|
| `dist/client/` | Hashed JS/CSS bundles + `index.html` |
| `dist/server/index.cjs` | Express server bundle (CommonJS) |

## Start the production server

```sh
pnpm start
```

Runs `dist/server/index.cjs` with Node.js. The server serves static assets from `dist/client/` and handles SSR for eligible routes.

Environment variables can be set as OS env vars before starting:

```sh
BACKEND_BASE_URL=https://api.example.com \
APP_BASE_URL=https://app.example.com \
MAPBOX_ACCESS_TOKEN=pk.xxx \
PORT=8080 \
node dist/server/index.cjs
```

If any of these variables are set, the server writes a fresh `env-config.js` into `dist/client/` at startup so SPA routes also pick them up.

## Available scripts

| Script | What it does |
|---|---|
| `pnpm dev` | Start Rsbuild + Express in watch mode |
| `pnpm build` | Full SSR + client production build |
| `pnpm build:client` | Client-only build |
| `pnpm start` | Run the compiled production server |
| `pnpm preview` | Build + start (useful for pre-deploy checks) |
| `pnpm test` | Run Jest once |
| `pnpm test:watch` | Run Jest in watch mode |
| `pnpm test:coverage` | Run Jest with coverage report |
| `pnpm lint` | ESLint |
| `pnpm type-check` | TypeScript compiler check (no emit) |

## Path aliases

Rsbuild is configured with these TypeScript path aliases (defined in `rsbuild.config.ts` and `tsconfig.json`):

| Alias | Maps to |
|---|---|
| `assets/` | `src/assets/` |
| `components/` | `src/components/` |
| `hooks/` | `src/hooks/` |
| `types/` | `src/types/` |
| `styles/` | `src/styles/` |
| `adapters/` | `src/adapters/` |

Use these in imports rather than long relative paths:

```ts
// Good
import { Button } from 'components/UI/Button';

// Avoid
import { Button } from '../../../components/UI/Button';
```

## Docker

A `Dockerfile` is provided for containerized deployments. It runs `pnpm build` and then `node dist/server/index.cjs`. All runtime env vars (`BACKEND_BASE_URL`, `APP_BASE_URL`, `APP_BASE_PATH`, `MAPBOX_ACCESS_TOKEN`, `GTM_CONTAINER_ID`, `COOKIE_DOMAIN`, `FEATURE_FLAGS`, `IDP_LINK_*`) can be passed with `--env` or Docker Compose's `environment:` block.

## Health checks

The Express server exposes two health endpoints, at the root whatever `APP_BASE_PATH` is. Any other path outside `APP_BASE_PATH` is a 404.

- `GET /health` — returns `{"status":"ok"}`, used by load balancers
- `GET /ready` — returns `{"status":"ok"}`, used by Docker `HEALTHCHECK`
