import { createHash } from 'node:crypto';
import { validate as uuidValidate } from 'uuid';
import { createCursor, decodeCursor, encodeCursor } from '../utils/cursor';
import { valid } from 'geojson-validation';
import { StatusCodes } from 'http-status-codes';
import { latLngToCell } from 'h3-js';
import { Polygon, MultiPolygon } from 'geojson';
import SoilDataStorage from '../data-layer/SoilDataStorage';
import {
  DataFilterDTO,
  FilterCriteria,
  FilteredDatasetSummary,
  FilteredDataset,
  FilteredData,
  FilterLayer,
  VectorFilterLayer,
  DataFilter,
  DepthRange,
} from '../interfaces/DatasetFilter';
import type { EntityManager } from 'typeorm';
import { RequestData } from '../interfaces/RequestData';
import { ErrorResponse } from '../utils/error';
import { mergeMin, mergeMax } from '../utils/utils';
import DataFilterEntity from '../entities/DataFilter';
import DataFilterUserGeometryEntity from '../entities/DataFilterUserGeometry';
import { DataAvailabilityIndex } from '../interfaces/Dai';
import { bboxAreaM2 } from '../utils/geometry';
import { timed } from '../utils/logger';
import { CACHE_TTL_SPATIAL_MS, cachedCompute } from '../utils/query-cache';
import { DaiPointRow, getDaiPointDataPrecomputed, isPrecomputableDaiParameters } from '../data-layer/DaiStats';
import { GISDataType } from '../types/data';
import { getEntityManager } from '../utils/data-source';
import { vectorLayerId } from '../utils/filterLayers';
import { listedDatasetStatuses, subjectOf } from '../utils/auth';
import {
  depthRangeSetSummary,
  getActiveDepthRangeSet,
  getDepthRangeSet,
  getFilterDepthRangeSet,
  labelDepthRangeSet,
  rangesOf,
} from '../utils/standardDepthRange';

const sds = new SoilDataStorage();

const depthRangeKey = (range: DepthRange | null): string | null => (range === null ? null : `${range.min_depth}-${range.max_depth ?? ''}`);

const sortedUnique = <T extends string | number | null>(values: T[]): T[] =>
  [...new Set(values)].sort((a, b) => {
    if (a === b) return 0;
    if (a === null) return -1;
    if (b === null) return 1;
    return a < b ? -1 : 1;
  });

// Canonical content identity of a filter (ADR 0007): the sorted set of canonical
// user_geometry ids plus normalized parameters, serialized with a fixed key order.
// List criteria compare as sets (contents sorted and deduped), but an EMPTY list is
// not collapsed into an absent key: `data_types: []` matches nothing in filterVector
// while an absent data_types is unconstrained. Explicit nulls are likewise preserved:
// `min_depth: null` matches layers WITHOUT a recorded depth, whereas an absent
// min_depth is unconstrained (see the scalar handling in SoilDataStorage).
export const computeFilterHash = (userGeometryIds: string[], parameters: FilterCriteria, namespace?: string): string => {
  const normalized: Record<string, unknown> = {};
  for (const key of ['data_types', 'licenses', 'horizons', 'soil_properties'] as const) {
    const values = parameters[key];
    if (values !== undefined) normalized[key] = sortedUnique(values as (string | null)[]);
  }
  for (const key of ['min_sampling_date', 'max_sampling_date', 'min_depth', 'max_depth', 'visibility'] as const) {
    if (parameters[key] !== undefined) normalized[key] = parameters[key];
  }
  if (parameters.raster_filters !== undefined) {
    const rasterFilters: Record<string, number[]> = {};
    for (const table of Object.keys(parameters.raster_filters).sort()) {
      rasterFilters[table] = sortedUnique(parameters.raster_filters[table] ?? []);
    }
    normalized['raster_filters'] = rasterFilters;
  }
  // Only with depth_ranges, so every hash from before them is unchanged. The set is part of the identity: the
  // same ranges under two sets are two Filters, each keeping its own set (ADR 0096).
  if (parameters.depth_ranges !== undefined) {
    normalized['depth_ranges'] = sortedUnique(parameters.depth_ranges.map(depthRangeKey));
    normalized['depth_range_set_id'] = parameters.depth_range_set_id;
  }
  // `namespace` is appended last and only when present, so the serialized payload — and
  // therefore every hash produced by the two-argument callers — is byte-identical to
  // before it existed. A namespaced hash is deliberately unreachable from
  // POST /data-filters: that is what keeps a Derived Filter from ever colliding with a
  // user's own submission of the same geometries and criteria (see docs/adr/0020).
  const payload: Record<string, unknown> = { geometry_ids: sortedUnique(userGeometryIds), parameters: normalized };
  if (namespace !== undefined) {
    payload['namespace'] = namespace;
  }
  return createHash('sha256').update(JSON.stringify(payload)).digest('hex');
};

