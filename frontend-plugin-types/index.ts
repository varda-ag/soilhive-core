import type { PluginAccessRequest, PluginAccessRequestInput, PluginOwnAccessRequest } from './accessRequest';
import type { PluginApi, PluginApiClientOptions } from './api';
import type {
  PluginAccess,
  PluginConfigEntitlements,
  PluginConfigEntry,
  PluginConfigInvite,
  PluginConfigInviteInput,
  PluginConfigResult,
  PluginEntitlementScope,
  PluginMutationResult,
  PluginQueryResult,
  PluginUser,
} from './common';
import type { PluginDataset } from './dataset';
import type { PluginDataRequest, PluginDataRequestResult, PluginDataRequestSubmission } from './dataRequest';
import type { PluginDataFilterInput, PluginFilteredData, PluginStoredDataFilter } from './filter';
import type { PluginFilterLayer } from './filterLayer';
import type { PluginGeometry } from './map';
import type { PluginNotificationsResult } from './notification';
import type {
  PluginProcedure,
  PluginRasterFilterCategory,
  PluginSoilDataParameters,
  PluginSoilDataResult,
  PluginSoilProperty,
  PluginSoilPropertyCategory,
} from './soil';
import type { PluginTheme } from './theme';
import type {
  PluginSoilIndexRun,
  PluginSoilIndexRunResult,
  PluginSoilIndexScore,
  PluginSoilIndexSubmission,
  PluginVectorTileSource,
} from './soilIndex';

export * from './common';
export * from './map';
export * from './theme';
export * from './filter';
export * from './filterLayer';
export * from './soil';
export * from './dataset';
export * from './dataRequest';
export * from './notification';
export * from './soilIndex';
export * from './api';
export * from './loginPage';
export * from './accessRequest';

