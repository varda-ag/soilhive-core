import path from 'path';
import { config } from 'dotenv';
import jwt from 'jsonwebtoken';
import assert from 'assert';
import { TokenScopes } from '../types/enums';
import { INTERNAL_REQUEST_TOKEN_PAYLOAD } from '../constants/constants';

export const isJest = () => process.env.JEST_WORKER_ID !== undefined || process.env.NODE_ENV === 'test';

/** For debugging against a database this process must not write to, e.g. production. */
export const isDebugReadOnly = () => process.env['DEBUG_READ_ONLY'] === 'true';

export const sleep = async (ms: number) => {
  return new Promise(resolve => setTimeout(resolve, ms));
};

const RESERVED_KEYWORDS = new Set([
  'all',
  'analyse',
  'analyze',
  'and',
  'any',
  'array',
  'as',
  'asc',
  'asymmetric',
  'authorization',
  'between',
  'bigint',
  'binary',
  'bit',
  'boolean',
  'both',
  'case',
  'cast',
  'check',
  'collate',
  'collation',
  'column',
  'concurrently',
  'constraint',
  'create',
  'cross',
  'current_catalog',
  'current_date',
  'current_role',
  'current_schema',
  'current_time',
  'current_timestamp',
  'current_user',
  'dec',
  'decimal',
  'default',
  'deferrable',
  'delete',
  'desc',
  'distinct',
  'do',
  'drop',
  'else',
  'end',
  'except',
  'exists',
  'false',
  'fetch',
  'filter',
  'float',
  'for',
  'foreign',
  'freeze',
  'from',
  'full',
  'grant',
  'group',
  'groups',
  'having',
  'if',
  'ilike',
  'in',
  'index',
  'initially',
  'inner',
  'insert',
  'int',
  'integer',
  'intersect',
  'into',
  'is',
  'isnull',
  'join',
  'key',
  'lateral',
  'leading',
  'left',
  'like',
  'limit',
  'localtime',
  'localtimestamp',
  'match',
  'natural',
  'not',
  'notnull',
  'null',
  'numeric',
  'of',
  'offset',
  'on',
  'only',
  'or',
  'order',
  'out',
  'outer',
  'over',
  'overlaps',
  'partition',
  'placing',
  'precision',
  'primary',
  'query',
  'range',
  'real',
  'references',
  'returning',
  'right',
  'row',
  'rows',
  'select',
  'set',
  'session_user',
  'similar',
  'smallint',
  'some',
  'symmetric',
  'table',
  'temp',
  'temporary',
  'then',
  'ties',
  'to',
  'trailing',
  'true',
  'union',
  'unique',
  'update',
  'user',
  'using',
  'values',
  'varchar',
  'variadic',
  'verbose',
  'view',
  'when',
  'where',
  'window',
  'with',
  'without',
]);

export const sanitizeField = (field: string, removeSpacePlaceholders: boolean = false) => {
  let replaceString = /[^a-z0-9_]/g;
  if (removeSpacePlaceholders) {
    replaceString = /[^a-z]/g;
  }
  let result = field.toLowerCase().replaceAll('-', '_').replace(replaceString, '');
  result = result.replace(/^_+/, '');
  result = result.replace(/^[0-9]+/, '');
  if (RESERVED_KEYWORDS.has(result)) {
    result = `${result}_col`;
  }
  return result;
};

export const sanitizeFilename = (originalName: string): string => {
  const baseName = path.basename(originalName).trim();
  // Remove special characters
  let safeName = baseName.replace(/[^a-zA-Z0-9-_.]/g, '_');
  // Collapse multiple underscores
  safeName = safeName.replace(/_+/g, '_');
  return safeName;
};

export const buildDatedFileKey = (filename: string, date: Date = new Date()): string => {
  const safeName = sanitizeFilename(filename);
  const year = date.getUTCFullYear();
  const month = (date.getUTCMonth() + 1).toString().padStart(2, '0');

  // Millisecond precision: file_path is unique, so second-resolution keys made two uploads of
  // the same filename within one second collide as a 409. Uploads are issued in parallel.
  // ':' and '.' are replaced so the key stays a clean path segment on every storage backend.
  const formatted = date.toISOString().slice(0, -1).replace(/[:.]/g, '-');

  return `${year}/${month}/${formatted}_${safeName}`;
};

export const setupEnv = () => {
  if (isJest()) {
    // Tests have a custom environment
    return;
  }
  // Load local .env only outside tests
  config({ path: '.env', quiet: true });
};

export const getServerPort = (): number => {
  return Number(process.env.PORT) || 4001;
};

/**
 * Records fetched - and handed to the writer - per iteration of an Export's batch loop.
 */
export const getExportBatchSize = (): number => {
  return Number(process.env.EXPORT_BATCH_SIZE) || 5000;
};