/**
 * Checks a Filter's `depth_ranges` against their Depth Range Set and stamps the set's id: the active set's when
 * none is given. Both write paths call it before hashing. Filters are never updated and sets never change, so a
 * Filter that passes here still matches its set on every read, and reads don't check again (ADR 0096).
 */
export const resolveDepthRanges = async (em: EntityManager, parameters: FilterCriteria): Promise<FilterCriteria> => {
  const { depth_ranges: ranges, depth_range_set_id: setId } = parameters;
  if (ranges === undefined) {
    if (setId !== undefined) {
      throw new ErrorResponse('depth_range_set_id comes only with depth_ranges', StatusCodes.BAD_REQUEST);
    }
    return parameters;
  }
  // A null bound is a criterion too (Layers with no recorded depth), so only absent bounds may go with ranges
  if (parameters.min_depth !== undefined || parameters.max_depth !== undefined) {
    throw new ErrorResponse('depth_ranges cannot be combined with min_depth or max_depth', StatusCodes.BAD_REQUEST);
  }
  if (ranges.length === 0) {
    throw new ErrorResponse('depth_ranges must name at least one range', StatusCodes.BAD_REQUEST);
  }
  const set = setId === undefined ? await getActiveDepthRangeSet(em) : await getDepthRangeSet(em, setId);
  if (!set) {
    throw new ErrorResponse(`Depth Range Set ${setId} does not exist`, StatusCodes.BAD_REQUEST);
  }
  const ofSet = new Set(rangesOf(set.edges).map(({ start, end }) => depthRangeKey({ min_depth: start, max_depth: end })));
  const unknown = ranges.filter(range => range !== null && !ofSet.has(depthRangeKey(range)));
  if (unknown.length > 0) {
    throw new ErrorResponse(
      `depth_ranges ${unknown.map(depthRangeKey).join(', ')} are not ranges of Depth Range Set ${set.id} (edges ${set.edges.join(', ')})`,
      StatusCodes.BAD_REQUEST,
    );
  }
  return { ...parameters, depth_range_set_id: set.id };
};

/** Where a Derived Filter's UserGeometries came from: a File's geometries, or a Raster Filter's pixel values (docs/adr/0086). */
export type DerivedFilterSource = { fileId: string } | { rasterFilterId: string };

/**
 * Namespace applied to a Derived Filter's content identity. One per kind of source, so a File and a
 * Raster Filter that happen to share an id can never share a Derived Filter.
 */
export const derivedFilterNamespace = (source: DerivedFilterSource): string =>
  'fileId' in source ? `source_file:${source.fileId}` : `source_raster_filter:${source.rasterFilterId}`;

/** The key the stored `filter` jsonb names its source with, in place of geometries. */
const derivedFilterSourceKey = (source: DerivedFilterSource): Record<string, string> =>
  'fileId' in source ? { source_file_id: source.fileId } : { source_raster_filter_id: source.rasterFilterId };

