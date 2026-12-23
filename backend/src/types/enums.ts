export enum TokenScopes {
  SUPER_ADMIN = 'super-admin',
  DATA_ADMIN = 'data-admin',
  INTERNAL_REQUEST = 'internal-request',
}

export const TOKEN_ISSUER = 'soilhive-core';

export enum AuthModes {
  NONE = 'none',
  PASSWORD = 'password',
  OIDC = 'oidc',
}

export enum StorageModes {
  LOCAL = 'local',
  S3 = 's3',
  AZURE = 'azure',
  GCP = 'gcp',
}

export enum JobQueues {
  // Not using const to be able to iterate over values
  BULK_LOAD = 'bulk-load',
  RASTER_LOAD = 'raster-load',
  EXPORT = 'export',
  FILE_TO_DB = 'file-to-db',
  // Copies a long File into its long table, for file-to-db to pivot (docs/adr/0081)
  LONG_STAGE = 'long-stage',
  BULK_DELETE = 'bulk-delete',
  CLEANUP_ORPHAN_FILES = 'cleanup-orphan-files',
  REFRESH_DAI_STATS = 'refresh-dai-stats',
  // Named for the Data Request it produces, not for any one product
  DATA_REQUESTS = 'data-requests',
  // Soil Indexes are a second family of product over the same Aggregation Units, on their own queue
  // because one Run of them costs far more than a Data Request
  SOIL_INDEXES = 'soil-indexes',
  // Internal: pre-renders a completed Soil Index Run's heaviest map tiles (docs/adr/0043)
  SOIL_INDEX_TILES = 'soil-index-tiles',
  // Enqueued only by POST /raster-filters (docs/adr/0067)
  RASTER_FILTER_INSTALL = 'raster-filter-install',
  // Enqueued only by the version routes (docs/adr/0077)
  VERSION_RESET = 'version-reset',
  VERSION_DISCARD = 'version-discard',
  VERSION_PUBLISH = 'version-publish',
  // Deletes the features and layers no Dataset references any more, left by a reset or discarded Version
  SWEEP_ORPHAN_ROWS = 'sweep-orphan-rows',
  // Internal: tells the Admin Recipients about one Email Event, or sends one Notification Email to one address
  NOTIFICATION_EMAIL = 'notification-email',
  // Internal: where pg-boss copies a Bulk Load or Raster Load that failed for good (setupQueues), to email about it
  FAILED_LOADS = 'failed-loads',
}

/** What the platform can send a Notification Email about. Fixed here: a deployment or Plugin can't add one. */
export enum EmailEvent {
  LOAD_FINISHED = 'load-finished',
  LOAD_FAILED = 'load-failed',
  USER_REQUEST_ARRIVED = 'user-request-arrived',
  ACCESS_REQUEST_DECIDED = 'access-request-decided',
  USER_REQUEST_CLOSED = 'user-request-closed',
  INVITE_SENT = 'invite-sent',
}

/**
 * Which analytical product a data-requests run computes over its Aggregation Units.
 */
export enum StatisticsType {
  DESCRIPTIVE = 'descriptive',
  CLASS_DISTRIBUTION = 'class-distribution',
  VALUE_RANGE = 'value-range',
  CORRELATION = 'correlation',
}

/** What a Class Distribution or Value Range is computed for. */
export enum VariableType {
  SOIL_PROPERTY = 'soil-property',
  SOIL_INDEX = 'soil-index',
}

/** `none` pools all depths; `standard` uses the Standard Depth Range holding the Layer's midpoint. */
export enum DepthRanges {
  NONE = 'none',
  STANDARD = 'standard',
}

/** What a Class Distribution's values are. Never defaulted. */
export enum ValueType {
  PERCENTAGE = 'percentage',
  COUNT = 'count',
}

/** How a correlation reduces several values of one location in one row to one. */
export enum CorrelationMeasure {
  MEAN = 'mean',
  MEDIAN = 'median',
}

/** How Classes are generated from `class_count`. */
export enum ClassMethod {
  EQUAL_INTERVAL = 'equal-interval',
  QUANTILE = 'quantile',
}

/**
 * The outcome of a Data Request, as `/data-requests` reports it.
 * `pending` and `running` exist only while the job does; the table stores the terminal two.
 * There is no `cancelled`: cancelling destroys the Data Request, so a cancelled Run reads as
 * 404 rather than as a state (docs/adr/0037).
 */
export enum DataRequestStatus {
  PENDING = 'pending',
  RUNNING = 'running',
  COMPLETED = 'completed',
  FAILED = 'failed',
}

/**
 * Which Soil Index a `soil-indexes` Run computes over its Aggregation Units.
 */
export enum SoilIndexType {
  CREA_INDEX = 'crea-index',
}

export enum Capability {
  PREVIEW = 'preview',
  DOWNLOAD = 'download',
  OBFUSCATE_AS_POINTS = 'obfuscate_as_points',
  OBFUSCATE_AS_POLYGONS = 'obfuscate_as_polygons',
  READ = 'read',
  WRITE = 'write',
}
