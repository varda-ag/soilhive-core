import { type Polygon, type MultiPolygon } from 'geojson';

// THE FOLLOWING DEFINITIONS FOR StoredDataFilter ARE TAKEN STRAIGHT OUT OF THE BACKEND
export interface BackendFilterCriteria {
  data_types?: GISDataType[];
  licenses?: string[];
  min_sampling_date?: string | null;
  max_sampling_date?: string | null;
  min_depth?: number | null;
  max_depth?: number | null;
  horizons?: (string | null)[];
  soil_properties?: string[];
  raster_filters?: Map<string, number[]>;
  visibility?: 'public' | 'private';
}

export interface BackendDataFilter {
  geometries: (Polygon | MultiPolygon)[];
  parameters: FilterCriteria;
}

export interface BackendStoredDataFilter {
  id: string;
  filter: DataFilterDTO;
  name?: string;
  owner?: string;
}

// THE FOLLOWING DEFINITIONS DO NOT CORRESPOND TO THE BACKEND ONES
/** A Standard Depth Range as a Filter names it, in cm; `max_depth` is null for the last, open range. */
export interface FilterDepthRange {
  min_depth: number;
  max_depth: number | null;
}

export interface FilterCriteria {
  data_types?: GISDataType[];
  licenses?: string[];
  min_sampling_date?: string;
  max_sampling_date?: string;
  min_depth?: number;
  max_depth?: number;
  horizons?: string[];
  soil_properties?: string[];
  raster_filters?: Record<string, number[]>; // server side is Map <table_name, raster_values>, but on FE this can lead to React equality checks errors
  visibility?: 'public' | 'private';
  // null: no recorded depth. Not with min_depth/max_depth. Only a Filter made through the API has them for now
  depth_ranges?: (FilterDepthRange | null)[];
}

export interface DataFilterDTO {
  geometries: (Polygon | MultiPolygon)[];
  parameters: FilterCriteria;
}

export interface StoredDataFilter extends DataFilterDTO {
  id: string;
  name: string;
}

export interface FilteredDatasetSummary extends FilterCriteria {
  id: string;
  name: string;
  data_type: GISDataType;
  visibility: 'public' | 'private';
  // Whether an Access Request may name it; only a private, published dataset takes one either way
  allow_access_requests?: boolean;
  // PUBLISHED, or LOADED for a data administrator, who is shown loaded datasets before they're published
  status?: IngestionStatus;
  dataset_layer_count: number;
  raster_layer_count: number;
}

export interface FilteredData {
  datasets: FilteredDatasetSummary[];
  raster_filters: Record<string, number[]>;
}

export interface FilteredDataset {
  id: string;
  name: string;
  data_type: GISDataType;
  visibility: string;
  // As in FilteredDatasetSummary
  allow_access_requests?: boolean;
  // As in FilteredDatasetSummary
  status?: IngestionStatus;
}

export interface ResultItem {
  datasets: FilteredDatasetSummary[];
}

export interface PostDatasetFilterResponse extends StoredDataFilter {
  results: ResultItem[];
}

export interface SoilProperty {
  id: string;
  property_name: string;
  property_acronym: string;
  description?: string;
  standard_unit?: string;
  property_level?: number;
  parent_property_id?: string;
  category_id: string;
  original_units_of_measurement: Record<string, string>;
  classes?: Record<string, { label: string }> | null; // Keyed by integer code; null when the property is not categorical
}

export interface SoilPropertyCategory {
  id: string;
  slug: string;
  category_name: string;
  category_acronym: string;
  description?: string;
}

export interface MeasuredProperty {
  soil_property_id: string;
  procedure_id: string;
}

export const enum GISDataType {
  POINT = 'point',
  POLYGONAL = 'polygonal',
  RASTER = 'raster',
}

export const enum IngestionStatus {
  PENDING = 'PENDING',
  ONGOING = 'ONGOING',
  STAGED = 'STAGED',
  LOADED = 'LOADED',
  PUBLISHED = 'PUBLISHED',
}