export default class FilterService {
  insertUserGeometry = async (requestData: RequestData, geometry: Polygon | MultiPolygon): Promise<{ id: string; area: number }> => {
    const schema = process.env.POSTGRES_SCHEMA;
    const geomJson = JSON.stringify(geometry);
    // The geometry is canonicalised with ST_MakeValid exactly once, here, before it
    // is hashed and stored. ST_MakeValid is not byte-idempotent (re-applying it can
    // change the byte representation and therefore geom_hash), so a stored row must
    // never be rewritten: on a dedup hit we DO NOTHING and return the existing row
    // as is. Do not "simplify" this to ON CONFLICT DO UPDATE — repeated submissions
    // of the same geometry would then drift the row's hash and eventually collide
    // with the duplicate row created in the meantime (unique violation on geom_hash).
    // The fallback SELECT's hash expression must mirror the generated geom_hash
    // column in the user_geometries migration.
    const query = `
      WITH input AS (
        SELECT ST_MakeValid(ST_GeomFromGeoJSON($1), 'method=structure') AS geom
      ), inserted AS (
        INSERT INTO ${schema}.user_geometries (geom)
        SELECT geom FROM input
        ON CONFLICT (geom_hash) DO NOTHING
        RETURNING id, area
      )
      SELECT id, area FROM inserted
      UNION ALL
      SELECT ug.id, ug.area
      FROM ${schema}.user_geometries ug, input
      WHERE ug.geom_hash = encode(sha256(input.geom::TEXT::BYTEA), 'hex')
      LIMIT 1`;
    // The insert can conflict with a row committed after this statement's snapshot,
    // which the fallback SELECT then cannot see; a second attempt takes a fresh
    // snapshot and finds it.
    for (let attempt = 0; attempt < 2; attempt++) {
      const rows: { id: string; area: number }[] = await requestData.entityManager.query(query, [geomJson]);
      const [row] = rows;
      if (row) return { id: row.id, area: Number(row.area) };
    }
    throw new ErrorResponse('Failed to store filtering geometry', StatusCodes.INTERNAL_SERVER_ERROR);
  };

  createFilter = async (requestData: RequestData, filter: DataFilterDTO): Promise<DataFilterEntity> => {
    // Validate geometries in the payload
    for (const geometry of filter.geometries) {
      if (!['Polygon', 'MultiPolygon'].includes(geometry.type)) {
        throw new ErrorResponse(
          `Unsupported filtering geometry type: ${geometry.type} (allowed: Polygon, MultiPolygon)`,
          StatusCodes.BAD_REQUEST,
        );
      }
      if (!valid(geometry)) {
        throw new ErrorResponse(`Invalid geometry provided for filtering: ${JSON.stringify(geometry)}`, StatusCodes.BAD_REQUEST);
      }
    }
    // Before any geometry is stored, so a bad range fails the request with nothing written. The stored DTO keeps
    // the stamped set id, which is what every read uses.
    filter = { ...filter, parameters: await resolveDepthRanges(requestData.entityManager, filter.parameters) };

    // Geometries are stored (and deduplicated) before the filter row so the filter's
    // identity can be computed over their canonical ids. A filter's geometries are a
    // set: payload geometries that canonicalise to the same stored row collapse to one.
    // Inserted sequentially due to one transactional connection only (internal query queing deprecated in pg@9.0).
    const insertedGeometryIds: string[] = [];
    for (const geometry of filter.geometries) {
      insertedGeometryIds.push((await this.insertUserGeometry(requestData, geometry)).id);
    }
    const geometryIds = [...new Set(insertedGeometryIds)];

    const owner = subjectOf(requestData) ?? null;
    const filterHash = computeFilterHash(geometryIds, filter.parameters);
    const schema = process.env.POSTGRES_SCHEMA;
    // Upsert on canonical content identity: resubmitting an equivalent filter returns
    // the existing row (with its originally submitted raw DTO, which may differ
    // byte-wise from the current submission). Unlike user_geometries — where DO NOTHING
    // is mandatory because geom_hash derives from stored bytes — DO UPDATE is safe here:
    // filter_hash is computed from canonical inputs and cannot drift. Bumping updated_at
    // gives it "last used" semantics, so an age-based cleanup of non-persistent filters
    // must reap on updated_at, never created_at. See ADR 0007.
    const rows: DataFilterEntity[] = await requestData.entityManager.query(
      `INSERT INTO ${schema}.data_filters (filter, filter_hash, owner)
       VALUES ($1::jsonb, $2, $3)
       ON CONFLICT ("owner", "filter_hash") WHERE deleted_at IS NULL AND filter_hash IS NOT NULL
       DO UPDATE SET updated_at = now()
       RETURNING id, created_at, updated_at, deleted_at, filter, persistent, name`,
      [JSON.stringify(filter), filterHash, owner],
    );
    const savedFilter = rows[0]!;

    for (const user_geometry_id of geometryIds) {
      await requestData.entityManager
        .createQueryBuilder()
        .insert()
        .into(DataFilterUserGeometryEntity)
        .values({ data_filter_id: savedFilter.id, user_geometry_id })
        .orIgnore()
        .execute();
    }

    return savedFilter;
  };