export interface PluginContext {
  user?: PluginUser | null;
  useTheme: () => PluginQueryResult<PluginTheme>;
  useDataFilterQuery: (filters: PluginDataFilterInput, enabled?: boolean, debounceTime?: number) => PluginQueryResult<string>;
  useFilteredCoverageQuery: (filterId: string | undefined, geometryOnly?: boolean) => PluginQueryResult<PluginFilteredData>;
  useFilter: (filterId: string | undefined) => PluginQueryResult<PluginStoredDataFilter>;
  useDatasets: (options?: { singleCall?: boolean }) => PluginQueryResult<PluginDataset[]>;
  useSoilProperties: () => PluginQueryResult<PluginSoilProperty[]>;
  usePropertiesCategories: () => PluginQueryResult<PluginSoilPropertyCategory[]>;
  useRasterCategories: () => PluginQueryResult<PluginRasterFilterCategory[]>;
  useSoilData: (parameters: PluginSoilDataParameters) => PluginSoilDataResult;
  // pluginId is the plugin's own exported id (see plugin-development.md), passed
  // back in so the same config namespace is used no matter which plugin calls it.
  usePluginConfig: <T>(pluginId: string, id: string, defaultConfig?: T) => PluginConfigResult<T>;
  // Read-only batch counterpart to usePluginConfig: fetches any number of ids, in
  // parallel requests of up to 100. Each id maps to its config and the time of its last save;
  // missing ids are simply absent from the returned map.
  usePluginConfigs: <T>(pluginId: string, ids: string[], polling?: number) => PluginQueryResult<Record<string, PluginConfigEntry<T>>>;
  // Leaves a config item: removes the caller's own grants, read or write, and the item stays for
  // the others (ADR 0083). Deletes it, final and for everyone, with its entitlements, attached
  // Data Requests and attached Soil Index Runs (one in progress is cancelled, ADR 0044), when the
  // caller is an admin or its last holder. Resolves once the item has left the caller's listings,
  // and also when the caller holds nothing on it. Rejects with a PluginConfigError of status 409
  // and `shared_with_everyone: true` in its body when the item is shared with everyone, so it would
  // stay in the caller's listings; else on server or network errors. A dashboard's entry in
  // usePluginConfigs carries `shared_with_everyone: true` then, so the plugin can hide its button.
  usePluginConfigDelete: (pluginId: string) => PluginMutationResult<{ id: string }, void>;
  usePluginConfigEntitlements: (pluginId: string, configId: string) => PluginQueryResult<PluginConfigEntitlements>;
  usePluginConfigEntitlementsMutation: (
    pluginId: string,
    configId: string,
  ) => PluginMutationResult<PluginConfigEntitlements, PluginConfigEntitlements>;
  // Holds back grants on one of the plugin's config items until someone opens the link and redeems
  // it (see ADR 0082). Needs write on the item; the token comes back once, in the result.
  usePluginConfigInviteCreate: (pluginId: string, configId: string) => PluginMutationResult<PluginConfigInviteInput, PluginConfigInvite>;
  // Redeems the token of an Invite link for the signed-in user. Resolves once their grants and config
  // reads are refetched, so what it granted can be read right after. Never toasts: a refusal rejects
  // with a PluginInviteRedeemError. Redeeming again what the same user already redeemed resolves.
  useInviteRedeem: () => PluginMutationResult<{ token: string }, void>;
  // Asks admins for access to private Datasets for the signed-in user, keyed by the email of their
  // sign-in (see ADR 0081, 0082). No toast: a refusal rejects with a PluginAccessRequestError, e.g. a
  // Dataset already asked for (409), and the plugin says what went wrong.
  useAccessRequestCreate: () => PluginMutationResult<PluginAccessRequestInput, PluginAccessRequest>;
  // The signed-in user's own Access Requests, newest first. A Dataset already in a pending item can't
  // be asked for again: useAccessRequestCreate refuses it with a 409. Read again, loading meanwhile,
  // each time a component starts using it, and refetched after each one sent.
  useMyAccessRequests: () => PluginQueryResult<PluginOwnAccessRequest[]>;
  // Filtered to the calling plugin's own plugin:{pluginId}: namespace and unprefixed
  // (see ADR 0036) — a plugin never sees another plugin's or the host's entitlements.
  usePluginUserEntitlements: (pluginId: string, scope: PluginEntitlementScope) => PluginQueryResult<PluginConfigEntitlements>;
  // Whether the visitor may use the plugin, signed out too (ADR 0092). Read again when they sign
  // in or out. The plugin's backend gets the same answer, since the core issues no Plugin token without it.
  usePluginAccess: (pluginId: string) => PluginQueryResult<PluginAccess>;
  // Data Requests are attached to one of the plugin's config items, which must already be saved:
  // read on it is needed to read them, write to submit or delete them (see ADR 0041). The plugin
  // stores the returned id and deletes it itself; the host never deletes one.
  useDataRequestSubmit: (pluginId: string, configId: string) => PluginMutationResult<PluginDataRequestSubmission, PluginDataRequest>;
  // Polls until completed or failed; undefined id = do not fetch.
  useDataRequest: (id: string | undefined) => PluginDataRequestResult;
  // Resolves when the id is already gone, so a delete is safe to repeat.
  useDataRequestDelete: () => PluginMutationResult<{ id: string }, void>;
  // Soil Index Runs mirror Data Requests: attached to one of the plugin's saved config items, read
  // with read on it, deleted with write (see ADR 0044). Attaching protects a Run from deletion, not
  // its scores and tiles, which anyone holding the id can see. Deleting also removes its tiles.
  useSoilIndexSubmit: (pluginId: string, configId: string) => PluginMutationResult<PluginSoilIndexSubmission, PluginSoilIndexRun>;
  // Polls until completed or failed; undefined id = do not fetch.
  useSoilIndex: (id: string | undefined) => PluginSoilIndexRunResult;
  // Reads each id like useSoilIndex, sharing its cache; one entry per id, [] reads nothing.
  useSoilIndexes: (ids: string[]) => Record<string, PluginSoilIndexRunResult>;
  // Resolves when the id is already gone, so a delete is safe to repeat.
  useSoilIndexDelete: () => PluginMutationResult<{ id: string }, void>;
  // The map tiles of a completed Soil Index Run, as a MapLibre vector source; undefined runId =
  // do not fetch. The Run id is the whole permission: anyone holding it can see the tiles.
  useSoilIndexTileSource: (runId: string | undefined) => PluginQueryResult<PluginVectorTileSource>;
  // One score of that Run, e.g. for a hover tooltip: pass the hovered feature's id, or undefined
  // when nothing is hovered; a grid cell's id reads as nothing hovered, as a cell has no score of
  // its own. Debounced by the host, and fetched at most once per score.
  useSoilIndexScore: (runId: string | undefined, scoreId: number | undefined) => PluginQueryResult<PluginSoilIndexScore>;
  // The Filter Layers a stored Filter matches; undefined id = do not fetch. Undefined on an older host.
  useFilterLayers?: (filterId: string | undefined) => PluginQueryResult<PluginFilterLayer[]>;
  // Every procedure, e.g. to name a Filter Layer's procedure slug. Undefined on an older host.
  useProcedures?: () => PluginQueryResult<PluginProcedure[]>;
  // A Filter Layer's tiles as a MapLibre vector source, with soilhive-filter-layer:// URLs. Undefined on an older host.
  filterLayerTileSource?: (filterId: string, layerId: string) => PluginVectorTileSource;
  // Fetches one soilhive-filter-layer:// tile with the user's token and rejects any other URL (ADR 0095).
  fetchFilterLayerTile?: (url: string, signal?: AbortSignal) => Promise<ArrayBuffer>;
  // Absolute URL of a dataset's metadata page. Provided by the host because the
  // origin comes from its runtime configuration, which a remote plugin cannot read.
  metadataUrl: (datasetId: string) => string;
  // The area the geometries cover, written in km² as the host writes it everywhere, e.g. "25,276.31".
  // Measured on the WGS84 ellipsoid, as the backend measures it. A plain function, not a hook.
  // Undefined on an older host.
  formatArea?: (geometries: PluginGeometry[]) => string;
  // Shows a toast in the host's stack. Ids are namespaced under plugin:{pluginId}:, so they
  // never collide with the host's or another plugin's.
  useNotifications: (pluginId: string) => PluginNotificationsResult;
  // Calls the plugin's own backend straight from the browser, at the folder of its mf-manifest.json
  // unless options.baseUrl says otherwise. A signed-in user's calls carry a short-lived Plugin token
  // for this pluginId, never the user's own token; an anonymous visitor's carry none. Never toasts: a
  // failed call rejects with a PluginApiError for the plugin to handle.
  usePluginApi: (pluginId: string, options?: PluginApiClientOptions) => PluginApi;
  // Map info card only. Opens a path under the plugin's own route, e.g. 'new?filterId=a'; the host
  // refuses a path outside it. Undefined on the plugin's routed page.
  navigateToOwnPage?: (subPath?: string) => void;
  // Map info card only. A stored geometry-only Filter of the map selection; undefined while it is
  // saved or when nothing is selected.
  mapSelectionFilterId?: string;
  // Map info card only, all three undefined until the host has saved the Filter (soilhive-core ADR 0066).
  // The map's coverage Filter: the selection and every filter-panel criterion but Data type and Data access.
  mapCoverageFilterId?: string;
  // What the map calls the area, e.g. 'France' or 'My polygon'.
  mapAreaName?: string;
  // What the coverage Filter picks, e.g. 'pH, Trees, 2015-2020'; '' with nothing picked.
  mapFilterDescription?: string;
}
