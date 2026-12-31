# Plugin Development

This document explains how to build a module-federation plugin for this host. It covers the CLI that scaffolds and syncs a plugin, and how to use the host's UI components, map, and data inside a plugin.

For how the host loads and routes plugins, see [Module Federation (Plugin System)](./module-federation.md).

## Prerequisites

- You need a `soilhive-core` checkout. The CLI is a repo-internal script. It is not a published package. Run it from inside the checkout, with `pnpm soilhive-plugin`.
- You need `pnpm`. A plugin depends on `frontend-plugin-types` through a `link:../frontend-plugin-types` dependency. This uses the pnpm-only `link:` protocol. `npm install` fails with `Unsupported URL Type "link:"`. Always use `pnpm install` inside a plugin folder.

## Creating a plugin

Run this command from the `soilhive-core` checkout:

```
pnpm soilhive-plugin <full-path-to-new-plugin> [--with-map]
```

`<full-path-to-new-plugin>` can point anywhere on disk. It can be inside or outside this repo, for example `~/Documents/repo/plugins/my-plugin`.

The command does five things:

1. It scaffolds a working plugin project at that path: rsbuild and module-federation config, a placeholder `App`/`bootstrap`/`ProviderComponent`, and a mock context for local preview.
2. It syncs the host's `UI/` component library and design tokens into the plugin folder.
3. It syncs `frontend-plugin-types` into `<parent-of-plugin>/frontend-plugin-types`. This is a sibling folder. Every plugin under the same parent folder shares it. The CLI does not copy it per plugin.
4. If you pass `--with-map` (or the plugin already opted in on an earlier run — see [Using the map](#using-the-map---with-map)), it also syncs the host's interactive map component and its dependencies.
5. It merges the dependencies the CLI manages into `package.json`. It does not touch any dependency you added yourself.

When the command finishes, it prints the next steps:

```
cd <full-path-to-new-plugin>
pnpm install
pnpm dev
```

## Syncing an existing plugin

There is no separate sync command. To sync a plugin, run the same `pnpm soilhive-plugin <full-path>` command again against its folder.

The CLI detects an existing plugin by checking its `package.json` for `react`, `react-dom`, and `frontend-plugin-types` dependencies ([`resolveMode`](../../frontend-scripts/soilhive-plugin/paths.ts)). If a folder exists at that path but does not look like a plugin, the CLI stops and reports an error. It never overwrites an unrelated folder.

Run the sync command any time you want to pick up host changes: new `UI/` components, updated design tokens, or a new `UI/` dependency.

## What gets synced, and what happens to it on re-sync

The CLI does not treat every file the same way. Each file falls into one of five categories.

| Category | Rule on each run | What is in it |
|---|---|---|
| **Always overwritten** — host is authoritative | The CLI replaces the destination file completely on every run. Any hand-edit is lost on the next run. | The whole `UI/` folder ([`syncUi.ts`](../../frontend-scripts/soilhive-plugin/syncUi.ts)); `frontend-plugin-types` ([`syncPluginTypes.ts`](../../frontend-scripts/soilhive-plugin/syncPluginTypes.ts)); the design-token files `styles/variables/_colors.scss` and `_typography.scss`; and, with `--with-map`, the whole `Map/` folder plus its supporting files under `Map/_shared/` (see [Using the map](#using-the-map---with-map)) |
| **Copied once, then yours** | The CLI writes the file only if it is missing. After that, it is yours to edit. The CLI never writes to it again. | Every scaffold file: `rsbuild.config.ts`, `module-federation.config.ts`, `tsconfig.json`, `pnpm-workspace.yaml`, `src/App.tsx`, `src/App.css`, `src/bootstrap.tsx`, `src/index.tsx`, `src/env.d.ts`, `src/components/ProviderComponent.tsx`, `src/components/ProviderComponent.css`, `src/mockContext.ts`, `src/i18n.dev.ts`, `src/utilities/registerResourceBundle.ts` ([`scaffold.ts`](../../frontend-scripts/soilhive-plugin/scaffold.ts)); also `styles/base.scss`, `styles/fonts.scss`, `styles/variables/_breakpoints.scss`, and the plugin's own `styles/index.scss` |
| **Generated once, then yours** | The CLI writes this file once, from a filtered copy of the host's file. It is not a byte-for-byte copy. | `styles/index.scss`. It mirrors the host's `frontend/src/styles/index.scss`, but drops the `prime.react.override` import and the `primereact`/`react-loading-skeleton` package CSS. `UI/` does not depend on either package ([`syncUi.ts`](../../frontend-scripts/soilhive-plugin/syncUi.ts)) |
| **Merged, never overwritten wholesale** | The CLI updates only the keys it manages in `package.json`. Every key you added yourself stays untouched. | See [Managed `package.json` dependencies](#managed-packagejson-dependencies) below ([`packageJson.ts`](../../frontend-scripts/soilhive-plugin/packageJson.ts)) |
| **Never copied** | The copy engine refuses to write this file, even if a caller passes its path by mistake. | `prime.react.override.scss`, always. `SoilhiveMap.scss` is blocked unless `--with-map` is active; see [Using the map](#using-the-map---with-map) |

This has one practical consequence: **do not hand-edit anything inside `UI/`, or, with `--with-map`, inside `Map/`.** Both folders are host-authoritative. The next sync discards any change you make there.

Every other file the CLI writes is yours from the moment it is created. The CLI never touches it again after the first write.

### Managed `package.json` dependencies

Every sync updates these keys in `dependencies` and `devDependencies`. It does not touch any other key.

| Key | Value |
|---|---|
| `dependencies.react`, `dependencies['react-dom']` | Pinned to the exact version in the host's `frontend/package.json` |
| `dependencies['frontend-plugin-types']` | `link:../frontend-plugin-types` |
| `devDependencies.typescript` | Pinned to the host's exact TypeScript version, for every plugin, even one without `--with-map`. Vendored host code is only ever type-checked against the host's own compiler version. Without this pin, the scaffold's own `typescript` version — copied once, then yours — can drift behind the host's and reject valid vendored code |
| `devDependencies['@types/react']`, `devDependencies['@types/react-dom']` | Pinned alongside `react`/`react-dom`, when the host declares them |
| One `dependencies` entry per external package that `UI/` imports, that the scaffolded `src/i18n.dev.ts`/`src/utilities/registerResourceBundle.ts` import (unconditionally, not just with `--with-map`), and, with `--with-map`, that the vendored `Map/` folder imports too | Each pinned to the exact version in the host's `frontend/package.json`. The CLI finds these packages by scanning the actual import statements in the vendored/scaffolded files, not from a fixed list, so this list grows as `UI/` or `Map/` grows. The rest of the plugin's own `src/` is never scanned — only these two specific scaffolded files, so a plugin author's own hand-added dependencies elsewhere are never silently repinned on sync |
| A matching `devDependencies['@types/<package>']` for each scanned package above | Added automatically whenever the host declares a matching `@types/<package>` version |
| `dependencies.i18next`, whenever `dependencies['react-i18next']` is pinned | `react-i18next` needs a matching `i18next` version to work. `src/i18n.dev.ts` and `src/utilities/registerResourceBundle.ts` both import `i18next` directly, so this normally pins it through the scan above; the companion mapping is a fallback for a vendored file (`UI/` or `Map/`) that reaches `i18next` only indirectly, through `useTranslation`. Module federation must resolve both packages to the exact same version, or it cannot share `i18next` as a singleton between the host and the plugin |

The CLI looks up each version in the host's `frontend/package.json` first. If a package is not declared there, it falls back to the monorepo root `package.json`. This fallback exists because some packages — for example `@types/geojson` — are declared only at the workspace root and reach `frontend/` through pnpm's workspace resolution. A standalone plugin folder is not part of that workspace, so it needs the version spelled out explicitly.

## Using a host UI component

Import a component directly from its own file. Do not import it from the `UI/` barrel file (`UI/index.ts`).

Do this:

```tsx
import { Button } from '../../UI/Button/Button';
```

Do not do this:

```tsx
// Don't do this
import { Button } from '../../UI';
```

The barrel file re-exports every component in `UI/`. Importing through it pulls in the whole re-exported module graph, including dependencies you do not need — for example, another component's `react-tooltip` import, or an unrelated `.svg?react` icon import. A direct import pulls in only what that one component needs.

`frontend-plugin-example/src/components/ProviderComponent.tsx` has a commented-out example of both the import and its usage. Uncomment it once `UI/` is synced into your plugin.

## Your plugin's own translations

Every plugin gets scaffolded support for its own `i18next` namespace, unconditionally — not just `--with-map` plugins. This is a separate concern from `Map/`'s translations above: it is for text your own plugin code renders, under a namespace you choose.

The pattern has two parts, both copy-once-then-yours ([`registerResourceBundle.ts`](../../frontend-plugin-example/src/utilities/registerResourceBundle.ts), [`i18n.dev.ts`](../../frontend-plugin-example/src/i18n.dev.ts)):

- **`src/utilities/registerResourceBundle.ts`** — a `registerResourceBundle(namespace, resources)` helper. It adds your resources to the shared `i18next` instance with `addResourceBundle()`, guarded so it never registers the same namespace twice and never throws if `i18next.init()` has not run yet (the host has not finished starting, or, in standalone preview, `i18n.dev.ts` has not run yet). Call it once, from your plugin's exposed entry point (`src/components/ProviderComponent.tsx`), before rendering anything that calls `t()`. A commented example call is already there.
- **`src/i18n.dev.ts`** — a dev-only `i18next.init()` call, for standalone preview only. `App.tsx` imports it, one level above the exposed entry point, so it never reaches the federated entry point's import graph.

Your plugin must never call `i18next.init()` itself inside its exposed entry point. `i18next` is a module-federation singleton — only the host may call `init()` there. In production, the host owns `init()`; your plugin only adds its own namespace to the already-initialized shared instance. See [ADR 0031](../adr/0031-plugin-i18n-resource-registration-is-a-reusable-helper-not-a-fixed-file.md) for why this is a reusable helper rather than logic inlined into a fixed-name file, and why the helper itself has no assumption about which file calls it — if you rename or move your exposed entry point, only the relative import to `registerResourceBundle` needs to keep working.

## Using the map (`--with-map`)

Pass `--with-map` (see [Creating a plugin](#creating-a-plugin)) to sync in `SoilhiveMap`. This is the same interactive map the host uses on its Availability page.

Syncing `--with-map` vendors:

- The `Map/` folder itself.
- Its supporting files, nested under `Map/_shared/`: `DrawControl.tsx`, `hooks/useDevice.ts`, `hooks/useDragAndDropUpload.ts`, `configuration/layout.ts`, five `utilities/` files (`geo.ts`, `geometry.ts`, `map.ts`, `simplifyGeometry.ts`, `environmentVariables.ts`, `parseGeoJSONFile.ts`), `types/backend.ts`, the icons `Map/` uses, and `assets/data/continents.json`, the continent boundaries the location search finds.
- `styles/SoilhiveMap.scss`. Unlike the files above, this file stays flat under the plugin's own `styles/` folder, next to the rest of `styles/`.
- The `maplibre-gl`, `react-map-gl`, `@turf/turf`, `h3-js`, and related npm packages, merged into your `package.json` the same way `UI/`'s dependencies are (see [Managed `package.json` dependencies](#managed-packagejson-dependencies)).

`--with-map` is opt-in, not always-on, because this dependency tree is much heavier than anything else vendored so far. Not every plugin needs a map.

```tsx
import SoilhiveMap from '../Map/SoilhiveMap';

function MyMapPage() {
  const [selectionState, setSelectionState] = useState(/* selectedPoint, selectedH3Cell, h3Cells, selection, showDrawControl, showSelectionToolbar — see SoilhiveMapSelectionState */);

  return (
    <SoilhiveMap
      showGeocoder
      showH3Cells
      selectionState={selectionState}
      onSelectionChange={event => {
        /* update your own state from event.geometries/bounds/selectionType/locationName */
      }}
    />
  );
}
```

`SoilhiveMap` is a fully controlled component. It owns no state of its own. It only uses the props you pass it. `selectionState` is required. Every other prop, including the `dai` prop group, is optional. See `frontend/src/components/Map/SoilhiveMap.tsx` for the full prop reference once it is synced.

### Showing the map's messages

The draw tool refuses a polygon whose outline crosses itself, and tells the visitor why with a toast. `Map/` can't reach the host's notifications by itself, so pass it yours through the `showNotification` prop:

```tsx
const { showNotification } = context.useNotifications('my-plugin');

<SoilhiveMap showNotification={showNotification} /* ...selectionState, onSelectionChange, etc. */ />;
```

The toast's text comes from the host's `common` namespace, the same way the rest of `Map/`'s text does (see [`Map/`'s translations](#maps-translations)). Without this prop, the polygon is still refused, but the visitor sees no message and drawing just goes on.

### Where `Map/`'s supporting files live

Every file `Map/` needs from outside its own folder — `DrawControl`, `useDevice`, the map utilities, `types/backend`, `configuration/layout`, its icons and the continent boundaries — lands nested under `Map/_shared/`. It does not sit flat at the plugin root.

This keeps every map-related file in one place, separate from your own code. The sync step rewrites `Map/`'s own import paths to point at `Map/_shared/` automatically. You never need to add an import alias for this yourself.

The plugin scaffold does not define `hooks`, `types`, `utilities`, `assets`, or `configuration` import aliases for your own code. `rsbuild.config.ts` defines only one alias, `styles`, used by both `UI/` and `Map/`'s SCSS files. If you want your own aliases, add them yourself to your own `rsbuild.config.ts` and `tsconfig.json` — both files are yours to edit after the first scaffold.

Treat `Map/_shared/` the same way you treat `Map/` itself: host-authoritative, never hand-edited.

### `Map/`'s translations

`Map/`'s own text — the toolbar, the selection bar, the DAI widget — is translated with `useTranslation('availability')`, the same way the host translates it. The draw tool's error toast uses `useTranslation('common')`. The CLI does not vendor a copy of the translation data.

Instead, `i18next` and `react-i18next` are shared as module-federation singletons. The plugin scaffold declares this sharing unconditionally, in every plugin's `module-federation.config.ts`, whether or not the plugin uses `--with-map` (see [`frontend/src/utilities/moduleFederation.ts`](../../frontend/src/utilities/moduleFederation.ts) for the host side). `module-federation.config.ts` is copied once, then yours to edit, so declaring the sharing upfront means adding `--with-map` later never requires you to edit this file.

Once the host loads your plugin, `Map/`'s translations resolve against the host's own, already-initialized `i18next` instance. You get the full translation namespace and live language switching, with nothing to maintain on your side. This is fully automatic — there is nothing to set up on your side, in production.

Running your plugin standalone with `pnpm dev` has no host to share with, so nothing initializes `react-i18next`'s default instance for the `availability` namespace. In that case, `Map/`'s text renders as raw keys, for example `dai_widget.title`. This is expected and cosmetic, not a bug — it only affects standalone preview with `--with-map`, never the plugin embedded in the host. The scaffold does not seed the `availability` namespace for standalone preview; see [Your plugin's own translations](#your-plugins-own-translations) if you want your own namespace to render real text in that same preview.

### Three host features you do not get

The host's map has three features that `--with-map` does not vendor. Each one needs `primereact`, which plugins deliberately do not depend on, or, for the DAI overlay, a host-only network hook. See [ADR 0027](../adr/0027-map-is-vendored-behind-an-opt-in-flag.md) for the full reasoning.

| Host feature | Why it is not vendored | What you get instead |
|---|---|---|
| DAI overlay | It needs a host-only network hook, tied to a live backend filter session | Nothing equivalent. Omit the `dai` prop |
| Selection info card (`AreaInfo`) | It must stay host-only: plugins add content to the host's card through a `map-info-card` module instead (see [Adding content to the map's Area Information card](#adding-content-to-the-maps-area-information-card) and [ADR 0027](../adr/0027-map-is-vendored-behind-an-opt-in-flag.md)) | Your own `selectionState` (see above), or `context.useFilter(filterId)` for a selection passed in as a `filterId`. Build your own card and render it through `SoilhiveMap`'s `children` slot (needs `react-map-gl` context, for example a `Popup`) or `footer` slot (a plain sibling element, for example a bottom bar) |
| Style switcher UI | It needs `primereact`'s `Dialog` | The `currentMapStyleIndex` prop. Build your own switcher and pass the index back in |
| "Upload a polygon" toolbar modal | It needs `primereact`'s `Dialog` | `SoilhiveMapRef.onUpload`. It only accepts an already-parsed geometry; it does not read files or provide a drop zone. Pass your own `onUploadClick` to show your own upload UI, or wire up drag-and-drop yourself — see the next section |

### Uploading a polygon

`SoilhiveMapRef.onUpload(geometry: Polygon | MultiPolygon)` only accepts an already-parsed geometry. Reading the dropped file, and parsing it into GeoJSON, is your own page's job — the same way it is `Availability.tsx`'s job in the host.

`Map/_shared/hooks/useDragAndDropUpload` is vendored for exactly this. It is the same hook the host itself uses, not a separate copy. It handles the drag-enter and drag-leave counting for nested elements, and it calls `parseGeoJSONFile` then `onUpload` for you.

Spread its returned handlers onto whichever element should act as the drop zone. This can be your whole page, like the host, or just the map container. Use `isDragOver` to show your own drop overlay:

```tsx
import { useRef } from 'react';
import SoilhiveMap, { type SoilhiveMapRef } from '../Map/SoilhiveMap';
import { useDragAndDropUpload } from '../Map/_shared/hooks/useDragAndDropUpload';

function MyMapPage() {
  const mapRef = useRef<SoilhiveMapRef>(null);
  const { isDragOver, onDragEnter, onDragOver, onDragLeave, onDrop } = useDragAndDropUpload({
    onUpload: geometry => mapRef.current?.onUpload(geometry),
    onError: error => console.error(error.message), // surface however you like
  });

  return (
    <div onDragEnter={onDragEnter} onDragOver={onDragOver} onDragLeave={onDragLeave} onDrop={onDrop}>
      {isDragOver && <div className="my-drop-overlay">Drop a GeoJSON polygon to upload</div>}
      <SoilhiveMap ref={mapRef} /* ...selectionState, onSelectionChange, etc. */ />
    </div>
  );
}
```

Pass `isDisabled: true` while a dialog covers the drop zone, like the host does while its "Request soil data" form is open: a file dragged in then shows no overlay and changes nothing, and the browser does not open it in place of the page either.

For an "upload via a button" flow instead of drag-and-drop, use the `onUploadClick` prop on `SoilhiveMap`. It shows an "Upload a polygon" toolbar item. Call `Map/_shared/utilities/parseGeoJSONFile` directly on the file your own upload UI collects, then call `mapRef.current?.onUpload(result.polygon)`.

## Using host data and hooks (`PluginContext`)

Your exposed page component receives a `context: PluginContext` prop, typed through `frontend-plugin-types` (synced in as described above). It gives you access to host data and hooks: theme colors, soil data queries, coverage and filter queries, stored filters by id, a filter's Filter Layers and their map tiles, the logged-in user, your plugin's own persisted config, dataset metadata URLs, and a client for your plugin's own backend.

See `frontend-plugin-example/src/components/ProviderComponent.tsx` for a full example that uses every field. See [Module Federation § Building a remote module](./module-federation.md#building-a-remote-module) for the exact export shape the host expects: named exports `pluginId`, `name`, `route`, `type`, and `Page`, plus an optional `requiresAuth`, `LoginPage` and `checksAccess`.

### Persisting your plugin's own config

Call `context.usePluginConfig(pluginId, id, defaultConfig)` with the same `pluginId` you export from your page module. It reads and writes a config object scoped to `plugin:pluginId:id`, so it can never collide with another plugin's or the host's own config:

```tsx
import type { PluginContext } from 'frontend-plugin-types';

const pluginId = 'my-plugin';

type MySettings = { showAdvancedOptions: boolean };
const defaultSettings: MySettings = { showAdvancedOptions: false };

const Page: React.FC<{ context: PluginContext }> = ({ context }) => {
  const { config, isLoading, saveConfig } = context.usePluginConfig<MySettings>(pluginId, 'settings', defaultSettings);

  if (isLoading || !config) return null;

  return (
    <button onClick={() => saveConfig({ ...config, showAdvancedOptions: !config.showAdvancedOptions })}>
      Advanced options: {config.showAdvancedOptions ? 'on' : 'off'}
    </button>
  );
};

export { pluginId, name, route, type, Page };
```

`saveConfig` rejects, without a request, until the config's `GET` has answered (a `404` counts): saving a config you never read would overwrite it.

#### Config ownership and sharing

A `plugin:{pluginId}:{id}` config isn't shared by every user of your plugin by default: only the first `saveConfig` call to a fresh id claims it, granting `write` (which implies `read`) to that one caller only. Every other user gets `403` on both `saveConfig` and the config's `GET`, until someone with access grants them capabilities explicitly.

To share a config — e.g. one set of team-wide settings for every user of your plugin — the owner grants access via `context.usePluginConfigEntitlementsMutation`. This call **replaces** the whole grant list for that id, so always include the owner's own subject or the call revokes their own `write`:

```tsx
const { data: entitlements } = context.usePluginConfigEntitlements(pluginId, 'settings');
const { mutateAsync: setEntitlements } = context.usePluginConfigEntitlementsMutation(pluginId, 'settings');

// Keep every existing grant, add read for everyone
await setEntitlements({ ...entitlements, everyone: ['read'] });
```

Use `['read', 'write']` instead of `['read']` if every user should be able to edit the config, not just view it.

#### Sharing a config through a link

To share a config with someone whose email you don't know, create an **Invite** with `context.usePluginConfigInviteCreate`. It holds the grants back until someone opens the link and redeems it (see ADR 0082). Only a caller with `write` on the config can create one, so show the share action only to them.

```tsx
const { mutateAsync: createInvite } = context.usePluginConfigInviteCreate(pluginId, 'dashboards:abc');

const { token } = await createInvite({ capabilities: ['read'], reusable: false, expiresInDays: 7 });
const link = `${window.location.origin}${window.location.pathname}#invite=${token}`;
```

- `reusable` left out means single use: the first person who redeems it uses it up.
- `expiresInDays` is 1 to 30, 7 when left out.
- `recipient` limits it to the person signed in with that email, and can't go with `reusable`.
- The token comes back only here: the backend keeps only its hash, so the same link can't be read again. Put it in the fragment (`#...`), so servers never log it.

When the link is opened, redeem the token with `context.useInviteRedeem()` before you read the config. `mutateAsync` resolves once the user's grants and config reads are refetched, so the read that follows sees the new access:

```tsx
const { mutateAsync: redeem } = context.useInviteRedeem();

try {
  await redeem({ token });
} catch (error) {
  // { status, body }: 404 unknown or withdrawn, 410 used up or expired, 403 for another account
  // (`recipient_hint`), a sign-in with no email (`email_required`) or a creator who can no longer share it.
}
```

The host shows no toast for a refused redemption: say what went wrong yourself. Redeeming needs a signed-in user whose sign-in carries an email (ADR 0081), so put the link on a page that requires auth: the token in the fragment stays in the address through the sign-in.

#### Asking for access to private Datasets

A user who can't read a dashboard because of its private Datasets (a 403 with `datasets`, ADR 0079) can ask admins for access with `context.useAccessRequestCreate()`. It names the Datasets by the slugs from that 403:

```tsx
const { mutateAsync: requestAccess, isPending } = context.useAccessRequestCreate();

await requestAccess({
  datasets: ['ds-x'],
  capabilities: ['preview'],
  message: 'Why I need it',
  requesterName: 'Jane Doe',
  country: 'NL',
  organisation: 'WUR',
  organisationWebsite: 'wur.nl', // optional
});
```

- `capabilities` is `preview`, `download` or both. Opening a dashboard needs `preview`.
- `message`, `requesterName`, `country`, `organisation` and `organisationWebsite` are what the user says about themselves, shown to admins as they are: nothing checks them against the sign-in. Text is trimmed, and a required field that is blank is a 400.
- `message` is up to 1000 characters, `requesterName` and `organisation` up to 200.
- `country` is a `PluginCountryCode`, an ISO 3166-1 alpha-2 code: the country the user lives or works in. Show the codes by name with `Intl.DisplayNames`.
- `organisationWebsite` is an http(s) address, and a bare domain gets `https://`. Leave it out, or blank, when the user gives none.
- The request is keyed by the email of the user's sign-in (ADR 0081): one whose sign-in carries no email gets a 403 with `email_required`.
- The host shows no toast for a refusal: say what went wrong yourself. `mutateAsync` rejects with a `PluginAccessRequestError`: the response's `status` (`0` when there was no response) and its JSON `body`. For example, a Dataset already in one of the user's pending requests is a 409 with `pending_request_id`, one that is public or already readable is a 400, one that doesn't take access requests (an admin turns that on per Dataset with `allow_access_requests`) is a 400 too, and one that is unknown or unpublished is a 404. One such Dataset fails the whole request.
- A Dataset can stop taking access requests between the 403 and the request, so be ready for that 400 even when the 403 lists only Datasets that take them. Once it does, an empty `datasets` in the 403 means there is nothing to ask for: don't offer the form then.

`context.useMyAccessRequests()` lists the user's own Access Requests, newest first, each with the `slug`, `name` and `status` of its Datasets. A Dataset in an item that is still `pending` can't be asked for again: a request that names one gets the 409. Leave those out of the request, or say the access is already asked for. It is read again each time a component starts using it, since an admin may have decided meanwhile, and until then `isLoading` stays `true` and `data` is `undefined`, so a list read earlier never shows, nor after a failed read (`isError`). It is also refetched after each request the user sends.

```tsx
const { data: myRequests } = context.useMyAccessRequests();
const pending = new Set(myRequests?.flatMap(({ items }) => items.filter(({ status }) => status === 'pending').map(({ dataset }) => dataset.slug)));
const toAskFor = deniedSlugs.filter(slug => !pending.has(slug));
```

#### Config Kinds

Give an id a `{kind}:` prefix to mark what it represents, e.g. `dashboards:{id}` for a dashboard. `context.usePluginUserEntitlements(pluginId, 'dashboards')` lists only your ids of that kind, with the `dashboards:` prefix kept, so they can be passed straight back to `usePluginConfig`/`usePluginConfigs`.

#### Deleting a config

`context.usePluginConfigDelete(pluginId)` **leaves** a config: it removes the user's own grants, `read` or `write`, and the config stays for everyone else it is shared with. When the user is the last one holding a grant of their own, or is an admin, it **deletes** the config for everyone: its grants, attached Data Requests and Soil Index Runs go with it, and nobody can save under that id again (ADR 0083). Leave from a list, not from the config's own open page:

```tsx
const { data: dashboards } = context.usePluginUserEntitlements(pluginId, 'dashboards');
const { mutateAsync: leaveConfig } = context.usePluginConfigDelete(pluginId);

// Readers can leave too. An admin's delete is for everyone, so say so.
const label = context.user?.isAdmin ? 'Delete for everyone' : 'Remove';
Object.keys(dashboards ?? {}).map(id => <button onClick={() => leaveConfig({ id })}>{label}</button>);
```

`mutateAsync` resolves once the config has left the user's listings. It also resolves when the user holds nothing on it. It rejects with a `PluginConfigError` of status 409 and `shared_with_everyone: true` in its body when the config is shared with everyone, so it would stay in the user's listings; otherwise it rejects only on a server or network error. A dashboard shared with everyone has `shared_with_everyone: true` in its `usePluginConfigs` entry, so hide the button for it.

### Batch-fetching multiple config ids

Call `context.usePluginConfigs<T>(pluginId, ids)` to fetch several config ids in one request instead of one `usePluginConfig` call per id. It is read-only (no batch `saveConfig`), and an id with no stored config is simply absent from the returned map. Each entry is a `PluginConfigEntry<T>`: the `config` and `updatedAt`, the time of its last save as an ISO 8601 string in UTC:

```tsx
const { data, isLoading } = context.usePluginConfigs<WidgetSettings>(pluginId, ['widget-a', 'widget-b']);
// data?.['widget-a'] → { config: { … }, updatedAt: '2026-10-23T07:59:52.473Z' }
const lastUpdate = data && new Date(data['widget-a'].updatedAt).toLocaleString();
```

### Fetching a stored filter

Call `context.useFilter(filterId)` to fetch a stored filter's geometries and parameters by id. It sends no request while `filterId` is `undefined`. A filter that doesn't exist sets `isError`, and it isn't retried:

```tsx
const { data, isLoading, isError } = context.useFilter(filterId);
// data?.filter.geometries, data?.filter.parameters
```

This is how a plugin receives the host's map selection: the context carries no live selection, so link to your plugin with a `filterId` query parameter and read it back:

```tsx
const filterId = new URLSearchParams(window.location.search).get('filterId') ?? undefined;
const { data } = context.useFilter(filterId);
```

### Moving between pages

The host may be served under a path, such as `/app` (`APP_BASE_PATH`, [ADR 0084](../adr/0084-the-app-is-served-under-a-base-path-set-at-container-start.md)). Move between pages only through the host's router: `useNavigate` or `<Link>` from `react-router` with paths like `/dashboards/new`, or `context.navigateToOwnPage` on the map info card. The router puts the base path in front. Never write an app path into an `href` or `window.location` yourself: it would miss the base path.

### Linking to a dataset's metadata page

Call `context.metadataUrl(datasetId)` to get the absolute URL of a dataset's metadata page. Use the dataset `id` exactly as it arrives from `context.useFilteredCoverageQuery` — it is the dataset slug, which is what the metadata route expects.

The host builds the URL because the origin and path come from its runtime configuration (`APP_BASE_URL`, `APP_BASE_PATH`), which a remote plugin cannot read. It is a plain function, not a hook, so you can call it inside a loop or a render callback:

```tsx
const Page: React.FC<{ context: PluginContext }> = ({ context }) => {
  const { data } = context.useFilteredCoverageQuery(filterId);

  return (
    <ul>
      {data?.datasets.map(dataset => (
        <li key={dataset.id}>
          <a href={context.metadataUrl(dataset.id)} target="_blank" rel="noopener noreferrer">
            {dataset.name}
          </a>
        </li>
      ))}
    </ul>
  );
};
```

### Showing an area

Call `context.formatArea(geometries)` to show the area that a Filter's geometries cover. It returns the area in km², written as the host writes it on the map and in the profile, for example `25,276.31` (or `< 0.01` for a tiny area). Add the unit yourself. The host measures the area on the WGS84 ellipsoid, as the backend does, so your plugin shows the same number as the host for the same place. It is a plain function, not a hook.

It is undefined on an older host. Show no area then:

```tsx
const { data: filter } = context.useFilter(filterId);
const area = filter && context.formatArea?.(filter.filter.geometries);

return area ? <p>{area} km²</p> : null;
```

### Showing a notification

Call `context.useNotifications(pluginId)` to show a toast in the host's notification stack. It uses the host's styling, position and auto-dismiss timing, and you can't change them. `type` is required. Pass strings you have already translated:

```tsx
const { showNotification } = context.useNotifications('my-plugin');

showNotification({ type: 'success', title: t('saved'), message: t('savedDetail') });
```

`id` is optional. A toast with the same `id` as one already showing or queued is dropped, so pass an `id` to avoid stacking repeats (for example, from a polling loop). Leave it out to always show a new toast. Ids only deduplicate within your plugin: the host prefixes them with `plugin:{pluginId}:`. `showNotification` keeps the same identity across renders, so it is safe to use in effect dependencies.

### Requesting statistics (Data Requests)

A Data Request computes descriptive statistics, a class distribution, or a value range for one soil property or soil index, or a correlation between two soil properties, over a filter's aggregation areas. Three hooks cover its lifecycle:

- `context.useDataRequestSubmit(pluginId, configId)` submits one. The request is **attached** to your config item `configId`, which must already be saved (see `usePluginConfig`). The caller needs write on that item.
- `context.useDataRequest(id)` reads one and polls it until it is `completed` or `failed`. Pass `undefined` to skip fetching.
- `context.useDataRequestDelete()` destroys one. Deleting an id that is already gone also succeeds, so a delete is safe to repeat.

You store the returned `id`, normally inside the same config item, and you delete it yourself when a widget is removed or its settings change. The host never deletes one for you. Anyone with read on the config item can read the result, and only those with write can delete it (see `soilhive-core` ADR 0041).

```tsx
import type { PluginContext, PluginDataRequestSubmission } from 'frontend-plugin-types';

type Dashboard = { widgets: { requestId?: string }[] };

const Widget: React.FC<{ context: PluginContext; requestId: string | undefined }> = ({ context, requestId }) => {
  const { data, error } = context.useDataRequest(requestId);

  if (error?.kind === 'lost') return <p>This result was deleted. Recompute it?</p>;
  if (error?.kind === 'forbidden') return <p>You no longer have access to this dashboard.</p>;
  if (!data || data.status === 'pending' || data.status === 'running') return <p>{data?.progress_description ?? 'Loading…'}</p>;
  if (data.status === 'failed') return <p>{data.message}</p>;

  // Narrow on the top-level statistics_type to type `data.data`.
  if (data.statistics_type === 'descriptive') return <p>{data.data?.results.length} results</p>;
  return null;
};

// Replacing a widget's request: submit the new one, save its id, then delete the old one.
const useReplaceRequest = (context: PluginContext, dashboardId: string) => {
  const { config, saveConfig } = context.usePluginConfig<Dashboard>('my-plugin', dashboardId, { widgets: [] });
  const submit = context.useDataRequestSubmit('my-plugin', dashboardId);
  const remove = context.useDataRequestDelete();

  return async (index: number, submission: PluginDataRequestSubmission) => {
    const created = await submit.mutateAsync(submission);
    const oldId = config?.widgets[index]?.requestId;
    const widgets = [...(config?.widgets ?? [])];
    widgets[index] = { requestId: created.id };
    await saveConfig({ widgets });
    if (oldId) await remove.mutateAsync({ id: oldId });
  };
};
```

`error.kind` is `lost` (404: deleted, or never existed), `forbidden` (no read on the config item), or `unavailable` (server or network error, retried automatically). Only `unavailable` keeps the last `data`. A `failed` status is not an error: it is the request's outcome, and `message` says why. A 4xx on submit, for example an unsaved config item, rejects `mutateAsync`.

A result is never recomputed, so `created_at` tells how old the figures are. `request.units` gives each `unit_id` in the results its label and area.

#### Depth ranges

`depth_ranges: 'standard'` groups the results by Standard Depth Range. Rows carry the range as `depth_start` and `depth_end`.

- **The ranges can change.** By default they are 0–30, 30–100, 100–200 cm and deeper than 200, but a super-admin can replace them. A request uses the ranges active when it runs, and an older result keeps the ones it was computed with. Label rows from `depth_start`/`depth_end`. Don't hard-code the ranges or assume two results share them.
- **One range per layer.** A layer takes the range holding more than half of its depth interval. When its midpoint is on an edge, it takes the deeper range. So a 0–30 cm sample is in 0–30, and a 0–60 cm one is in 30–100.
- **A missing depth bound comes from the dataset.** When a layer didn't record its top or bottom depth, the dataset's `soil_depth` supplies it.
- **Some layers take no range.** Two cases: a layer whose depth is spread over ranges, such as 0–300 cm, and a layer missing a bound on it and on its dataset. In `descriptive` and `class-distribution`, these layers form a row with `depth_start` and `depth_end` both `null`. `depth_end` alone is `null` for the last, open range.

#### Correlation

A `correlation` request compares two soil properties, `variable_x` and `variable_y`, location by location. It is the data for a scatter plot. Soil indexes are not supported.

```ts
const submission: PluginDataRequestSubmission = {
  statistics_type: 'correlation',
  filter_id: filterId,
  variable_x: { type: 'soil-property', id: 'clay' },
  variable_y: { type: 'soil-property', id: 'ph' },
  measure: 'mean',
  depth_ranges: 'standard', // required, and 'standard' only
  time_aggregation: 5,
};
```

- **One point is one location of one dataset.** An x value and a y value pair when they have the same dataset, location, standard depth range and period. A location that has only one of the two properties gives no point. Layers with no range are left out (see **Depth ranges** above).
- **`measure`** (`mean` or `median`) reduces several values of one property at one location, depth range and period to one value.
- **Statistics are per dataset.** Each `overall` row is one dataset × period × depth range, with the units combined. Each `results` row is one dataset × period × depth range × unit. Datasets are never pooled. A location in two overlapping units shows in both units' rows, and counts once in `overall`.
- **A statistic can be absent.** `n_points` is always there. `pearson_r`, `spearman_rho`, `r_squared`, `slope` and `intercept` are absent when `n_points` is below `min_points`, or when they cannot be computed: for example, 500 points that all have `clay = 20` have no variance in x, so they have no `pearson_r` and no `slope`. Show "not enough data", not "r = undefined".
- **Points are two columns.** `x[i]` and `y[i]` are one location. A row has at most `max_points` points. When it has more, `points_truncated` is `true` and `x`/`y` are a fixed-seed sample; the statistics still use all `n_points`.
- **A chart can have more than `max_points` points.** `max_points` limits one row. A chart that combines N datasets or units can have up to N × `max_points` points, so plan how to draw them.
- **A request can be too large.** When the whole reply would send more than 500,000 points, the request fails with a message that says how to make it smaller (fewer areas or datasets, or `time_aggregation: 'none'`).
- **A missing `results` row means no points.** `depth_start` is never `null`; `depth_end` is `null` for the last, open range (deeper than 200 cm by default).
- **Take the statistics from the row that matches the view.** For one unit, use its `results` row: the statistics and the points. For "all units", use the `overall` row with the same dataset, period and depth range, and draw the fit line from its `slope` and `intercept`. The per-unit statistics cannot be combined into the overall ones. The points for "all units" are the `x`/`y` of those `results` rows put together. They can contain a location twice (overlapping units), or be a sample (`points_truncated`), so the plotted count can differ from `overall.n_points`.

### Computing a soil index (Soil Index Runs)

A Soil Index Run scores the aggregation areas of a filter, and its scores are drawn as map tiles (next section). Three hooks cover its lifecycle, and they work exactly like the Data Request ones:

- `context.useSoilIndexSubmit(pluginId, configId)` submits one, **attached** to your saved config item `configId`. The caller needs write on that item.
- `context.useSoilIndex(id)` reads one and polls it until it is `completed` or `failed`. Once completed, `data.score_count`, `data.bounds` and `data.tiles` describe what it produced. Pass `undefined` to skip fetching.
- `context.useSoilIndexes(ids)` reads many, with the same polling and errors as `useSoilIndex`. It returns one entry per id. An empty list reads nothing.
- `context.useSoilIndexDelete()` destroys one, with its scores and tiles. Deleting an id that is already gone also succeeds.

Attaching gates the Run itself: reading it needs read on the config item, deleting it needs write, and deleting the config item deletes the Run. It does **not** protect the scores. Anyone holding the Run id can see its tiles and scores (see `soilhive-core` ADR 0044).

```tsx
const submit = context.useSoilIndexSubmit('my-plugin', dashboardId);
const created = await submit.mutateAsync({ soil_index_type: 'crea-index', filter_id: filterId });
// Store created.id in your config item, then show it once completed:
const { data: soilIndexRun } = context.useSoilIndex(runId);
if (soilIndexRun?.status === 'completed') return <SoilIndexLayer context={context} runId={runId} />;
```

`crea-index` is currently a mock: 50,000 points spread over the areas, with values from 0 to 1 and years from 2015 to 2024.

### Showing a soil index on a map

A completed Soil Index Run has vector tiles. Two hooks cover them:

- `context.useSoilIndexTileSource(runId)` returns a MapLibre vector source, ready to spread into `<Source>`. Pass `undefined` to skip fetching.
- `context.useSoilIndexScore(runId, scoreId)` reads one score's `value`, `year` and `metadata`, for example for a hover tooltip. Pass the hovered feature's id, or `undefined` when nothing is hovered. A grid cell has no score of its own, so a cell's id reads as nothing hovered. The host debounces it and fetches each score at most once.

The tiles have one source-layer, `scores`. Zoomed in, each feature is one score: its feature id is the score's id, and it has `value` and an optional `year`. Zoomed out, each feature is a point summarising one year's scores in one grid cell, placed at their centroid: `value` is their mean, and the cell also has `min`, `max` and `count`. Only cells have `count`, so `['has', 'count']` tells the two apart, and `count` can size them. Filter years and group them into Year Windows in the style itself, without new requests.

Anyone holding the Run id can see its tiles and scores, as with its other results (see `soilhive-core` ADR 0043).

```tsx
import { useEffect, useState } from 'react';
import { Layer, Source, useMap, type MapLayerMouseEvent } from 'react-map-gl/maplibre';
import type { PluginContext } from 'frontend-plugin-types';

// Rendered inside SoilhiveMap's children, so useMap() reaches its map.
const SoilIndexLayer: React.FC<{ context: PluginContext; runId: string }> = ({ context, runId }) => {
  const { current: map } = useMap();
  const { data: source } = context.useSoilIndexTileSource(runId);
  const [hovered, setHovered] = useState<number>();
  const { data: score } = context.useSoilIndexScore(runId, hovered);

  useEffect(() => {
    if (!map || !source) return;
    const onMove = (event: MapLayerMouseEvent) => {
      const feature = event.features?.[0];
      setHovered(feature ? Number(feature.id) : undefined);
    };
    const onLeave = () => setHovered(undefined);
    map.on('mousemove', 'soil-index', onMove);
    map.on('mouseleave', 'soil-index', onLeave);
    return () => {
      map.off('mousemove', 'soil-index', onMove);
      map.off('mouseleave', 'soil-index', onLeave);
    };
  }, [map, source]);

  useEffect(() => {
    if (!map || hovered === undefined) return;
    const target = { source: 'soil-index', sourceLayer: 'scores', id: hovered };
    map.setFeatureState(target, { hover: true });
    return () => map.removeFeatureState(target, 'hover');
  }, [map, hovered]);

  if (!source) return null;
  return (
    <>
      <Source id="soil-index" {...source}>
        <Layer
          id="soil-index"
          type="circle"
          source-layer="scores"
          // 2016–2020 only. For 3-year windows, colour by ['*', ['floor', ['/', ['get', 'year'], 3]], 3].
          filter={['all', ['>=', ['get', 'year'], 2016], ['<=', ['get', 'year'], 2020]]}
          paint={{
            'circle-color': ['interpolate', ['linear'], ['get', 'value'], 0, '#f7fcb9', 1, '#31a354'],
            // A score is 3 px; a cell grows with the scores it summarises.
            'circle-radius': ['interpolate', ['linear'], ['coalesce', ['get', 'count'], 1], 1, 3, 100, 8],
            'circle-opacity': ['case', ['boolean', ['feature-state', 'hover'], false], 0.9, 0.6],
          }}
        />
      </Source>
      {score && <pre className="tooltip">{JSON.stringify(score.metadata, null, 2)}</pre>}
    </>
  );
};
```

This draws scored points and cells, which are points at every zoom. If the Run scores polygons, add a `fill` layer filtered on `['==', ['geometry-type'], 'Polygon']` for them, and filter this one on `['==', ['geometry-type'], 'Point']`.

### Showing a filter's layers on a map

A **Filter Layer** is one Raster Layer, or one vector Dataset's Soil Property and procedure, inside a stored Filter (see `CONTEXT.md` and ADR 0091). Four optional members cover them. They are undefined on a host older than this feature, so check them first.

- `context.useFilterLayers(filterId)` lists the Filter Layers of a stored Filter (`PluginFilterLayer[]`). `data_type` tells a raster layer from a vector one. A vector layer's `depth_ranges` are the Standard Depth Ranges its matched layers take under the active set (see **Depth ranges** under Data Requests); a layer with no range adds none. Pass `undefined` to skip fetching. It never toasts: show your own error when `isError` is true.
- `context.useProcedures()` lists every procedure (`PluginProcedure[]`). Use it to show a readable name for a layer's `procedure`, which is a slug. It never toasts. A host can have `useFilterLayers` but not `useProcedures`, so check each one, and show the slug when there is no name.
- `context.filterLayerTileSource(filterId, layerId)` returns a MapLibre vector source, ready to spread into `<Source>`. Its tile URLs use the `soilhive-filter-layer://` scheme, so MapLibre cannot fetch them by itself. It is a plain function, not a hook.
- `context.fetchFilterLayerTile(url, signal)` fetches one of those tiles. Register it once per page with `maplibregl.addProtocol`, not once per map or per layer: MapLibre keeps one global handler per scheme, shared by every map on the page, so a map or layer that removes it on unmount breaks the others. Mount the register step in your plugin's root, not inside a map. It resolves to the tile's bytes, or to an empty buffer for an empty tile. It rejects a `403` and every URL that is not a Filter Layer tile.

The tiles have one source-layer, `values` (`PluginFilterLayerTileFeature`). Every feature has a `value`. A raster tile is a grid of squares, each with the pixel value at its centre. The tiles stop at zoom 16, where a square is about 10 m wide at the equator; closer than that, MapLibre enlarges them. A vector feature is one Feature and year: `value` is the mean of its matching Observations, and it also has `min`, `max`, `count`, `year`, `min_depth`, `max_depth` and `licenses`. Below zoom 10, each vector feature is a point that summarises one year of a grid cell, as Soil Index tiles do. Colour `value` in the style, so a class change needs no new requests.

The values of a categorical Soil Property, such as USDA texture, are class codes. To know if a layer has them, find its `soil_property` in `context.useSoilProperties()`: `classes` gives the label of each code, and is null or empty when the property is not categorical. On a vector layer, `value` is then a mean of codes, so do not draw it as a class when `min` and `max` differ: the mean of 1 (Clay) and 3 (Sandy Clay) is 2, a class that nobody measured. Give those features a neutral colour, for example `['case', ['==', ['get', 'min'], ['get', 'max']], classColour, '#999999']`, where `classColour` is your own expression on `value`. Below zoom 10 a grid cell averages many Features, so more of them mix classes.

A private Dataset's tiles need the user's `preview` grant. The host sends each tile request to the core with the user's own token, so your plugin never holds it (ADR 0095). A signed-out user gets a `403` for these tiles, and MapLibre skips them.

```tsx
import { useEffect } from 'react';
import maplibregl from 'maplibre-gl';
import { Layer, Source } from 'react-map-gl/maplibre';
import type { PluginContext, PluginFilterLayerTileProtocol } from 'frontend-plugin-types';

const PROTOCOL: PluginFilterLayerTileProtocol = 'soilhive-filter-layer';

// Registers the scheme once per page. MapLibre keeps one global handler per scheme, so mount this once in your plugin's root, not per map or per layer.
const FilterLayerProtocol: React.FC<{ context: PluginContext }> = ({ context }) => {
  useEffect(() => {
    const fetchTile = context.fetchFilterLayerTile;
    if (!fetchTile) return;
    maplibregl.addProtocol(PROTOCOL, (params, abort) => fetchTile(params.url, abort.signal).then(data => ({ data })));
    return () => maplibregl.removeProtocol(PROTOCOL);
  }, [context]);
  return null;
};

const FilterLayer: React.FC<{ context: PluginContext; filterId: string; layerId: string }> = ({ context, filterId, layerId }) => {
  if (!context.filterLayerTileSource) return null;
  const id = `filter-layer-${layerId}`;
  return (
    <Source id={id} {...context.filterLayerTileSource(filterId, layerId)}>
      {/* Raster squares and polygons. */}
      <Layer
        id={`${id}-polygons`}
        type="fill"
        source-layer="values"
        filter={['==', ['geometry-type'], 'Polygon']}
        paint={{ 'fill-color': ['step', ['get', 'value'], '#d73027', 5.5, '#fee08b', 7, '#1a9850'] }}
      />
      {/* Points and grid cells. Without the filter, a circle is drawn at every corner of a polygon. */}
      <Layer
        id={`${id}-points`}
        type="circle"
        source-layer="values"
        filter={['==', ['geometry-type'], 'Point']}
        paint={{ 'circle-color': ['step', ['get', 'value'], '#d73027', 5.5, '#fee08b', 7, '#1a9850'], 'circle-radius': 4 }}
      />
    </Source>
  );
};

// Rendered inside SoilhiveMap's children. It needs FilterLayerProtocol mounted in the plugin's root.
const FilterLayerMap: React.FC<{ context: PluginContext; filterId: string; layerIds: string[] }> = ({ context, filterId, layerIds }) => (
  <>
    {layerIds.map(layerId => (
      <FilterLayer key={layerId} context={context} filterId={filterId} layerId={layerId} />
    ))}
  </>
);

// The plugin's root: one FilterLayerProtocol for every map on the page.
const PluginRoot: React.FC<{ context: PluginContext; children: React.ReactNode }> = ({ context, children }) => (
  <>
    <FilterLayerProtocol context={context} />
    {children}
  </>
);
```

### Checking who may use your plugin

An admin can restrict a plugin to a list of emails (ADR 0092). The host still shows your menu entry and your `Page` to everyone, so your plugin decides what to show. Ask the core with `context.usePluginAccess(pluginId)`:

```tsx
const { data: access, isLoading } = context.usePluginAccess(pluginId);
if (isLoading) return null;
if (!access?.allowed) return <p>{t('no_access')}</p>;
```

`data` is `{ allowed, restricted }`. A plugin that isn't restricted allows everyone, signed out too. A restricted one allows only the signed-in users on its list, and nobody when the list is empty. Admins get no exception. The answer is fetched again when the user signs in or out.

Export `checksAccess = true` from your page module once your plugin checks. Until then, an admin can't restrict it. A `new-tab` plugin can't be restricted.

The core refuses a Plugin token to a user a restricted plugin doesn't admit, so that user's calls to your backend reject with a `403` whose message starts `Could not get a plugin token`. Your backend can ask too, with `GET {CORE_PUBLIC_URL}/plugins/{pluginId}/access` and the call's Plugin token. A Plugin token can ask only about its own plugin.

### Calling your plugin's own backend

If your plugin's deployment also serves an API, its **Plugin Backend**, call it with `context.usePluginApi(pluginId)`. It returns a client with `get`, `post`, `put`, `patch` and `delete`.

The client calls your backend straight from the browser. By default it calls the folder that holds your `mf-manifest.json`: with a remote at `https://zones.example/mf-manifest.json`, `api.get('/api/zones')` calls `https://zones.example/api/zones`. With a remote at `https://plugins.example/zones/mf-manifest.json`, it calls `https://plugins.example/zones/api/zones`. The default is the folder, not the origin, because several plugins can share one origin under their own paths, and each plugin's token must reach only its own backend. If your API lives elsewhere, pass its address: `context.usePluginApi('my-plugin', { baseUrl: 'https://api.zones.example/v1' })`. It must be `https`, or `http` on `localhost`. An empty `baseUrl` counts as unset, so `baseUrl: process.env.ZONES_API ?? ''` is safe.

For a signed-in user, every call carries a **Plugin token**: a token the core mints for your `pluginId` and that user, valid for a few minutes, sent as `Authorization: Bearer …`. The user's own token never reaches your backend. An anonymous visitor's calls carry no token. The host gets the token, reuses it until shortly before it expires, and when your backend answers `401`, gets a new one and retries the call once. See `soilhive-core` ADR 0065, and [Your backend's side](#your-backends-side) for what your backend must do with it.

```tsx
import { useEffect, useState } from 'react';
import type { PluginApiError, PluginContext } from 'frontend-plugin-types';

type Zone = { id: string; name: string };

const Zones: React.FC<{ context: PluginContext; bbox: string }> = ({ context, bbox }) => {
  const api = context.usePluginApi('my-plugin');
  const [zones, setZones] = useState<Zone[]>();
  const [error, setError] = useState<PluginApiError>();

  useEffect(() => {
    const controller = new AbortController();
    api
      .get<Zone[]>('/zones', { params: { bbox }, signal: controller.signal })
      .then(setZones)
      .catch(caught => {
        // An abort is this effect cleaning up, not a failure.
        if (caught.name !== 'AbortError') setError(caught);
      });
    return () => controller.abort();
  }, [api, bbox]);

  if (error?.status === 404) return <p>No zones here.</p>;
  if (error) return <p>{error.message}</p>;
  return (
    <ul>
      {zones?.map(zone => (
        <li key={zone.id}>{zone.name}</li>
      ))}
    </ul>
  );
};
```

`usePluginApi` returns the same client on every render for the same `pluginId` and `baseUrl`, an inline `{ baseUrl }` object included, so it is safe in effect dependencies. The client only sends requests. It does not cache results. If your plugin bundles its own `@tanstack/react-query`, call the client from `queryFn`: `queryFn: ({ signal }) => api.get<Zone[]>('/zones', { params: { bbox }, signal })`.

Every method takes an optional last `options` argument:

| Option | Meaning |
|---|---|
| `params` | Query string parameters. An array repeats its key once per item: `{ type: ['a', 'b'] }` sends `?type=a&type=b`. `null` and `undefined` values leave the key out |
| `headers` | Extra request headers, sent as given, except `Authorization`, which is always the Plugin token. A signed-in user's call, a JSON body or a header you add makes the browser ask your backend first (a CORS preflight), which must allow `Authorization` by name (`*` does not cover it), `Content-Type` (a JSON body is sent as `application/json`) and every header you add here |
| `signal` | An `AbortSignal`. Aborting rejects the call with `signal.reason`, not a `PluginApiError`: an `AbortError` for `abort()`, a `TimeoutError` for `AbortSignal.timeout()` |
| `responseType` | `'json'` (default) or `'blob'`. With `'json'`, the call parses a JSON response (`application/json` or a `+json` type such as `application/geo+json`), returns an `application/octet-stream` or `image/svg+xml` response as a `Blob`, and rejects any other type. With `'blob'`, it reads a response of any type as a `Blob`, for example a file download |

`post`, `put` and `patch` take a body before `options`. They send it as JSON, or as it is when it is a `FormData`, a `Blob` or binary data. A `ReadableStream` is refused: send a `Blob` instead. A `204`, or a response with `Content-Length: 0`, resolves to `undefined`. Any other empty body rejects unless it is read as a `Blob`, so a backend with nothing to send answers `204`.

The client never shows a toast. A failed call rejects with a `PluginApiError`. This is an `Error` named `PluginApiError`, with the response's `status` (`0` when there was no response) and its JSON `body`, if it had one. For an HTTP error, `message` is the body's `detail` or `message` field. A few failures come from the host or the core rather than from your backend:

| `status` | Meaning |
|---|---|
| `0` | No response: your backend is unreachable, the browser refused the response because it lacked CORS headers, or your backend redirected. Also when the call is refused before it is sent: the plugin is not loaded under this `pluginId` and passed no `baseUrl`, the `baseUrl` is not allowed, the path leaves it, or the body is a `ReadableStream`. Retrying a `0` without a limit can loop forever |
| `401`, `403`, `429`, `503` with a message starting `Could not get a plugin token` | The core refused to mint one: the user's session ended, the core limits how often one user gets tokens for one plugin, the plugin is restricted and the user isn't on its list (`403`), or the deployment has no Plugin tokens configured. The host gives a `403` or `429` again without asking the core: for 10 s after a `403`, and until a `429`'s `Retry-After`. `0` with the same message: the core could not be reached |
| A `2xx` | Your backend answered, but the client could not read the response: its type is not one it reads, its JSON is invalid, or its body is empty without `Content-Length: 0` |

Paths are relative to the client's address and may not leave it: a path that resolves outside it, for example `'../other-plugin/zones'`, rejects before anything is sent. Encode any value you put in a path yourself: ``api.get(`/zones/${encodeURIComponent(zoneId)}`)``.

In local preview there is no host to get a Plugin token from, so the mock context's client rejects every call. Try your backend's signed-in calls in the host, or pass your own client to the mock: `createMockContext({ usePluginApi: () => myApi })`.

To see the whole flow, build `frontend-plugin-example` and serve it from `plugin-backend-example` (its `.env-example` already pairs the two), register `http://localhost:8091/mf-manifest.json` with the host, and press **Call it** on the plugin's page: it calls the backend's `GET /api/me` with a Plugin token.

#### Your backend's side

Start from [`plugin-backend-example/`](../../plugin-backend-example/README.md) in `soilhive-core`: a small Express server that does all of the below, with tests. In short, your backend must:

- **Check the Plugin token** of every call that sends one. ES256 only, header `typ: plugin+jwt`, verified with the core's key set at `{CORE_PUBLIC_URL}/.well-known/plugin-jwks.json` (cache it, and fetch it again when a token names a key you don't hold). `iss` must equal the core's `CORE_PUBLIC_URL`, `aud` must equal `plugin:{your pluginId}`, and `exp` and `sub` must be present, with up to 60 seconds of clock skew.
- **Read the user from `sub`**: their Subject, the identity the core grants Entitlements to, usually their email. `scope` is present only if the core's deployment lists your plugin in `PLUGIN_TOKEN_ADMIN_PLUGINS`, and holds `super-admin` and/or `data-admin` only.
- **Answer `401`** to a missing token where one is needed, and to an invalid one anywhere, even on a route anonymous visitors may call: the host then gets a new token and retries once. **Answer `403`** to a user you turn away.
- **Send CORS headers on every response**, a `401`, a `404` and an error page included: `Access-Control-Allow-Origin: *`, and on a preflight `Access-Control-Allow-Headers` naming `Authorization` (`*` does not cover it), `Content-Type` and any other header your plugin sends. Answer `OPTIONS` before any token check. Never set `Access-Control-Allow-Credentials`. A reverse proxy in front of your backend must add the same headers to its own error pages. Without them, the browser hides the status and the plugin sees `0` instead of the `401` that renews the token.
- **Never log** `Authorization` or `Cookie`.
- **Never redirect.** The client refuses redirects, so a `301` or `302` (nginx adding a trailing slash to a directory, say) rejects with status `0`, the same as no response. Serve every API path where the plugin calls it.

To read core data as the user, send the token you received to the core API, as `Authorization: Bearer …`. The core reads with it exactly what the user could read, and refuses everything but a `GET` (`403`), a few reads that list other users' grants or files included. It never acts with admin rights unless your plugin is listed in `PLUGIN_TOKEN_ADMIN_PLUGINS`. Grants held by an external entitlements service (`ENTITLEMENTS_ENDPOINT`) do not apply to it.

Host your backend over HTTPS, and not under the host's `COOKIE_DOMAIN`: the host keeps the user's own token in a cookie for that domain, and the browser would send it with every file your remote loads from there. A backend that serves several plugins checks `aud` per plugin.

## Adding content to the map's Area Information card

Your plugin can add content, for example a button, to the host map's Area Information card. The card shows when a user selects an area. Your content appears between the area values and the "Download GeoJSON" link. Your routed page stays as it is.

1. Expose a second module from your `module-federation.config.ts`: `'./mapInfoCard': './src/MyCard.tsx'`.
2. In that file, export `pluginId` (the same id as your page module), `name`, `type = 'map-info-card'` and `Page`. `Page` receives `{ context: PluginContext }`, as your routed page does.
3. In your page module (`'.'`), export `hasMapInfoCard = true`. The host loads `./mapInfoCard` only then, so the operator configures nothing. If the declared card fails to load, the host shows a "Plugin map card unavailable" notification and your page stays available.

In the card, `context` has more fields. All are `undefined` on your routed page:

- `context.mapSelectionFilterId`: the id of a stored, geometry-only Filter of the selected area. It is `undefined` while the host saves it. Read it with `context.useFilter(filterId)`, or pass it on to your page.
- `context.mapCoverageFilterId`, `context.mapAreaName` and `context.mapFilterDescription`: the map's coverage Filter (the selected area with every filter-panel criterion but Data type and Data access), what the map calls the area (e.g. `'France'`, `'My polygon'`) and what that Filter picks (e.g. `'pH, Trees, 2015-2020'`, or `''`). All three are `undefined` until the host has saved the Filter. To show them on your page, pass them on, e.g. in its URL.
- `context.navigateToOwnPage(subPath?)`: opens a path relative to your route. With route `dashboards`, `navigateToOwnPage('new?filterId=abc')` opens `/dashboards/new?filterId=abc`, and `navigateToOwnPage()` opens `/dashboards`. The host refuses a path outside your route, such as `'../admin'` or `'/admin'`, and logs a warning.

```tsx
const Page: React.FC<{ context: PluginContext }> = ({ context }) => {
  const filterId = context.mapSelectionFilterId;
  return (
    <button disabled={!filterId} onClick={() => context.navigateToOwnPage?.(`new?filterId=${filterId}`)}>
      Generate soil analysis
    </button>
  );
};
```

The host shows your card only while your routed page is available, e.g. not for a `requiresAuth` plugin on a deployment with no sign-in. If your card throws while rendering, the host renders nothing in its place and the rest of the map card stays. See [ADR 0066](../adr/0066-plugin-dual-capability-via-second-mf-expose.md).

## Registering your plugin with the host

Scaffolding and syncing a plugin does not make it appear in the host. An admin adds it on the Admin console's **Plugins** page, with the URL of your remote's `mf-manifest.json`. The page saves it only once the plugin loads from that URL with every required field, so serve it first.

See [Module Federation § Configuring remotes](./module-federation.md#configuring-remotes) for the full field list: `enabled` and `mustBeLoggedIn`. Who may use the plugin is set on its own access page, reached from its row (see [Checking who may use your plugin](#checking-who-may-use-your-plugin)).

A plugin's backend needs no registration: calls go to the folder of the `url` above, or to the `baseUrl` the plugin passes. The core only needs Plugin tokens turned on, with `PLUGIN_TOKEN_SECRET` and `CORE_PUBLIC_URL`: see [environment configuration](../backend/environment-configuration.md#plugin-tokens).

## Troubleshooting

| Symptom | Cause | Fix |
|---|---|---|
| `npm error Unsupported URL Type "link:"` | You ran `npm install` instead of `pnpm install` | Run `pnpm install`. `frontend-plugin-types` uses the pnpm-only `link:` protocol |
| `[ERR_PNPM_IGNORED_BUILDS]` | A dependency's install script needs approval | Check `pnpm-workspace.yaml`'s `allowBuilds` list; the scaffold already includes the packages that need this. If a new dependency triggers it, add that package to the list |
| `Module not found: Can't resolve './App.css'` (or a similar scaffold file) | A scaffold file is missing | Run `pnpm soilhive-plugin <full-path>` again. Scaffold files are copied once, so this only restores files that are actually missing |
| A CSS custom property (for example `--color-cta-default-solid`) resolves to nothing at runtime | `styles/index.scss` is not imported anywhere | Check that `src/bootstrap.tsx` imports `../styles/index.scss` |
| `Module not found: Can't resolve 'hooks/useDevice'` (or `assets/...`, `types/...`, `utilities/...`) in your own code | Your own code used a bare alias that does not exist. The scaffold defines only a `styles` alias | Use a relative import instead. If you want the alias, add it yourself to `resolve.alias` in `rsbuild.config.ts` and to `paths` in `tsconfig.json` — both files are yours to edit |
| A type error mentions a DOM event overload (for example `PointerEvent`) inside a file under `UI/` or `Map/` | Your plugin's `typescript` version is older than the host's | Run `pnpm soilhive-plugin <full-path>` again, then `pnpm install`. Every sync pins your `typescript` devDependency to the host's exact version |
| `Module not found: Can't resolve 'primereact/confirmdialog'` (or similar) inside `Map/` | You hand-edited a file under `Map/` to add a component that needs `primereact` | Do not edit files under `Map/`. It is host-authoritative, like `UI/`, and `primereact` is deliberately excluded (see [ADR 0027](../adr/0027-map-is-vendored-behind-an-opt-in-flag.md)) |