  /**
   * Creates a Derived Filter: a Filter whose UserGeometries come from a source file or
   * Raster Filter rather than a client submission, carrying a copy of the originating
   * Filter's criteria. Its Aggregation Units are simply its UserGeometries, which is what
   * lets GET /data-filters/{id}/geometries serve every case alike.
   *
   * Two deliberate departures from createFilter, both load-bearing (docs/adr/0020):
   *  - the stored `filter` jsonb holds NO geometries, only `source_file_id` or
   *    `source_raster_filter_id`. The junction already holds them and inlining them
   *    would make the row huge.
   *  - the hash is namespaced by the source, so this row can never be handed back
   *    to a user who later POSTs the same geometries and criteria — which would give
   *    them a Filter whose `geometries` is empty and make the AOI vanish from the UI.
   *    Re-running the same job stays idempotent because the namespaced hash still
   *    deduplicates against itself.
   */
  createDerivedFilter = async (
    requestData: RequestData,
    input: { geometryIds: string[]; parameters: FilterCriteria; source: DerivedFilterSource; name?: string },
  ): Promise<DataFilterEntity> => {
    const { geometryIds, source, name } = input;
    // Checked again although copied from a stored Filter: this is the other way into data_filters (ADR 0096)
    const parameters = await resolveDepthRanges(requestData.entityManager, input.parameters);
    const owner = subjectOf(requestData) ?? null;
    const filterHash = computeFilterHash(geometryIds, parameters, derivedFilterNamespace(source));
    const schema = process.env.POSTGRES_SCHEMA;

    const rows: DataFilterEntity[] = await requestData.entityManager.query(
      `INSERT INTO ${schema}.data_filters (filter, filter_hash, owner, name)
       VALUES ($1::jsonb, $2, $3, $4)
       ON CONFLICT ("owner", "filter_hash") WHERE deleted_at IS NULL AND filter_hash IS NOT NULL
       DO UPDATE SET updated_at = now()
       RETURNING id, created_at, updated_at, deleted_at, filter, persistent, name`,
      [JSON.stringify({ geometries: [], parameters, ...derivedFilterSourceKey(source) }), filterHash, owner, name ?? null],
    );
    const savedFilter = rows[0]!;

    // Sequential, not Promise.all: see the equivalent note in createFilter above - these
    // writes share the request's one transactional connection.
    for (const user_geometry_id of geometryIds) {
      await requestData.entityManager
        .createQueryBuilder()
        .insert()
        .into(DataFilterUserGeometryEntity)
        .values({ data_filter_id: savedFilter.id, user_geometry_id })
        .orIgnore()
        .execute();
    }

    return savedFilter;
  };

  /**
   * A Filter's UserGeometries as GeoJSON, paginated.
   *
   * Returns the canonical stored geometry, which may differ byte-wise from what was
   * submitted, and never the user_geometry_subdivisions pieces — those would leak
   * internal subdivision edges into the response.
   */
  getFilterGeometries = async (
    requestData: RequestData,
    filterId: string,
    limit: number,
    cursor?: string,
  ): Promise<{
    total: number;
    features: { id: string; geometry: Polygon | MultiPolygon; area_m2: number | null }[];
    nextCursor: string | null;
  }> => {
    await this.getDataFilterEntityById(requestData, filterId);
    const schema = process.env.POSTGRES_SCHEMA;

    const [{ total }] = await requestData.entityManager.query(
      `SELECT COUNT(*)::int AS total
       FROM ${schema}.data_filter_user_geometries dfug
       WHERE dfug.data_filter_id = $1`,
      [filterId],
    );

    // Keyset pagination on ug.id. The id is unique and the sole sort key, so it is a
    // complete cursor on its own — no tie-break column is needed, and a geometry added to
    // the filter mid-walk cannot shift a later page the way OFFSET would.
    const params: any[] = [filterId];
    let keysetClause = '';
    if (cursor !== undefined) {
      const { id } = decodeCursor(cursor);
      if (typeof id !== 'string' || !uuidValidate(id)) {
        // Without this the malformed value reaches the ::uuid cast and surfaces as a 500.
        throw new ErrorResponse('Cursor does not carry a valid geometry id', StatusCodes.BAD_REQUEST);
      }
      params.push(id);
      keysetClause = `AND ug.id > $${params.length}::uuid`;
    }
    // One extra row decides whether a further page exists, without a second query.
    params.push(limit + 1);

    const rows = await requestData.entityManager.query(
      `SELECT ug.id, ST_AsGeoJSON(ug.geom)::json AS geometry, ug.area
       FROM ${schema}.data_filter_user_geometries dfug
       INNER JOIN ${schema}.user_geometries ug ON ug.id = dfug.user_geometry_id
       WHERE dfug.data_filter_id = $1
         ${keysetClause}
       ORDER BY ug.id
       LIMIT $${params.length}`,
      params,
    );

    const hasMore = rows.length > limit;
    const page = hasMore ? rows.slice(0, limit) : rows;
    const lastId = page.length > 0 ? page[page.length - 1].id : null;

    return {
      total,
      nextCursor: hasMore && lastId ? encodeCursor(createCursor(lastId)) : null,
      features: page.map((row: any) => ({
        id: row.id,
        geometry: row.geometry,
        area_m2: row.area !== null ? Number(row.area) : null,
      })),
    };
  };