export enum Capability {
  PREVIEW = 'preview',
  DOWNLOAD = 'download',
  OBFUSCATE_AS_POINTS = 'obfuscate_as_points',
  OBFUSCATE_AS_POLYGONS = 'obfuscate_as_polygons',
  READ = 'read',
  WRITE = 'write',
}

export type InferredProperty =
  | 'measured_properties'
  | 'licenses'
  | 'n_observations'
  | 'soil_depth'
  | 'spatial_extent'
  | 'reference_period_start'
  | 'reference_period_stop'
  | 'gis_datatype';

export interface Dataset {
  id: string;
  slug: string;
  name: string;
  full_name?: string | null;
  version?: string | null;
  author?: string | null;
  description?: string | null;
  data_producer?: string | null;
  measured_properties?: MeasuredProperty[] | null;
  spatial_resolution?: string | null;
  publication_date?: string | null;
  reference_period_start?: string | null;
  reference_period_stop?: string | null;
  licenses?: string[] | null;
  citation?: string | null;
  geographical_extent?: string | null;
  gis_datatype?: GISDataType | null;
  spatial_extent: Polygon | null;
  bbox?: BoundingBox | null; // What to show on a map: unlike spatial_extent, narrower than the whole band of longitude for data crossing the antimeridian
  n_observations?: string | null;
  n_raster_layers?: number | null;
  soil_depth?: object | null;
  status: IngestionStatus;
  created_at: Date;
  updated_at: Date | null;
  // Who created and last edited it: sent to admins only
  created_by?: string;
  updated_by?: string | null;
  service_location?: string | null;
  capabilities?: Capability[];
  visibility: 'public' | 'private';
  // Whether users may file an Access Request for it; only a private, published dataset takes them
  allow_access_requests?: boolean;
  inferred_properties?: InferredProperty[] | null;
  preprocessing_steps?: string | null;
  related_resources?: string[] | null;
  // Set for data admins only: the bulk-load, raster-load or bulk-delete job pg-boss has not picked up yet
  queued_job?: QueuedJob | null;
  // Set for data admins only: the bulk-load or raster-load running on the dataset, which no longer changes its status
  active_job?: QueuedJob | null;
}

export interface QueuedJob {
  id: string;
  queue: string;
}

export interface SoilDataParameters {
  selectedDatasets?: string[];
  availableDatasets: string[];
  filterId?: string;
  filters?: { soil_properties: string[] | undefined };
  limit: number;
  cursor?: string;
  sort?: string;
}

export interface SoilDataSample {
  id: string;
  dataset: string;
  dataset_name: string;
  gis_datatype: GISDataType;
  soil_property: string;
  property_acronym: string;
  standard_unit: string;
  value: number;
  value_label: string | null;
  geometry: any;
  license_name: string;
  sampling_date: string | null;
  min_depth: number | null;
  max_depth: number | null;
  // Raster rows only, null on vector rows
  resolution_m: number | null;
  reference_period_start: string | null;
  reference_period_stop: string | null;
  // TODO: to be restored | horizon: string | null;
  sample_pretreatment: string | null;
  technique: string | null;
  laboratory_method: string | null;
  extractant_concentration: string | null;
  extraction_ratio: string | null;
  extraction_base: string | null;
  measurement_procedure: string | null;
  limit_of_detection: string | null;
  cursor: string;
}

export interface RasterFilterCategory {
  id: string; // e.g., 'land_cover'
  name: string; // e.g. Land Cover
  description: string;
  enabled: boolean;
  active: boolean;
  mappings: Record<string, string> | null; // pixel value → label, e.g. { "1": "Artic" }. Several values may share a label
  created_at: string;
  created_by: string | null;
  updated_at: string;
  deleted_at: string | null;
  install?: RasterFilter['install']; // Data-admins only
}

