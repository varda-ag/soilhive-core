import type {
  PluginAccessRequest,
  PluginAccessRequestInput,
  PluginApi,
  PluginConfigEntitlements,
  PluginConfigEntry,
  PluginConfigInvite,
  PluginConfigInviteInput,
  PluginConfigResult,
  PluginContext,
  PluginDataRequest,
  PluginDataRequestResult,
  PluginDataRequestSubmission,
  PluginFilterLayer,
  PluginFilteredData,
  PluginMutationResult,
  PluginNotificationsResult,
  PluginOwnAccessRequest,
  PluginProcedure,
  PluginQueryResult,
  PluginRasterFilterCategory,
  PluginSoilDataResult,
  PluginSoilIndexRun,
  PluginSoilIndexRunResult,
  PluginSoilIndexScore,
  PluginSoilIndexSubmission,
  PluginSoilProperty,
  PluginSoilPropertyCategory,
  PluginStoredDataFilter,
  PluginTheme,
  PluginVectorTileSource,
} from 'frontend-plugin-types';

/**
 * The context hooks are plain functions from the plugin's point of view, so the
 * local preview can satisfy them with static data instead of real hooks.
 */
const query = <T>(data: T): PluginQueryResult<T> => ({ data, isLoading: false, isError: false, refetch: async () => {} });

const storedFilter: PluginStoredDataFilter = {
  id: 'mock-filter-id',
  name: 'Local Preview Area',
  filter: {
    geometries: [
      {
        type: 'Polygon',
        coordinates: [
          [
            [-122.5, 37.7],
            [-122.35, 37.7],
            [-122.35, 37.85],
            [-122.5, 37.85],
            [-122.5, 37.7],
          ],
        ],
      },
    ],
    parameters: {},
  },
};

const theme: PluginTheme = {
  colors: { primary: '#2f6f4f', background: '#ffffff' },
  logoUrl: null,
};

const filteredCoverage: PluginFilteredData = {
  datasets: [
    {
      id: 'mock-dataset-id',
      name: 'Mock Dataset',
      data_type: 'point',
      visibility: 'public',
      dataset_layer_count: 1,
      raster_layer_count: 0,
    },
  ],
  raster_filters: {},
};

const soilProperties: PluginSoilProperty[] = [
  {
    id: 'mock-soil-property-id',
    property_name: 'Mock Soil Property',
    property_acronym: 'MSP',
    category_id: 'mock-category-id',
    original_units_of_measurement: {},
  },
];

const procedures: PluginProcedure[] = [
  {
    id: 'mock-procedure-id',
    technique: 'lab procedure',
    laboratory_method: 'water [H2O]',
    extraction_ratio: '01:20',
    extraction_base: 'mass / volume',
  },
];

const propertiesCategories: PluginSoilPropertyCategory[] = [
  {
    id: 'mock-category-id',
    slug: 'mock-category',
    category_name: 'Mock Category',
    category_acronym: 'MC',
  },
];

const rasterCategories: PluginRasterFilterCategory[] = [
  {
    id: 'land_cover',
    name: 'Land Cover',
    description: 'Mock raster category',
    enabled: true,
    active: false,
    mappings: { '1': 'Artic' },
    created_at: new Date().toISOString(),
    updated_at: new Date().toISOString(),
    deleted_at: null,
  },
];

const soilData: PluginSoilDataResult = {
  data: [
    {
      id: 'mock-soil-data-id',
      dataset: 'mock-dataset-id',
      dataset_name: 'Mock Dataset',
      gis_datatype: 'point',
      soil_property: 'mock-soil-property-id',
      property_acronym: 'MSP',
      standard_unit: 'g/kg',
      value: 42,
      value_label: null,
      geometry: null,
      license_name: 'Mock License',
      sampling_date: null,
      min_depth: null,
      max_depth: null,
      resolution_m: null,
      reference_period_start: null,
      reference_period_stop: null,
      sample_pretreatment: null,
      technique: null,
      laboratory_method: null,
      extractant_concentration: null,
      extraction_ratio: null,
      extraction_base: null,
      measurement_procedure: null,
      limit_of_detection: null,
      cursor: 'mock-cursor',
    },
  ],
  isLoading: false,
  hasMore: true,
  loadMore: () => {},
  reset: () => {},
};

// Mirrors the other mocks above: a static value, no real persistence. saveConfig
// is a no-op since there's no host-backed /configs endpoint in local preview.
const pluginConfig = <T>(defaultConfig?: T): PluginConfigResult<T> => ({
  config: defaultConfig,
  isLoading: false,
  isError: false,
  saveConfig: async () => {},
});

// Static stand-in for the batch endpoint: no ids are pre-populated in local preview.
const pluginConfigs = <T>(): PluginQueryResult<Record<string, PluginConfigEntry<T>>> => query({});

// A no-op, same as saveConfig above.
const pluginConfigDelete: PluginMutationResult<{ id: string }, void> = {
  mutateAsync: async () => {},
  isPending: false,
  isError: false,
};

// Static stand-ins for the entitlements endpoints: no grants in local preview,
// and the mutation is a no-op, same as saveConfig above.
const configEntitlements: PluginConfigEntitlements = {};

const configEntitlementsMutation = (): PluginMutationResult<PluginConfigEntitlements, PluginConfigEntitlements> => ({
  mutateAsync: async () => configEntitlements,
  isPending: false,
  isError: false,
});

// A made-up token: local preview has no backend to hold the Invite, so the link redeems nothing.
const configInviteCreate: PluginMutationResult<PluginConfigInviteInput, PluginConfigInvite> = {
  mutateAsync: async () => ({ id: 'local-preview-invite', token: 'local-preview-token', expiresAt: new Date().toISOString() }),
  isPending: false,
  isError: false,
};