  getFilters = async (requestData: RequestData): Promise<DataFilterEntity[]> => {
    // Rows from before docs/adr/0085 hold the raw `sub` and are not listed.
    const owner = subjectOf(requestData);
    if (!owner) {
      throw new ErrorResponse('Cannot retrieve filters for unauthenticated user', StatusCodes.UNAUTHORIZED);
    }
    const repo = requestData.entityManager.getRepository(DataFilterEntity);
    return await repo.findBy({ owner });
  };

  getDataFilterEntityById = async (requestData: RequestData, filterId: string): Promise<DataFilterEntity> => {
    const repo = requestData.entityManager.getRepository(DataFilterEntity);
    const storedFilter = await repo.findOneBy({ id: filterId });
    if (!storedFilter) {
      throw new ErrorResponse(`Filter ${filterId} not found`, StatusCodes.NOT_FOUND);
    }
    return storedFilter;
  };

  getFilterById = async (requestData: RequestData, filterId: string): Promise<DataFilter> => {
    const schema = process.env.POSTGRES_SCHEMA;
    const result = await requestData.entityManager.query(
      `SELECT
        df.filter->'parameters' AS parameters,
        COALESCE(ARRAY_AGG(dfug.user_geometry_id) FILTER (WHERE dfug.user_geometry_id IS NOT NULL), '{}') AS geometry_ids,
        COALESCE(SUM(ug.area), 0) AS area
      FROM ${schema}.data_filters df
      LEFT JOIN ${schema}.data_filter_user_geometries dfug ON dfug.data_filter_id = df.id
      LEFT JOIN ${schema}.user_geometries ug ON ug.id = dfug.user_geometry_id
      WHERE df.id = $1 AND df.deleted_at IS NULL
      GROUP BY df.id, df.filter`,
      [filterId],
    );
    if (!result.length) {
      throw new ErrorResponse(`Filter ${filterId} not found`, StatusCodes.NOT_FOUND);
    }
    const parameters: FilterCriteria = result[0].parameters;
    return {
      geometryIds: result[0].geometry_ids,
      parameters,
      area: Number(result[0].area),
      // Once per request: every consumer works out ranges under the Filter's own set, the active one without
      // depth_ranges (ADR 0096)
      depthRangeSet:
        (await getFilterDepthRangeSet(requestData.entityManager, parameters)) ?? (await getActiveDepthRangeSet(requestData.entityManager)),
    };
  };

  getCoverage = async (requestData: RequestData, filterId: string, geometryOnly: boolean): Promise<FilteredData> => {
    const filter = await timed('coverage.getFilterById', () => this.getFilterById(requestData, filterId), { filterId });
    const effectiveFilter = geometryOnly ? { ...filter, parameters: {} } : filter;
    // LOADED Datasets too for an admin, to review them before they're published
    const statuses = listedDatasetStatuses(requestData.token);
    // These 3 long-running reads borrow connections from the pool's default manager
    // instead of the request's single transactional entityManager, so they run concurrently.
    const pooledEntityManager = await getEntityManager();
    const [vectorDatasets, rasterDatasets, rasterCoverage] = await Promise.all([
      timed('coverage.filterVector', () => sds.filterVector(pooledEntityManager, effectiveFilter, requestData.signal, statuses), {
        filterId,
      }),
      timed('coverage.filterRaster', () => sds.filterRaster(pooledEntityManager, effectiveFilter, requestData.signal, statuses), {
        filterId,
      }),
      timed('coverage.getRasterCoverage', () => sds.getRasterCoverage(pooledEntityManager, effectiveFilter, requestData.signal), {
        filterId,
      }),
    ]);
    const datasets = mergeDatasetSummaries([vectorDatasets, rasterDatasets]);
    const depthRangeSet = await labelDepthRangeSet(requestData.entityManager, filter);
    return { datasets, raster_filters: rasterCoverage, depth_range_set: depthRangeSetSummary(depthRangeSet) };
  };