export enum RasterFilterInstallStatus {
  NOT_INSTALLED = 'not_installed',
  QUEUED = 'queued',
  INSTALLING = 'installing',
  INSTALLED = 'installed',
  FAILED = 'failed',
}

export interface RasterFilterInstallError {
  code: string;
  message: string;
  actions?: string[];
  detail?: string;
}

// A raster filter as GET /raster-filters/{id} returns it to a data-admin
export interface RasterFilter {
  id: string;
  name: string;
  description: string;
  enabled: boolean;
  active: boolean;
  mappings: Record<string, string> | null; // pixel value → label
  pixel_values: Record<string, number> | null; // pixel value → pixel count, null until installed
  suggested_mappings: Record<string, string> | null; // pixel value → label the raster carried
  install?: {
    status: RasterFilterInstallStatus;
    progress_percentage?: number;
    errors?: RasterFilterInstallError[];
  };
}

export interface License {
  id: string;
  name: string;
  slug?: string;
  full_name?: string;
  url?: string;
  created_at: Date;
  updated_at: Date | null;
}

export interface GeneralInfoFormData {
  name: string;
  full_name: string;
  description: string;
  author: string;
}

export interface PropertyMapping {
  property_id: string;
  conversion_id?: string;
  min_val?: number;
  max_val?: number;
  procedure_id?: string;
  min_depth?: number;
  max_depth?: number;
  reference_period_start?: string;
  reference_period_stop?: string;
  layer_description?: string;
  additional_resources?: { file_id: string }[];
}

export interface DataMappingObject {
  [columnName: string]: string | PropertyMapping;
}

export type DataMappingRequest = DataMappingObject;

export type DataMappingRequestWithDrop = Record<string, string | PropertyMapping | number[]>;

export interface DataMappingResponse {
  id: string;
  data_mapping: DataMappingObject;
}

export interface DatasetFileMappingRequest {
  fileID?: string;
  mappingId?: string;
}

export interface DatasetFileMappingResponse {
  id: string;
  fileID: string;
  mappingId: string;
}

export interface ProcedurePayload {
  sample_pretreatment?: string;
  technique?: string;
  laboratory_method?: string;
  extractant_concentration?: string;
  extraction_ratio?: string;
  extraction_base?: string;
  measurement_procedure?: string;
  limit_of_detection?: string;
}

export interface ProcedureResponse extends ProcedurePayload {
  id: string;
}

export interface VocabularyItem {
  id: string;
  category: string;
  name: string;
  created_at: string;
  updated_at: string;
  deleted_at: string | null;
}

export type EntitlementCapability = 'preview' | 'download' | 'obfuscate_as_points' | 'obfuscate_as_polygons';
export type DatasetEntitlements = Record<string, EntitlementCapability[]>;

// One entry of `GET /configs`; `updated_at` is ISO 8601 in UTC.
export interface SavedConfig<T> {
  data: T;
  updated_at: string;
}

export type ConfigEntitlementCapability = 'read' | 'write';
export type ConfigEntitlements = Record<string, ConfigEntitlementCapability[]>;

// `POST /invites` (backend/src/types/Invites.ts). Only config grants are sent from here: a Dataset
// Invite needs an admin and is not made from a plugin.
export interface InviteCreateBody {
  grants: { configs: ConfigEntitlements };
  recipient?: string;
  reusable?: boolean;
  expires_in_days?: number;
}

// The token comes back only once, on creation: the backend keeps only its hash.
export interface InviteCreated {
  id: string;
  token: string;
  expires_at: string;
}

// The kinds of User Request (backend ADR 0087). The app makes and shows only `access` and `more_data` ones so far.
export type UserRequestKind = 'access' | 'more_data' | 'wrong_data' | 'suggestion';

// `POST /user-requests` for an Access Request (backend/src/types/UserRequests.ts).
export interface AccessRequestCreateBody {
  kind: 'access';
  datasets: string[];
  capabilities: ('preview' | 'download')[];
  message: string;
  requester_name: string;
  country: string;
  organisation: string;
  organisation_website?: string;
}