/**
 * Maximum records an XLSX Export will produce. See docs/adr/0035.
 * XLSX is the only format whose writer cannot stream: a staging GPKG is built and then converted to XLSX in one pass,
 * so the whole workbook is held in memory at once: 300k = ~1.1 GB, 1M = ~2.7 GB
 * Queue concurrency is limited to 3 workers per pod, so 1M would OOM a 4 GB pod.
 */
export const getExportXlsxMaxRecords = (): number => {
  return Number(process.env.EXPORT_XLSX_MAX_RECORDS) || 300_000;
};

/**
 * How long POST /jobs waits for an Export's limit counts before enqueueing it unchecked. See docs/adr/0070.
 */
export const getExportLimitsCheckTimeoutMs = (): number => {
  return Number(process.env.EXPORT_LIMITS_CHECK_TIMEOUT_MS) || 5000;
};

/**
 * How long DELETE /me may take before it gives up and rolls back. See docs/adr/0097.
 */
export const getAccountDeletionTimeoutMs = (): number => {
  return Number(process.env.ACCOUNT_DELETION_TIMEOUT_MS) || 10000;
};

export const getJobLocalConcurrency = (): number => {
  return Number(process.env.JOB_LOCAL_CONCURRENCY) || 3;
};

export const getJobGroupConcurrency = (): number => {
  return Number(process.env.JOB_GROUP_CONCURRENCY) || 8;
};

/**
 * Maximum Aggregation Units any Run will report on - a Data Request or a Soil Index alike, since
 * the Units are resolved identically for both. One shared ceiling rather than one per queue: the
 * CREA index's cost does not scale with unit count, so there is nothing yet to tune apart
 * (ADR 0036). DATA_REQUESTS_MAX_UNITS is the deprecated former name, still honoured.
 */
export const getMaxAggregationUnits = (): number => {
  return Number(process.env['MAX_AGGREGATION_UNITS']) || Number(process.env['DATA_REQUESTS_MAX_UNITS']) || 2000;
};

/**
 * Most pixels of a Raster Filter a Run reads over its AOI's bounding box to make Aggregation Units
 * from it: the finest level under this is used (docs/adr/0086).
 */
export const getMaxRasterUnitPixels = (): number => {
  return Number(process.env['MAX_RASTER_UNIT_PIXELS']) || 250_000;
};

/**
 * Runs of the data-requests queue per node.
 */
export const getDataRequestsConcurrency = (): number => {
  return Number(process.env['DATA_REQUESTS_CONCURRENCY']) || 5;
};

/**
 * work_mem for the descriptive aggregation queries, per concurrent Run.
 */
export const getDataRequestsWorkMem = (): string => {
  return process.env['DATA_REQUESTS_WORK_MEM'] || '128MB';
};

/**
 * Runs of the soil-indexes queue per node.
 */
export const getSoilIndexesConcurrency = (): number => {
  return Number(process.env['SOIL_INDEXES_CONCURRENCY']) || 1;
};

/** Scores the mock `crea-index` generates per Run. Lowered by the test environment to keep the suites fast. */
export const getSoilIndexMockScores = (): number => {
  return Number(process.env['SOIL_INDEX_MOCK_SCORES']) || 50_000;
};

/** CSV the mock `crea-index` scores from instead of random points; undefined when unset or blank. */
export const getMockSoilIndexDataUrl = (): string | undefined => {
  return process.env['MOCK_SOIL_INDEX_DATA']?.trim() || undefined;
};

/**
 * Vertices a Soil Index tile may hold before it is drawn as grid cells instead (docs/adr/0043).
 * Fixed per Run when the Run is written, so changing it affects only later Runs.
 */
export const getTilesAggregationMaxVertices = (): number => {
  return Number(process.env['TILES_AGGREGATION_MAX_VERTICES']) || 1_000;
};

/** Vertices above which a Soil Index tile is rendered ahead of time rather than on request. */
export const getTilesPrerenderMinVertices = (): number => {
  return Number(process.env['TILES_PRERENDER_MIN_VERTICES']) || 20_000;
};

/** Most tiles pre-rendered for one Run; the rest are cut on request. */
export const getTilesPrerenderMaxTiles = (): number => {
  return Number(process.env['TILES_PRERENDER_MAX_TILES']) || 5_000;
};

/** Tile queries running at once per node, so map panning cannot exhaust the connection pool. */
export const getTilesConcurrency = (): number => {
  return Number(process.env['TILES_CONCURRENCY']) || 10;
};

/** First zoom at which a vector Filter Layer tile draws Features rather than cells (docs/adr/0090). */
export const getFilterTilesDetailZoom = (): number => {
  return Number(process.env['FILTER_TILES_DETAIL_ZOOM']) || 10;
};