  // See getCoverage: same borrowed-connection + cancel-on-disconnect pattern.
  getDatasets = async (requestData: RequestData, filterId: string): Promise<FilteredDataset[]> => {
    const filter = await this.getFilterById(requestData, filterId);
    // As in getCoverage: LOADED Datasets too for an admin
    const statuses = listedDatasetStatuses(requestData.token);
    const pooledEntityManager = await getEntityManager();
    const [vectorDatasets, rasterDatasets] = await Promise.all([
      sds.filterVectorDatasets(pooledEntityManager, filter, requestData.signal, statuses),
      sds.filterRaster(pooledEntityManager, filter, requestData.signal, statuses).then(results =>
        results.map(({ id, name, data_type, visibility, allow_access_requests, status }) => ({
          id,
          name,
          data_type,
          visibility,
          allow_access_requests,
          status,
        })),
      ),
    ]);
    return [...vectorDatasets, ...rasterDatasets];
  };

  /** The Filter Layers of the filter: one per vector Dataset, Soil Property and procedure, then one per matching Raster Layer. */
  getLayers = async (requestData: RequestData, filterId: string): Promise<FilterLayer[]> => {
    const filter = await this.getFilterById(requestData, filterId);
    // As in getCoverage: LOADED Datasets too for an admin
    const statuses = listedDatasetStatuses(requestData.token);
    const pooledEntityManager = await getEntityManager();
    const [vectorRows, rasterLayers] = await Promise.all([
      sds.filterVectorLayers(pooledEntityManager, filter, requestData.signal, statuses),
      sds.filterRasterLayers(pooledEntityManager, filter, requestData.signal, statuses),
    ]);
    const vectorLayers: VectorFilterLayer[] = vectorRows
      .map(row => ({ id: vectorLayerId(row.dataset_id, row.soil_property, row.procedure), ...row }))
      .sort(
        (a, b) =>
          a.dataset_name.localeCompare(b.dataset_name) ||
          a.soil_property.localeCompare(b.soil_property) ||
          (a.procedure ?? '').localeCompare(b.procedure ?? ''),
      );
    return [...vectorLayers, ...rasterLayers];
  };

  // Cached at the service boundary rather than the query layer: the entry
  // caches the H3 binning on top of the query, and the manual key is complete
  // because a Filter's content is immutable per id (deduplicated by content
  // identity, see docs/adr/0007) and /dai is not entitlement-gated. Since the
  // DAI SQL binds stable inputs (persistent geometry ids + bbox, ADR 0010) a
  // query-layer cache would hit too — this one just short-circuits earlier.
  getDai = async (
    requestData: RequestData,
    bbox: [number, number, number, number],
    resolution: number,
    filterId: string,
  ): Promise<DataAvailabilityIndex> => {
    return cachedCompute(`dai:${filterId}:${bbox.join(',')}:${resolution}`, CACHE_TTL_SPATIAL_MS, () =>
      this.computeDai(requestData, bbox, resolution, filterId),
    );
  };