// `POST /user-requests` for a request for more data (backend ADR 0087). `message` says why, if
// the user does; `coverage_filter_id` comes only with `filter_id`.
export interface MoreDataUserRequestCreateBody {
  kind: 'more_data';
  location_name: string;
  requested_data: string;
  filter_id?: string;
  coverage_filter_id?: string;
  message?: string;
}

// Only what the plugins read of an Access Request view.
export interface AccessRequestCreated {
  id: string;
  kind: UserRequestKind;
  status: 'pending' | 'finished' | 'withdrawn';
  created_at: string;
}

export type AccessRequestItemStatus = 'pending' | 'approved' | 'denied' | 'withdrawn';

// GET /user-requests/mine: the caller's own requests of every kind, with each Dataset's item. The
// item status is null on the kinds that decide nothing per Dataset.
export interface UserRequestOwn extends AccessRequestCreated {
  // What the requester wrote, e.g. the intended use. Null only on requests made before the form asked for it.
  message: string | null;
  items: {
    dataset: { slug: string; name: string };
    status: AccessRequestItemStatus | null;
    // The admin's message to the requester, on an approval as on a denial
    reason: string | null;
    decided_at: string | null;
  }[];
}

export interface AccessRequestOwn extends UserRequestOwn {
  kind: 'access';
  items: (UserRequestOwn['items'][number] & { status: AccessRequestItemStatus })[];
}

// GET /user-requests/mine for a request for more data. Closing it is the only answer.
export interface MoreDataUserRequestOwn extends UserRequestOwn {
  kind: 'more_data';
  location_name: string;
  // Null on requests sent before SP-6097, whose `message` holds both texts
  requested_data: string | null;
  // The admin's message to the requester when closing
  reason: string | null;
  closed_at: string | null;
}

// GET /user-requests?kind=access: the admins' view (backend/src/types/UserRequests.ts). Each Dataset in it
// is decided on its own, and shows what an approval checks: still published, private, not archived.
export interface AccessRequestAdminView extends AccessRequestCreated {
  requested_by: string;
  capabilities: ('preview' | 'download')[];
  // Null on requests made before the form asked for them
  message: string | null;
  requester_name: string | null;
  country: string | null;
  organisation: string | null;
  organisation_website: string | null;
  // The admins' own notes on the whole request, which its requester never sees
  admin_notes: string | null;
  admin_notes_updated_by: string | null;
  admin_notes_updated_at: string | null;
  items: {
    dataset: { slug: string; name: string; visibility: 'public' | 'private'; published: boolean; archived: boolean };
    status: AccessRequestItemStatus;
    granted: ('preview' | 'download')[] | null;
    // The admin's message to the requester, on an approval as on a denial
    reason: string | null;
    decided_at: string | null;
    decided_by: string | null;
  }[];
}

// GET /user-requests?kind=more_data: the admins' view. Closing it is the only answer.
export interface MoreDataUserRequestAdminView extends AccessRequestCreated {
  kind: 'more_data';
  requested_by: string;
  requester_name: string | null;
  location_name: string;
  // Null on requests sent before SP-6097, whose `message` holds both texts
  requested_data: string | null;
  message: string | null;
  // The Filters the requester's map showed: null when it had none, and the coverage one on requests sent before SP-6097
  filter_id: string | null;
  coverage_filter_id: string | null;
  // The admin's message to the requester when closing
  reason: string | null;
  closed_at: string | null;
  admin_notes: string | null;
}

// POST /user-requests/{id}/close
export interface UserRequestCloseBody {
  reason?: string;
}

// POST /user-requests/{id}/decisions: one decision per Dataset. An approval without capabilities
// grants what was asked for.
export interface AccessRequestDecisionsBody {
  decisions: { dataset: string; approve: boolean; reason?: string }[];
}