/** `descriptive` size limit, in rows; exceeding it fails the Run (docs/adr/0040). */
export const getDataRequestsMaxCells = (): number => {
  return Number(process.env['DATA_REQUESTS_MAX_CELLS']) || 200_000;
};

/** Correlation limit on the points of all rows together; exceeding it fails the Run (docs/adr/0076). */
export const getDataRequestsMaxCorrelationPoints = (): number => {
  return Number(process.env['DATA_REQUESTS_MAX_CORRELATION_POINTS']) || 500_000;
};

/** Class Distribution size limit, in rows × (classes + 1); exceeding it fails the Run (docs/adr/0038). */
export const getDataRequestsMaxClassEntries = (): number => {
  return Number(process.env['DATA_REQUESTS_MAX_CLASS_ENTRIES']) || 1_000_000;
};

/**
 * Statement timeout for the aggregation queries. Deliberately far above the 60s used on
 * request paths - this is a batch job, not a request - and far below pg-boss's 24h job
 * expiry so a stuck query fails the job rather than occupying a worker for a day.
 */
export const getDataRequestsStatementTimeoutMs = (): number => {
  return Number(process.env['DATA_REQUESTS_STATEMENT_TIMEOUT_MS']) || 30 * 60 * 1000;
};

/**
 * How long a reply of ENTITLEMENTS_ENDPOINT is cached per token (see docs/adr/0062). 0 or less turns
 * the cache off, so it is kept rather than replaced by the default as `|| default` would do.
 */
export const getEntitlementsCacheTtlMs = (): number => {
  const ttl = Number(process.env['ENTITLEMENTS_CACHE_TTL_MS'] || NaN);
  return Number.isFinite(ttl) ? ttl : 30 * 60_000;
};

export const getLoopbackUrl = (): string => {
  return process.env.LOOPBACK_URL || `http://localhost:${getServerPort()}`;
};

export const getRawTableName = (fileId: string): string => {
  return `file_${sanitizeField(fileId)}_raw`;
};

/** Where a long File is staged as it is, before file-to-db pivots it into the raw table (docs/adr/0081). */
export const getLongTableName = (fileId: string): string => {
  return `file_${sanitizeField(fileId)}_long`;
};

/**
 * The Reference values file-to-db sampled from maps for a File's rows (docs/adr/0093). Lives as long
 * as the raw table: created again by every file-to-db run, dropped wherever the raw table is.
 */
export const getReferenceTableName = (fileId: string): string => {
  return `file_${sanitizeField(fileId)}_ref`;
};

const INTERNAL_REQUEST_TOKEN_EXPIRATION_SECONDS = 5 * 60;

// The only token signed with SELF_SIGNING_SECRET itself, so it takes no payload: any other kind
// gets a key of its own (docs/adr/0080). Signed per call, so a short expiry is enough.
export const signInternalRequestToken = (): string => {
  assert(process.env.SELF_SIGNING_SECRET, 'Self-signing secret is not defined');
  return jwt.sign(INTERNAL_REQUEST_TOKEN_PAYLOAD, process.env.SELF_SIGNING_SECRET, {
    algorithm: 'HS256',
    keyid: TokenScopes.INTERNAL_REQUEST,
    expiresIn: INTERNAL_REQUEST_TOKEN_EXPIRATION_SECONDS,
  });
};

export const replaceExtension = (filePath: string, newExt: string): string => {
  const parsed = path.parse(filePath);
  // path.format ignores `ext` if `base` is present, so remove base
  return path.format({ ...parsed, base: undefined, ext: newExt.startsWith('.') ? newExt : `.${newExt}` });
};

// For dates/depths: treat null as "no data in this geometry" - skip it when a value exists,
// return null only when both sides have no data (matches SQL MIN/MAX aggregate behaviour).
export const mergeMin = (a: string | null, b: string | null): string | null => {
  if (a === null) return b;
  if (b === null) return a;
  return a < b ? a : b;
};
// Partial dates (CONTEXT.md): the max is the one whose period ends last, so each is compared padded to its
// last possible day — `2015` as `2015-99-99`, which beats `2015-06-01`. Text order already gives the min.
export const mergeMax = (a: string | null, b: string | null): string | null => {
  if (a === null) return b;
  if (b === null) return a;
  return a.padEnd(10, '-99-99') >= b.padEnd(10, '-99-99') ? a : b;
};

/**
 * Rounds to 3 decimals, dropping the digits that only cost bytes once a float is
 * serialised into JSON. Via Number() rather than toFixed() so the result stays a number
 * and trailing zeros do not come back ("5.500"); null and undefined pass through so
 * callers can round a nullable statistic without branching.
 */
export function round3<T extends number | null | undefined>(value: T): T {
  return (value === null || value === undefined ? value : Number(value.toFixed(3))) as T;
}