  private computeDai = async (
    requestData: RequestData,
    bbox: [number, number, number, number],
    resolution: number,
    filterId: string,
  ): Promise<DataAvailabilityIndex> => {
    const filter = await this.getFilterById(requestData, filterId);
    const { geometryIds, parameters } = filter;

    // Raster datasets do not concur to DAI calculation
    const uniqueDataTypes = new Set(parameters.data_types ?? []);
    if (uniqueDataTypes.size === 1 && uniqueDataTypes.has(GISDataType.RASTER)) {
      return { resolution, min: 0, max: 0, cells: {} };
    }

    // The AOI (filter geometries ∩ viewport) is resolved in-DB from the
    // persistent subdivisions — no geometry is loaded, clipped, or written
    // back here (ADR 0010). Its exact area therefore never materialises; it
    // only selects the raster overview resolution, so an upper bound suffices:
    // min(viewport, filter) is exact whenever one contains the other.
    const viewportAreaM2 = bboxAreaM2(bbox);
    const area = geometryIds.length > 0 ? Math.min(viewportAreaM2, filter.area) : viewportAreaM2;

    let rows: DaiPointRow[];
    if (isPrecomputableDaiParameters(parameters)) {
      // Viewports without count-affecting criteria read the ingestion-time
      // feature_dai_stats rows: a GiST point lookup instead of the per-feature
      // LATERAL aggregation. Raster filters are applied in there as a vector
      // mask on the AOI.
      rows = await timed('dai.precomputed', () =>
        getDaiPointDataPrecomputed(requestData.entityManager, geometryIds, bbox, parameters, area),
      );
    } else {
      rows = await timed('dai.live', () => sds.getDaiPointData(requestData.entityManager, { ...filter, area }, bbox));
    }

    return binDaiCells(rows, resolution);
  };
}

/** Sums each point's DAI score into its H3 cell. */
export const binDaiCells = (rows: DaiPointRow[], resolution: number): DataAvailabilityIndex => {
  const cells: Record<string, number> = {};
  for (const row of rows) {
    const cellId = latLngToCell(row.lat, row.lon, resolution);
    const score = row.num_soil_properties + row.num_props_below_30 + row.num_dated_layers + row.num_distinct_years;
    cells[cellId] = (cells[cellId] ?? 0) + score;
  }

  // A loop, not Math.min(...values): spreading a World viewport's cells overflows the stack.
  let min = Infinity;
  let max = -Infinity;
  for (const value of Object.values(cells)) {
    if (value < min) min = value;
    if (value > max) max = value;
  }
  if (min === Infinity) return { resolution, min: 0, max: 0, cells: {} };
  return { resolution, min, max, cells };
};

/** Both lists of ranges as one: null first, then by depth, without repeats. */
const mergeDepthRanges = (a: (DepthRange | null)[], b: (DepthRange | null)[]): (DepthRange | null)[] => {
  const byKey = new Map([...a, ...b].map(range => [depthRangeKey(range), range]));
  return [...byKey.values()].sort((x, y) => (x === null ? -1 : y === null ? 1 : x.min_depth - y.min_depth));
};

export const mergeDatasetSummaries = (batches: FilteredDatasetSummary[][]): FilteredDatasetSummary[] => {
  const acc = new Map<string, FilteredDatasetSummary>();
  for (const batch of batches) {
    for (const ds of batch) {
      const existing = acc.get(ds.id);
      if (!existing) {
        acc.set(ds.id, {
          ...ds,
          licenses: [...(ds.licenses ?? [])],
          soil_properties: [...(ds.soil_properties ?? [])],
          depth_ranges: [...(ds.depth_ranges ?? [])],
        });
        continue;
      }
      existing.depth_ranges = mergeDepthRanges(existing.depth_ranges ?? [], ds.depth_ranges ?? []);
      existing.dataset_layer_count = (existing.dataset_layer_count ?? 0) + (ds.dataset_layer_count ?? 0);
      existing.raster_layer_count = (existing.raster_layer_count ?? 0) + (ds.raster_layer_count ?? 0);
      existing.licenses = [...new Set([...(existing.licenses ?? []), ...(ds.licenses ?? [])])];
      existing.soil_properties = [...new Set([...(existing.soil_properties ?? []), ...(ds.soil_properties ?? [])])];
      existing.min_sampling_date = mergeMin(existing.min_sampling_date ?? null, ds.min_sampling_date ?? null);
      existing.max_sampling_date = mergeMax(existing.max_sampling_date ?? null, ds.max_sampling_date ?? null);
      existing.min_depth =
        existing.min_depth === null || ds.min_depth === null ? null : Math.min(existing.min_depth ?? Infinity, ds.min_depth ?? Infinity);
      existing.max_depth =
        existing.max_depth === null || ds.max_depth === null ? null : Math.max(existing.max_depth ?? -Infinity, ds.max_depth ?? -Infinity);
    }
  }
  return Array.from(acc.values());
};