// PUT /user-requests/{id}/admin-notes: replaces the notes, and blank clears them
export interface UserRequestAdminNotesBody {
  admin_notes: string;
}

/**
 * Namespace `GET /entitlements`'s mandatory `scope` query param selects (see backend ADR-0032).
 * `DASHBOARDS` is not a storage namespace of its own — it's a filtered view over `CONFIGS`,
 * returning only the config entries of Config Kind `dashboards` (ids `dashboards:{id}`).
 */
export enum EntitlementScope {
  DATASETS = 'datasets',
  CONFIGS = 'configs',
  DASHBOARDS = 'dashboards',
}

/**
 * Response shape of `GET /entitlements?scope=`: the current user's capabilities for that one
 * scope, keyed by entity slug (`datasets`) or freeform config key (`configs`).
 */
export type Entitlements = Record<string, Capability[]>;

export interface FileRasterBandDescriptor {
  band_number: number;
  data_type: string;
  min_value?: number;
  max_value?: number;
  no_data_value?: number | 'NaN' | 'Infinity' | '-Infinity'; // gdalinfo writes non-finite values as strings
  overviews?: Array<[number, number]>; // [width, height] in pixels
  category_labels?: Record<string, string>; // { pixel value: label }, from the band's attribute table or category names
  description?: string; // What the file calls the band (its description, else its long_name). Absent on older Files
  unit?: string; // The band's unit as the file gives it. Absent on older Files
}

/** Four [x, y] corners: upper-left, upper-right, lower-right, lower-left. */
export type Georeference = [[number, number], [number, number], [number, number], [number, number]];

/** EPSG:4326 edges, west > east when they cross the antimeridian (RFC 7946). */
export type BoundingBox = [west: number, south: number, east: number, north: number];

interface FileGeoreferenceDescriptorMetadata {
  crs_source?: 'inferred' | 'supplied'; // Absent on files that predate it: read as 'inferred'
  georeference?: Georeference | null; // In the file's own CRS. null: none found; absent: never extracted
  georeference_wgs84?: Georeference; // [lon, lat]; absent while the CRS is unknown or when a corner does not reproject. Longitudes go past ±180° for a file crossing the antimeridian
}

export interface RasterFileDescriptorMetadata extends FileGeoreferenceDescriptorMetadata {
  is_raster: true;
  driver?: string;
  epsg?: number;
  wkt?: string; // Coordinate system as GDAL reports it as WKT string
  size: [number, number]; // [width, height] in pixels
  band_count: number;
  raster_bands: FileRasterBandDescriptor[];
  // By band number: what the same band of an earlier File of the series was mapped to in another
  // raster Dataset, with current slugs. Set at upload; absent on older Files
  detected_band_mapping?: Record<string, DetectedBandEntry>;
}

export interface DetectedBandEntry {
  property_id: string;
  conversion_id: string | null;
  procedure_id: string | null;
}

export interface VectorFileDescriptorMetadata extends FileGeoreferenceDescriptorMetadata {
  is_raster?: false;
  detected_fields?: {
    geometry?: string | null;
    latitude?: string | null;
    longitude?: string | null;
    sampling_date?: string | null;
    license?: string | null;
    depth?: string | null;
    min_depth?: string | null;
    max_depth?: string | null;
    horizon?: string | null;
  };
  detected_mapping: DataMappingObject;
  field_names?: string[];
  geometry_detected?: boolean;
  driver?: string | null;
  epsg?: number | null;
}

export type FileDescriptorMetadata = (RasterFileDescriptorMetadata | VectorFileDescriptorMetadata) & {
  size_bytes?: number; // Unpacked size. Only on a File from a ZIP
};

export interface FileDescriptor {
  // required
  id: string;
  name: string;
  created_at: string;
  created_by: string;

  // optional
  file_path?: string;
  status?: string;
  metadata?: FileDescriptorMetadata;
  is_archived?: boolean;
  updated_at?: string;
  updated_by?: string;
}