// Local preview has no backend: every token redeems, and grants nothing.
const inviteRedeem: PluginMutationResult<{ token: string }, void> = {
  mutateAsync: async () => undefined,
  isPending: false,
  isError: false,
};

// Local preview has no backend: every request is taken, and nobody sees it.
const accessRequestCreate: PluginMutationResult<PluginAccessRequestInput, PluginAccessRequest> = {
  mutateAsync: async () => ({ id: 'local-preview-access-request', status: 'pending', createdAt: new Date().toISOString() }),
  isPending: false,
  isError: false,
};

// ...so nothing is ever asked for already.
const myAccessRequests: PluginQueryResult<PluginOwnAccessRequest[]> = { data: [], isLoading: false, isError: false };

// Stubs: local preview has no backend, so submitting rejects and every id reads as lost.
const dataRequestSubmit: PluginMutationResult<PluginDataRequestSubmission, PluginDataRequest> = {
  mutateAsync: async () => {
    throw new Error('Data requests are not available in local preview');
  },
  isPending: false,
  isError: false,
};

const dataRequest = (id: string | undefined): PluginDataRequestResult => ({
  data: undefined,
  isLoading: false,
  isError: !!id,
  error: id ? { kind: 'lost', message: 'Data requests are not available in local preview' } : undefined,
});

const dataRequestDelete: PluginMutationResult<{ id: string }, void> = {
  mutateAsync: async () => {},
  isPending: false,
  isError: false,
};

// Stubs, like the Data Request ones: submitting rejects and every Run id reads as lost.
const soilIndexSubmit: PluginMutationResult<PluginSoilIndexSubmission, PluginSoilIndexRun> = {
  mutateAsync: async () => {
    throw new Error('Soil index runs are not available in local preview');
  },
  isPending: false,
  isError: false,
};

const soilIndex = (id: string | undefined): PluginSoilIndexRunResult => ({
  data: undefined,
  isLoading: false,
  isError: !!id,
  error: id ? { kind: 'lost', message: 'Soil index runs are not available in local preview' } : undefined,
});

// Stubs: local preview has no backend, so no Run has tiles or scores.
const noTiles: PluginQueryResult<PluginVectorTileSource> = { data: undefined, isLoading: false, isError: false };
const noScore: PluginQueryResult<PluginSoilIndexScore> = { data: undefined, isLoading: false, isError: false };

const notifications: PluginNotificationsResult = {
  showNotification: notification => console.info('[notification]', notification),
};

// Stub: local preview has no host to get a Plugin token from, so every call rejects the way a call
// that got no response does. Pass your own through createMockContext's overrides, or try your
// backend's signed-in calls in the host.
const noBackend = async (): Promise<never> => {
  throw Object.assign(new Error('The plugin API is not available in local preview'), { name: 'PluginApiError', status: 0 });
};

const pluginApi: PluginApi = { get: noBackend, post: noBackend, put: noBackend, patch: noBackend, delete: noBackend };

export const createMockContext = (overrides: Partial<PluginContext> = {}): PluginContext => ({
  user: { profile: { name: 'Local Preview User' } },
  useTheme: () => query(theme),
  useDataFilterQuery: () => query('mock-filter-id'),
  useFilteredCoverageQuery: () => query(filteredCoverage),
  useFilter: () => query(storedFilter),
  useSoilProperties: () => query(soilProperties),
  usePropertiesCategories: () => query(propertiesCategories),
  useRasterCategories: () => query(rasterCategories),
  useDatasets: () => query([]),
  useSoilData: () => soilData,
  usePluginConfig: (_pluginId, _id, defaultConfig) => pluginConfig(defaultConfig),
  usePluginConfigs: () => pluginConfigs(),
  usePluginConfigDelete: () => pluginConfigDelete,
  usePluginConfigEntitlements: () => query(configEntitlements),
  usePluginConfigEntitlementsMutation: () => configEntitlementsMutation(),
  usePluginConfigInviteCreate: () => configInviteCreate,
  useInviteRedeem: () => inviteRedeem,
  useAccessRequestCreate: () => accessRequestCreate,
  useMyAccessRequests: () => myAccessRequests,
  usePluginUserEntitlements: () => query(configEntitlements),
  // Not restricted: everyone may use it
  usePluginAccess: () => query({ allowed: true, restricted: false }),
  useDataRequestSubmit: () => dataRequestSubmit,
  useDataRequest: dataRequest,
  useDataRequestDelete: () => dataRequestDelete,
  useSoilIndexSubmit: () => soilIndexSubmit,
  useSoilIndex: soilIndex,
  useSoilIndexes: ids => Object.fromEntries(ids.map(id => [id, soilIndex(id)])),
  useSoilIndexDelete: () => dataRequestDelete,
  useSoilIndexTileSource: () => noTiles,
  useSoilIndexScore: () => noScore,
  // No Filter Layers in local preview; tiles are empty.
  useFilterLayers: () => query<PluginFilterLayer[]>([]),
  useProcedures: () => query(procedures),
  filterLayerTileSource: (filterId, layerId) => ({
    type: 'vector',
    tiles: [`soilhive-filter-layer://data-filters/${encodeURIComponent(filterId)}/layers/${encodeURIComponent(layerId)}/tiles/{z}/{x}/{y}`],
    minzoom: 0,
    maxzoom: 14,
  }),
  fetchFilterLayerTile: () => Promise.resolve(new ArrayBuffer(0)),
  metadataUrl: datasetId => `https://local.preview/datasets/${datasetId}`,
  // No host toast stack in local preview, so notifications go to the console.
  useNotifications: () => notifications,
  usePluginApi: () => pluginApi,
  ...overrides,
});
