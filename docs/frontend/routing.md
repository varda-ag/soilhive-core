# Routing

The application uses **React Router 7** with `BrowserRouter`. Route definitions live in `src/Routes.tsx`.

## Route tree

```
BrowserRouter
└── MainLayout (header, sidebar shell)
    │
    ├── /datasets/:id              → Metadata page (SSR-enabled, see ssr.md)
    ├── /datasets                  → Data catalogue, no header (SSR-enabled, see data-catalogue.md)
    ├── /data-catalogue            → Data catalogue under the header
    │
    ├── /terms-of-use              → TermsOfUse page (conditional on theme config)
    ├── /privacy-policy            → PrivacyPolicy page (conditional on theme config)
    │
    ├── Module Federation pages    → Injected at runtime from remote modules
    │
    └── /* (catch-all)             → AvailabilityModule
        ├── /                      → Home / availability explorer
        ├── /explore               → Data explorer with filters + map
        └── /download              → Download summary

ADMIN_ROOT/* (default: /admin)     → AdminPortalGuard (requires auth + admin entitlement)
    ├── /datasets                  → Dataset list
    ├── /datasets/new              → New dataset wizard
    ├── /datasets/edit/:id
    │   ├── /general-info          → Step 1: general information
    │   ├── /soil-data             → Step 2: soil data configuration
    │   ├── /mappings              → Step 3: column mappings
    │   ├── /preview               → Step 4: data preview
    │   └── /settings              → Dataset settings
    ├── /look-and-feel             → Branding and color customization
    ├── /map-based-filters         → Map filter configuration
    ├── /map-settings              → Map display settings
    ├── /notification-banner       → Notification banner editor
    ├── /terms-and-conditions      → Terms editor
    └── /privacy-policy            → Privacy policy editor
```

## Modules

Large feature areas are split into **module files** that own their sub-route definitions:

- `src/modules/AvailabilityModule.tsx` — the main data explorer flow
- `src/modules/AdminPortalModule.tsx` — the Admin console

This keeps `Routes.tsx` short and lets each feature area manage its own sub-routes independently.

## Map link

Home's URL is a **Map link** of what the map shows, so a copied URL opens the same map for anyone, signed in or not (ADR 0089).

- `filterId` and `coverageFilterId` name the page's two Filters; the other params are `bbox` (the camera), `selectionType` (only with a selection), `locationName`, `datasets` or `allDatasets=true`, `search` and `coverageMap`.
- `MapLinkGate` (around `AvailabilityMapProvider` in `App.tsx`) reads it once per page load and loads both Filters before the providers mount. They are used as they are: `useDataFilterQuery` POSTs nothing while the payload is a linked Filter's content.
- If either Filter can't be used, the page opens plain with a warning and creates no Filter.
- `useMapLinkWriter` (on Home) replaces the URL after each change. A plain `/` stays plain until the visitor changes something.
- A sign-in started on `/explore` or `/download` carries the Map link in its page state, for Home's state and Back.

## Admin root path

The admin section root is configurable via `src/configuration/admin.ts`:

```ts
export const ADMIN_ROOT = '/admin';
```

All admin routes are relative to this constant so the prefix can be changed in one place.

## Route guards

`src/guards/AdminPortalGuard.tsx` wraps all admin routes. It checks:

1. The user is authenticated.
2. The user has the `admin` entitlement.

If either check fails, the user is redirected to the home page (`/`). Unauthenticated users are additionally shown the login modal.

## Module Federation pages

Remote modules can expose `type: 'single-page'` entries. These are loaded at startup in `src/utilities/moduleFederation.ts` and injected as additional `<Route>` elements inside `MainLayout`. See [module-federation.md](module-federation.md) for how to build a remote page.

## SSR-eligible routes

Only routes listed in `SSR_ROUTES` inside `src/entry-server.tsx` are server-rendered. All other routes are handled by the SPA client. See [ssr.md](ssr.md) for details.

## Adding a new page

1. Create a component in `src/pages/MyPage.tsx`.
2. Add a `<Route path="/my-path" element={<MyPage />} />` inside the appropriate section of `Routes.tsx`.
3. If the page needs to be inside `MainLayout`, place the route inside that layout's `<Route>` wrapper.
4. If the page requires admin access, place it inside `AdminPortalModule.tsx` and protect it with `AdminPortalGuard`.

## Page titles

Page titles are set declaratively with the `<PageTitle>` component, which updates `document.title`. For SSR pages, the title is injected as a `<title>` tag by the server; see [ssr.md](ssr.md).