/** POST /files */
export interface FilesUploadResponse {
  files: FileDescriptor[]; // One, or one per source of a ZIP
  skipped: string[]; // Paths of the files of a ZIP that were left out
}

export interface DataAvailabilityIndex {
  resolution: number;
  min: number;
  max: number;
  cells: Record<string, number>;
}

export interface SoilRecord {
  record_id: number;
  cursor: string;
  sampling_date: string | null;
  license: string | null;
  horizon: string | null;
  max_depth: number | null;
  min_depth: number | null;
  [key: string]: string | number | null;
  geometry: any;
}

export enum RowDeleteReason {
  MIXED_DATA_TYPE = 'mixed_data_type',
  INVALID_COORDINATES = 'invalid_coordinates',
  INVALID_DEPTH_INTERVAL = 'invalid_depth_interval',
  MINIMUM_DATA_REQUIREMENT = 'minimum_data_requirement',
  DUPLICATE_ROW = 'duplicate_row',
  USER_DELETION = 'user_deletion',
}
export enum CellDeleteReason {
  NON_NUMERIC = 'non_numeric',
  NEGATIVE_VALUE = 'negative_value',
  ZERO_VALUE = 'zero_value',
  OOB = 'out_of_bounds',
  BELOW_LOD = 'below_lod',
  UNKNOWN_CLASS = 'unknown_class',
  NOT_CONVERTIBLE = 'not_convertible',
}
export enum CellModifyReason {
  DEPTH_ROUNDED = 'depth_rounded',
  VALUE_ROUNDED = 'value_rounded',
  UNIT_CONVERTED = 'unit_converted',
  LABEL_RESOLVED = 'label_resolved',
}

export interface ReferenceSourceCount {
  property: string;
  source: 'file' | { raster_layer_id: string; dataset: string | null; dataset_name: string | null };
  count: number;
}

export interface CleaningModification {
  reason: CellModifyReason;
  count: number;
  property?: string;
  references?: ReferenceSourceCount[];
  /** Set when the count is an estimate (a raster Band) */
  estimate?: boolean;
}

export interface CleaningReport {
  summary: { values_modified: number; rows_deleted: number; cells_deleted: number };
  modifications: CleaningModification[];
  row_deletions: Array<{ reason: RowDeleteReason; count: number }>;
  cell_deletions: Array<{ reason: CellDeleteReason; count: number; property?: string; estimate?: boolean }>;
  gis_datatype: string;
}

// A Saved Search (SP-6147, docs/adr/0094): a Map link the signed-in user named, to open again. Only
// its owner sees it. As backend/src/saved-searches.yaml has it.

/** Home's Map link (docs/adr/0089), each param under its snake case name. */
export interface SavedMapLinkDTO {
  filter_id: string;
  coverage_filter_id: string;
  bbox: [number, number, number, number];
  // Null when nothing is selected
  selection_type: 'drawn-polygon' | 'h3-cell' | 'country' | 'continent' | null;
  location_name: string | null;
  datasets: string[];
  all_datasets: boolean;
  search: string;
  // Null leaves it to the deployment's default
  coverage_map: boolean | null;
}

export interface SavedSearchDTO {
  id: string;
  name: string;
  // Listed in the map's filter panel; the profile lists them all (SP-6151)
  show_in_filter_panel: boolean;
  map_link: SavedMapLinkDTO;
  // The full Filter's area, in square metres
  area_m2: number;
  // The full Filter's criteria
  parameters: FilterCriteria;
  created_at: string;
  updated_at: string;
}

export interface SavedSearchCreateBody {
  name: string;
  show_in_filter_panel?: boolean;
  map_link: SavedMapLinkDTO;
}

/** Changes only what it gives; a `map_link` replaces the saved one as a whole. */
export type SavedSearchUpdateBody = Partial<SavedSearchCreateBody>;
