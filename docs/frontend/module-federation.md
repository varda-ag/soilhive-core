# Module Federation (Plugin System)

The frontend uses [Module Federation](https://module-federation.io/) to support a plugin architecture. External packages — called **remote modules** — can add pages to the SoilHive app at runtime without modifying the host application.

## Concepts

| Term | Meaning |
|---|---|
| **Host** | The SoilHive frontend (`mf_host`) — loads and renders remotes |
| **Remote** | A separately built frontend package that exposes components |
| **Manifest** | A `mf-manifest.json` file exposed by each remote that describes its exports |
| **Plugin config** | An entry in the host's theme config (`ThemeConfig.plugins`) that registers a remote's manifest URL and access rules |
| **PluginContext** | The typed contract (`frontend-plugin-types`) passed as a `context` prop to a remote's page component, giving it access to host data and hooks |
| **pluginId** | A required, plugin-authored named export (like `name`/`route`/`type`/`Page`) that uniquely identifies the plugin — used both to detect duplicate registrations and to namespace `context.usePluginConfig` |
| **Map info card** | A `RemotePlugin` capability (`type: 'map-info-card'`) that adds content to the map's Area Information card. A remote exposes it as a second module, `./mapInfoCard`, next to its routed page (see [Adding a map info card](#5-optional-add-a-map-info-card) and [ADR 0066](../adr/0066-plugin-dual-capability-via-second-mf-expose.md)) |

The host discovers remotes through its theme configuration (see [Configuring remotes](#configuring-remotes)) and loads them via `src/utilities/moduleFederation.ts` and `src/contexts/RemotesContext.tsx`.

---

## How the host loads remotes

Loading is split across two files:

1. `src/utilities/moduleFederation.ts` creates the MF runtime instance (`mf`) once, at module load, with no remotes registered yet — it's a singleton and must never be recreated. It exposes `loadRemotes(configs)`, which registers and loads a given list of remotes on demand, returning `{ loaded, failed }`: the resolved page modules and the urls that failed to load. For a page module that exports `hasMapInfoCard = true`, it also loads `${url}/mapInfoCard` as soon as that page module is in, and attaches that module's `Page` to the plugin as `MapInfoCard`; a card that fails to load, or is not a `map-info-card` module with a `Page`, leaves the plugin without a `MapInfoCard`. It also exposes `partitionDuplicatePluginIds(modules)`, a pure helper that splits resolved modules into `unique` (first plugin seen for each `pluginId`) and `duplicates` (every later plugin reusing an id already taken).
2. `src/contexts/RemotesContext.tsx` (`RemotesProvider`) calls `loadRemotes(themeConfig.plugins)` once the theme config has finished loading, guarded so it only runs once, then calls `partitionDuplicatePluginIds` on the result: it shows an error notification (via `useNotifications`) for each duplicate, and exposes only the deduplicated list through `useRemotes()` as `{ plugins, isLoadingRemotes }`. A card travels with its plugin, so the dedup and the auth filter drop it together with its page. A kept plugin that declares `hasMapInfoCard` but has no `MapInfoCard` gets a "Plugin map card unavailable" notification; a dropped one gets none, since it has no page either. `useMapInfoCardsHook` renders the `MapInfoCard` of each `single-page` plugin in `plugins`.

This used to run at module-evaluation time via top-level await against a hardcoded remote list. It now runs inside `RemotesProvider`'s effect because the remote list itself is no longer hardcoded — it comes from the theme config (see below).

`Routes.tsx` reads `useRemotes().plugins`, filters them with `isSinglePageModule` (exported from `moduleFederation.ts`), and maps the survivors to `<Route>` elements inside `MainLayout` — passing each `Page` a `context` prop (see [PluginContext](./plugin-development.md#using-host-data-and-hooks-plugincontext)).

---

## Configuring remotes

Remotes are **not** hardcoded in the frontend source. Each one is a **Plugin Connection**: an entry in the host's theme configuration — `ThemeConfig.plugins`, typed as `Plugin[]` in `src/types/plugins.ts` — fetched from the backend via `GET /configs/theme`.

Admins edit the list on the Admin console's **Plugins** page (`/admin/plugins`):

- A URL is turned on, whether added enabled or switched on later, only if `checkRemote` loads it in the admin's browser at that moment, with every required field and a `pluginId` no other enabled Plugin has. Enabled Plugins not yet loaded in the tab are loaded for the check, and ones that fail are skipped.
- A URL added disabled is saved without loading it, so none of its code runs.
- Changes take effect on the next page load: remotes load once, and a loaded remote can't be unloaded.
- Removing an entry leaves the Plugin's config items in place.

`PUT /configs/theme` still sets the list directly, and checks none of this. The fields:

| Field | Meaning |
|---|---|
| `url` | The remote's manifest URL (`mf-manifest.json`) — also used as the remote's registration name, and its folder is where the plugin's `usePluginApi` calls go unless the plugin passes a `baseUrl` |
| `enabled` | Whether the host should load this remote at all |
| `mustBeLoggedIn` | Restricts the plugin to signed-in users, on top of the plugin's own `requiresAuth`. Forced on while the plugin is Restricted |

The Plugins page saves only these fields, so older entries lose the unused `enableACL` and `acl`. A plugin's access list is stored as Entitlements on its `pluginId` instead (see [Restricted plugins](#restricted-plugins)).

The default theme config ships with `plugins: []` — no remotes registered — so a fresh environment shows no plugin pages until one is added. Nothing seeds a plugin entry automatically: running `frontend-plugin-example` locally (`module_example`, served at `http://localhost:3333/mf-manifest.json`) only makes the remote reachable — to actually see it in the host, a dev still has to add it on the Plugins page.

---

## Building a remote module

Running `pnpm soilhive-plugin <path>` scaffolds a plugin repo already wired up for steps 1–2 below (see `frontend-plugin-example/` for a working reference, and `docs/frontend/plugin-development.md` for the full authoring guide). This section documents what that scaffold produces and expects.

### 1. Configure Module Federation in the remote

Using `@module-federation/enhanced`:

```ts
// rsbuild.config.ts of the remote
import { pluginModuleFederation } from '@module-federation/rsbuild-plugin';

export default defineConfig({
  plugins: [
    pluginReact(),
    pluginModuleFederation({
      name: 'my_plugin',
      filename: 'mf-manifest.json',
      exposes: {
        '.': './src/MyPage.tsx',
      },
      shared: {
        react: { singleton: true },
        'react-dom': { singleton: true },
      },
    }),
  ],
});
```

Expose the page component at `'.'` (the remote's root) — the host loads it by remote name alone (`mf.loadRemote(remote.url)`, no exposed-module suffix), so there's nothing to resolve against without a root export.

### 2. Export plugin metadata from the exposed module

The host treats the loaded remote module as a `RemotePlugin` (see `src/types/plugins.ts`). For a routable page, export `type`, `pluginId`, `name`, `route`, and a `Page` component as **named exports** — not a default export:

```ts
// src/MyPage.tsx in the remote — exposed at '.' in module-federation.config.ts
import type { PluginContext } from 'frontend-plugin-types';

const Page: React.FC<{ context: PluginContext }> = ({ context }) => {
  return <div>Hello from my plugin</div>;
};

const pluginId = 'my-plugin'; // must be unique across every plugin registered with the host
const name = 'My Plugin';
const type = 'single-page';
const route = 'my-plugin-page'; // becomes the URL path /my-plugin-page in the host app

export { pluginId, name, route, type, Page };
```

Export `requiresAuth = true` if the plugin only works for a signed-in user. It defaults to `false`. Its menu entry stays visible to anonymous visitors, but opening it asks them to log in: the host shows a login prompt at its route instead of `Page`. On a deployment with no identity system the plugin is not loaded at all. The operator's `mustBeLoggedIn` has the same effect, and either one is enough. Neither applies to a `new-tab` plugin, whose page is outside the host: it is always listed and opens for everyone.

A `requiresAuth` plugin can also export `LoginPage`, a component the host shows at its route in place of its own login prompt. It gets `login` and `signup` props (`PluginLoginPageProps` in `frontend-plugin-types`) that start the host's sign-in and sign-up, and nothing else: no `context`, since the visitor is anonymous. It is rendered outside `Page`, so it must register any translations it uses itself. Without it, the host shows its own prompt.

`pluginId` is authored by the plugin, not derived from its config `url`, so it stays stable if the plugin is re-hosted at a different URL. It's also the id you pass to `context.usePluginConfig` (see [PluginContext](./plugin-development.md#using-host-data-and-hooks-plugincontext)) to namespace your plugin's own persisted settings. If two enabled plugins resolve to the same `pluginId`, the host keeps whichever loaded first, drops the rest, and shows an error notification — it does not crash the app.

`Page` receives a `context: PluginContext` prop (from `frontend-plugin-types`) giving access to host data and hooks — theme, soil data queries, map selection, the logged-in user, and its own persisted config. See `frontend-plugin-example/src/components/ProviderComponent.tsx` for a full example, and `docs/frontend/plugin-development.md` for the complete contract.

#### Restricted plugins

Export `checksAccess = true` once the plugin checks `context.usePluginAccess(pluginId)` before showing anything. Only then can an admin restrict it to a list of emails, on the plugin's access page under **Plugins**. The host still lists the plugin and shows its `Page` to everyone, and the plugin decides what to show. The core also refuses a Plugin token to a user the plugin doesn't admit. A `new-tab` plugin can't be restricted. See [ADR 0092](../adr/0092-a-restricted-plugin-is-enforced-by-the-plugin-from-entitlements-on-its-plugin-id.md) and [Plugin development](./plugin-development.md#checking-who-may-use-your-plugin).

### 3. Register the remote with the host

There's no file in this repo to edit. Serve the remote, then add its `mf-manifest.json` URL on the Admin console's **Plugins** page (see [Configuring remotes](#configuring-remotes)). The host picks it up on the next page load, with no rebuild or redeploy.

### 4. Start the remote dev server

The remote must be served before the host loads it. Run the remote's dev server on its configured port (e.g. `localhost:3333`) before or alongside `pnpm dev` in the host.

### 5. (Optional) Add a map info card

A `single-page` plugin can also add content to the map's Area Information card, between the area values and the "Download GeoJSON" link. Export `hasMapInfoCard = true` from the page module, and expose a second module from the same build:

```ts
exposes: {
  '.': './src/MyPage.tsx',
  './mapInfoCard': './src/MyCard.tsx',
},
```

`./src/MyCard.tsx` exports `pluginId` (the **same** id as the page module), `name`, `type = 'map-info-card'` and `Page: React.FC<{ context: PluginContext }>`. The host loads the card only because the page module declares it; the config row needs no extra field. The card's `context` adds these fields to the page context:

- `mapSelectionFilterId`: the id of a stored, geometry-only Filter of the selected area. Read it with `context.useFilter`.
- `mapCoverageFilterId`, `mapAreaName`, `mapFilterDescription`: the map's coverage Filter, the area's name and what that Filter picks, e.g. `'pH, Trees'`. `undefined` until the host has saved the Filter.
- `navigateToOwnPage(subPath?)`: opens a path relative to the plugin's route, e.g. `navigateToOwnPage('new?filterId=abc')` opens `/my-plugin-page/new?filterId=abc`. The host refuses a path outside the route, such as `'../admin'`.

The host shows a card only while its page plugin is available. A card that throws renders nothing; a declared card that fails to load shows a "Plugin map card unavailable" notification, and the page stays available. See [ADR 0066](../adr/0066-plugin-dual-capability-via-second-mf-expose.md).

---

## Shared dependencies

`react` and `react-dom` are declared as singletons in both host and remote. This means the host's copy is always used — the remote does not bundle its own React. This prevents the "two copies of React" error that causes context and hooks to break.

The host pins an explicit `requiredVersion` (currently `19.2.0`) when registering its shared singletons. A remote isn't required to pin the same version explicitly (`frontend-plugin-example` just sets `singleton: true`), but a real version mismatch will cause Module Federation to log a warning and may result in unexpected behaviour — keep the remote's `react`/`react-dom` version aligned with the host's.

---

## Silent failure in development

If a remote is registered but not running, the host continues to boot without it. The `fallbackPlugin` intercepts the load error and returns `<div />` instead of the remote component. No console errors are emitted. This makes it safe to develop the host without all remotes running locally.

To verify a remote loaded successfully, check `useRemotes().plugins` (via React DevTools, or by logging inside `RemotesProvider`), or inspect the MF runtime internals directly in the browser console:

```js
// In browser dev tools
window.__FEDERATION__  // MF runtime internals
```
