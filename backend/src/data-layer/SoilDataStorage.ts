import { Polygon, MultiPolygon } from 'geojson';
import { StatusCodes } from 'http-status-codes';
import { validate as isUuid } from 'uuid';
import { EntityManager } from 'typeorm';
import { createCursor, decodeCursor, encodeCursor } from '../utils/cursor';
import { Cursor, RasterCursor } from '../interfaces/Cursor';
import { ErrorResponse } from '../utils/error';
import { selectOverviewTable } from '../utils/raster';
import { Capability } from '../types/enums';
import {
  FilteredDatasetSummary,
  VectorFilterLayerRow,
  FilteredDataset,
  FilterCriteria,
  FilteredRasterLayer,
  RasterFilterLayer,
  DataFilter,
  DepthRange,
} from '../interfaces/DatasetFilter';
import { SoilDataSample } from '../interfaces/SoilDataSample';
import assert from 'assert';
import { EnabledRasterFilterTable } from '../interfaces/RasterFilter';
import { getEnabledRasterFilterTables } from './EnabledRasterFilters';
import { RequestData } from '../interfaces/RequestData';
import EntitlementService from '../services/EntitlementService';
import RasterLayerAssetEntity from '../entities/RasterLayerAsset';
import { RasterLayerAssetFile } from '../interfaces/RasterLayer';
import { GISDataType, IngestionStatus } from '../types/data';
import { getVectorMaskCtes, renderCtes, type CteDef } from './FilteringMasks';
import { readRasterPixels, type LocatedPixel } from './RasterPixels';
import { viewportAoiParams, viewportAoiSql } from './ViewportAoi';
import { timed } from '../utils/logger';
import { CACHE_TTL_SPATIAL_MS, cachedQuery } from '../utils/query-cache';
import { runCancelableQuery } from '../utils/cancelable-query';
import { classLabel } from '../utils/soilPropertyClasses';
import { existingDatasets } from '../utils/slugs';
import { distinctSorted } from './Buckets';
import {
  depthRangesFromStarts,
  depthRangeStartingAt,
  effectiveDepthRangeCaseSql,
  effectiveDepthRangeStartTextSql,
  filterDepthRangeSql,
  labelDepthRangeSet,
  parseDepthRangeStarts,
  type DepthRangeSet,
} from '../utils/standardDepthRange';

const SET_LOCAL_WORK_MEM_SQL = "SET LOCAL work_mem = '512MB';";
const entitlementService = new EntitlementService();

export default class SoilDataStorage {
  /**
   * The vector Datasets with data matching the filter, summarised: a filter's coverage. `statuses` are
   * the Ingestion Statuses included (listedDatasetStatuses), PUBLISHED alone unless given.
   */
  filterVector = async (
    entityManager: EntityManager,
    filter: DataFilter,
    signal?: AbortSignal,
    statuses: IngestionStatus[] = [IngestionStatus.PUBLISHED],
  ): Promise<FilteredDatasetSummary[]> => {
    if (!mayMatchDatasetLayers(filter)) {
      return [];
    }
    const { edges } = await labelDepthRangeSet(entityManager, filter);
    // soil_properties may repeat slugs across layers; the mapper dedupes client-side.
    const { ctes, from, params } = await matchingDatasetLayersSql(
      entityManager,
      filter,
      statuses,
      effective => `SUM(pl.feature_layer_count) AS dataset_layer_count,
          ${layerBoundsSql(effective)},
          STRING_AGG(DISTINCT layer.horizon, ',') AS horizons,
          STRING_AGG(DISTINCT array_to_string(pl.prop_slugs, ','), ',') AS soil_properties,
          STRING_AGG(DISTINCT ${effectiveDepthRangeStartTextSql('layer', 'ds', edges)}, ',') AS depth_range_starts`,
    );

    const sql = `
      ${ctes}
      SELECT
        base_agg.dataset_id,
        ds.gis_datatype,
        ds.name AS dataset_name,
        ds.slug AS dataset_slug,
        ds.visibility,
        ds.allow_access_requests,
        ds.status,
        -- Recorded licences plus the Dataset's when some matched Layer has none; the mapper dedupes.
        array_to_string(
          ARRAY_AGG(license.slug) FILTER (WHERE license.slug IS NOT NULL)
            || CASE WHEN BOOL_OR(base_agg.license IS NULL) THEN ds.licenses END,
          ','
        ) AS licenses,
        SUM(base_agg.dataset_layer_count) AS dataset_layer_count,
        ${ROLLED_UP_BOUNDS_SQL},
        STRING_AGG(DISTINCT base_agg.horizons, ',') AS horizons,
        STRING_AGG(DISTINCT soil_properties, ',') AS soil_properties,
        STRING_AGG(DISTINCT base_agg.depth_range_starts, ',') AS depth_range_starts
      ${from}
      GROUP BY base_agg.dataset_id, ds.slug, ds.name, ds.gis_datatype, ds.visibility, ds.allow_access_requests, ds.status, ds.licenses
    `;

    const results = await runCancelableQuery(entityManager, signal, async transactionalEntityManager => {
      await transactionalEntityManager.query(SET_LOCAL_WORK_MEM_SQL);
      return timed('filterVector.query', () => cachedQuery<any>(transactionalEntityManager, sql, params, CACHE_TTL_SPATIAL_MS));
    });

    return results.map(row => ({
      id: row.dataset_slug,
      name: row.dataset_name,
      data_type: row.gis_datatype,
      visibility: row.visibility,
      allow_access_requests: row.allow_access_requests,
      status: row.status,
      licenses: row.licenses ? [...new Set(row.licenses.split(','))] : [],
      min_sampling_date: row.min_sampling_date,
      max_sampling_date: row.max_sampling_date,
      min_depth: row.min_depth !== null ? parseFloat(row.min_depth) : null,
      max_depth: row.max_depth !== null ? parseFloat(row.max_depth) : null,
      // TODO: to be restored  and deduplicated here due to lack of support for LATERAL JOINs in typeorm:
      // horizons: row.horizons ? [new Set(...row.horizons.split(','))] : [],
      soil_properties: row.soil_properties ? [...new Set(row.soil_properties.split(','))] : [],
      // The ranges its matching Layers take, null for those that take none, under the Filter's set
      depth_ranges: depthRangesFromStarts(parseDepthRangeStarts(row.depth_range_starts), edges),
      dataset_layer_count: parseInt(row.dataset_layer_count),
    }));
  };

  /**
   * One row per (vector Dataset, Soil Property, procedure) of the Observations matching the filter: its effective depth and
   * period bounds, the Standard Depth Ranges its matching Layers overlap, and the years they were sampled in.
   * `statuses` as in filterVector.
   */
  filterVectorLayers = async (
    entityManager: EntityManager,
    filter: DataFilter,
    signal?: AbortSignal,
    statuses: IngestionStatus[] = [IngestionStatus.PUBLISHED],
  ): Promise<VectorFilterLayerRow[]> => {
    if (!mayMatchDatasetLayers(filter)) {
      return [];
    }
    const { edges } = await labelDepthRangeSet(entityManager, filter);
    const { ctes, from, params } = await matchingDatasetLayersSql(
      entityManager,
      filter,
      statuses,
      effective => `${layerBoundsSql(effective)},
          -- The range each matching Layer takes; STRING_AGG skips the Layers that take none
          STRING_AGG(DISTINCT (${effectiveDepthRangeCaseSql('layer', 'ds', edges)})::text, ',') AS depth_range_starts,
          -- Recorded dates only, as the tiles' year: a year listed here must have data to draw
          STRING_AGG(DISTINCT LEFT(layer.sampling_date, 4), ',') AS years`,
      { byFilterLayer: true },
    );

    const sql = `
      ${ctes}
      SELECT
        ds.slug AS dataset_slug,
        ds.name AS dataset_name,
        ds.gis_datatype,
        base_agg.soil_property,
        ${ROLLED_UP_BOUNDS_SQL},
        STRING_AGG(DISTINCT base_agg.depth_range_starts, ',') AS depth_range_starts,
        STRING_AGG(DISTINCT base_agg.years, ',') AS years,
        base_agg.procedure
      ${from}
      GROUP BY ds.id, base_agg.soil_property, base_agg.procedure
    `;

    const results = await runCancelableQuery(entityManager, signal, async transactionalEntityManager => {
      await transactionalEntityManager.query(SET_LOCAL_WORK_MEM_SQL);
      return timed('filterVectorLayers.query', () => cachedQuery<any>(transactionalEntityManager, sql, params, CACHE_TTL_SPATIAL_MS));
    });

    const numbers = (list: string | null): number[] => (list ?? '').split(',').filter(Boolean).map(Number);
    return results.map(row => ({
      dataset_id: row.dataset_slug,
      dataset_name: row.dataset_name,
      data_type: row.gis_datatype,
      soil_property: row.soil_property,
      min_depth: row.min_depth !== null ? Number(row.min_depth) : null,
      max_depth: row.max_depth !== null ? Number(row.max_depth) : null,
      min_sampling_date: row.min_sampling_date,
      max_sampling_date: row.max_sampling_date,
      depth_ranges: distinctSorted(numbers(row.depth_range_starts)).map(start => depthRangeStartingAt(start, edges)),
      years: distinctSorted(numbers(row.years)),
      procedure: row.procedure,
    }));
  };

  /** The vector Datasets with data matching the filter: a filter's dataset list. `statuses` as in filterVector. */
  filterVectorDatasets = async (
    entityManager: EntityManager,
    filter: DataFilter,
    signal?: AbortSignal,
    statuses: IngestionStatus[] = [IngestionStatus.PUBLISHED],
  ): Promise<FilteredDataset[]> => {
    const { geometryIds, parameters: filters } = filter;
    if (geometryIds.length === 0) {
      return [];
    }
    const vectorTypeRequested: boolean =
      (filters.data_types?.length && [GISDataType.POINT, GISDataType.POLYGONAL].some(dt => filters.data_types?.includes(dt))) ||
      !filters.data_types;
    if (!vectorTypeRequested) {
      return [];
    }
    const schema = process.env.POSTGRES_SCHEMA;
    const params: any[] = [geometryIds]; // $1 = geometryIds
    const p = (val: any) => {
      params.push(val);
      return `$${params.length}`;
    };

    const { outerWhere, lateralJoins, lateralWhere } = buildDatasetFilterClauses(filters, p, schema!, statuses, filter.depthRangeSet);

    const enabledRasterFilterTables = await getEnabledRasterFilterTables(entityManager);
    const { ctes: rasterCtes, usesMatchingFeatures } = buildRasterSql(filter, enabledRasterFilterTables);

    // Pre-compute spatially-intersecting features once as a materialized CTE to avoid
    // re-running the ST_Intersects scan for each candidate dataset in the outer query.
    // When raster filters are active, matching_features already contains the spatial set
    // (derived from candidate_features). The chosen featureTable enforces spatial intersection.
    const featureTable = usesMatchingFeatures ? 'matching_features' : 'aoi_features';

    const aoiFeaturesCte = usesMatchingFeatures
      ? ''
      : `,
      aoi_features AS MATERIALIZED (
        SELECT DISTINCT f.id
        FROM ${schema}.features f
        JOIN aoi ON ST_Intersects(f.geom, aoi.geom)
      )`;

    // Resolve the matching datasets feature-first in a dedicated CTE rather than via a
    // dataset-correlated EXISTS. The `= ANY(ARRAY(...))` predicate on feature_id forces an
    // index scan on dataset_layers(feature_id) over the ~hundreds of AOI features. The
    // correlated EXISTS instead let the planner pick the dataset_id index and bitmap-scan
    // every layer of each candidate dataset (millions of rows) before filtering by feature.
    const matchingDatasetsWhere = [`dl.feature_id = ANY(ARRAY(SELECT id FROM ${featureTable}))`, ...lateralWhere];

    const sql = `
      WITH
      aoi AS MATERIALIZED (
        SELECT ugs.geom
        FROM ${schema}.user_geometry_subdivisions ugs WHERE ugs.user_geometry_id = ANY($1::uuid[])
      )${rasterCtes ? `,\n      ${rasterCtes}` : ''}${aoiFeaturesCte},
      matching_datasets AS MATERIALIZED (
        SELECT DISTINCT dl.dataset_id
        FROM ${schema}.dataset_layers dl
        ${lateralJoins.join('\n        ')}
        WHERE ${matchingDatasetsWhere.join('\n          AND ')}
      )
      SELECT ds.slug AS id, ds.name, ds.gis_datatype AS data_type, ds.visibility, ds.allow_access_requests, ds.status
      FROM ${schema}.datasets ds
      WHERE ${outerWhere.join('\n        AND ')}
        AND ds.id IN (SELECT dataset_id FROM matching_datasets)
    `;

    return runCancelableQuery(entityManager, signal, async transactionalEntityManager => {
      await transactionalEntityManager.query(SET_LOCAL_WORK_MEM_SQL);
      return transactionalEntityManager.query(sql, params);
    });
  };

  // Assess whether a simplified version (as filterVectorDatasets) is needed
  /** The raster Datasets with layers matching the filter, summarised: both coverage and dataset list. `statuses` as in filterVector. */
  filterRaster = async (
    entityManager: EntityManager,
    filter: DataFilter,
    signal?: AbortSignal,
    statuses: IngestionStatus[] = [IngestionStatus.PUBLISHED],
  ): Promise<FilteredDatasetSummary[]> => {
    if (!mayMatchRasterLayers(filter)) {
      return [];
    }
    const schema = process.env.POSTGRES_SCHEMA;
    const { ctes, params } = await matchingRasterLayersSql(entityManager, filter, statuses);
    const { edges } = await labelDepthRangeSet(entityManager, filter);

    const sql = `
      ${ctes}
      SELECT
        ds.slug AS id,
        ds.name AS name,
        ds.gis_datatype AS data_type,
        ds.visibility AS visibility,
        ds.allow_access_requests AS allow_access_requests,
        ds.status AS status,
        ds.licenses AS licenses,
        COUNT(rl.id) AS raster_layer_count,
        MIN(${EFFECTIVE_RASTER_LAYER.minDepth}) AS min_depth,
        MAX(${EFFECTIVE_RASTER_LAYER.maxDepth}) AS max_depth,
        MIN(${EFFECTIVE_RASTER_LAYER.start}) AS min_sampling_date,
        ${latestEnding(EFFECTIVE_RASTER_LAYER.stop)} AS max_sampling_date,
        STRING_AGG(DISTINCT sp.slug, ',') AS soil_properties,
        STRING_AGG(DISTINCT ${effectiveDepthRangeStartTextSql('rl', 'ds', edges)}, ',') AS depth_range_starts
      FROM surviving_layers sl
      INNER JOIN ${schema}.raster_layers rl ON rl.id = sl.id
      INNER JOIN ${schema}.datasets ds ON ds.id = rl.dataset_id
      INNER JOIN ${schema}.soil_properties sp ON sp.id = rl.soil_property_id
      GROUP BY ds.slug, ds.name, ds.gis_datatype, ds.visibility, ds.allow_access_requests, ds.status, ds.licenses
    `;

    const rows = await runCancelableQuery(entityManager, signal, async transactionalEntityManager => {
      await transactionalEntityManager.query(SET_LOCAL_WORK_MEM_SQL);
      return timed('filterRaster', () => cachedQuery<any>(transactionalEntityManager, sql, params, CACHE_TTL_SPATIAL_MS));
    });

    return rows.map(row => ({
      id: row.id,
      name: row.name,
      data_type: row.data_type,
      visibility: row.visibility,
      allow_access_requests: row.allow_access_requests,
      status: row.status,
      licenses: Array.isArray(row.licenses) ? row.licenses : [],
      min_sampling_date: row.min_sampling_date ?? null,
      max_sampling_date: row.max_sampling_date ?? null,
      min_depth: row.min_depth !== null ? Number(row.min_depth) : null,
      max_depth: row.max_depth !== null ? Number(row.max_depth) : null,
      soil_properties: row.soil_properties ? row.soil_properties.split(',') : [],
      depth_ranges: depthRangesFromStarts(parseDepthRangeStarts(row.depth_range_starts), edges),
      raster_layer_count: Number.parseInt(row.raster_layer_count, 10),
    }));
  };

  /**
   * The Raster Layers matching the filter, one row each: the layers filterRaster counts. Depth and
   * period are the effective values. `statuses` as in filterVector.
   */
  filterRasterLayers = async (
    entityManager: EntityManager,
    filter: DataFilter,
    signal?: AbortSignal,
    statuses: IngestionStatus[] = [IngestionStatus.PUBLISHED],
  ): Promise<RasterFilterLayer[]> => {
    if (!mayMatchRasterLayers(filter)) {
      return [];
    }
    const schema = process.env.POSTGRES_SCHEMA;
    const { ctes, params } = await matchingRasterLayersSql(entityManager, filter, statuses);

    const sql = `
      ${ctes}
      SELECT
        rl.id AS id,
        ds.slug AS dataset_id,
        ds.name AS dataset_name,
        sp.slug AS soil_property,
        proc.slug AS procedure,
        ${EFFECTIVE_RASTER_LAYER.minDepth} AS min_depth,
        ${EFFECTIVE_RASTER_LAYER.maxDepth} AS max_depth,
        ${EFFECTIVE_RASTER_LAYER.start} AS min_sampling_date,
        ${EFFECTIVE_RASTER_LAYER.stop} AS max_sampling_date,
        rl.is_categorical AS is_categorical,
        rl.resolution_m AS resolution_m
      FROM surviving_layers sl
      INNER JOIN ${schema}.raster_layers rl ON rl.id = sl.id
      INNER JOIN ${schema}.datasets ds ON ds.id = rl.dataset_id
      INNER JOIN ${schema}.soil_properties sp ON sp.id = rl.soil_property_id
      LEFT JOIN ${schema}.procedures proc ON proc.id = rl.procedure_id AND proc.deleted_at IS NULL
      ORDER BY ds.name, sp.slug, min_depth, min_sampling_date, rl.id
    `;

    const rows = await runCancelableQuery(entityManager, signal, async transactionalEntityManager => {
      await transactionalEntityManager.query(SET_LOCAL_WORK_MEM_SQL);
      return timed('filterRasterLayers', () => cachedQuery<any>(transactionalEntityManager, sql, params, CACHE_TTL_SPATIAL_MS));
    });

    return rows.map(row => ({
      id: row.id,
      dataset_id: row.dataset_id,
      dataset_name: row.dataset_name,
      data_type: GISDataType.RASTER,
      soil_property: row.soil_property,
      procedure: row.procedure ?? null,
      min_depth: row.min_depth !== null ? Number(row.min_depth) : null,
      max_depth: row.max_depth !== null ? Number(row.max_depth) : null,
      min_sampling_date: row.min_sampling_date,
      max_sampling_date: row.max_sampling_date,
      is_categorical: row.is_categorical,
      resolution_m: Number(row.resolution_m),
    }));
  };

  /**
   * The Raster Layers an export writes, and the AOI it clips them to: those coverage lists
   * (matchRasterLayers under coverage's rules), among the requested Datasets the caller may download.
   */
  getRasterLayers = async (
    requestData: RequestData,
    filter: DataFilter,
    requestedSlugs: string[],
  ): Promise<{ layers: FilteredRasterLayer[]; aoi: Polygon | MultiPolygon | null }> => {
    const { layers, aoi } = await this.matchExportRasterLayers(requestData, filter, requestedSlugs);
    return { layers: layers.map(exportRasterLayer), aoi };
  };

  // Count-only sibling of getRasterLayers, for the export's limit and progress estimate. Same
  // queries, so it counts exactly the layers the export then writes.
  getRasterLayerCount = async (requestData: RequestData, filter: DataFilter, requestedSlugs: string[]): Promise<number> =>
    (await this.matchExportRasterLayers(requestData, filter, requestedSlugs)).layers.length;

  private matchExportRasterLayers = async (requestData: RequestData, filter: DataFilter, requestedSlugs: string[]) => {
    const datasetSlugs = await entitlementService.enforceDatasetEntitlements(requestData, requestedSlugs, Capability.DOWNLOAD);
    if (datasetSlugs.length === 0) {
      return { layers: [], aoi: null };
    }
    return await requestData.entityManager.transaction(async transactionalEntityManager => {
      await transactionalEntityManager.query(SET_LOCAL_WORK_MEM_SQL);
      await transactionalEntityManager.query("SET LOCAL statement_timeout = '60s';");
      return this.matchRasterLayers(transactionalEntityManager, filter, datasetSlugs, 'coverage');
    });
  };

  // Sibling of getRasterLayers: batch-fetches Raster Layer Assets for a set of already-filtered
  // raster_layers.id values, joined with their File. No entitlement check here — the caller has
  // already run getRasterLayers, which enforces Capability.DOWNLOAD on the parent dataset.
  getRasterLayerAssets = async (requestData: RequestData, rasterLayerIds: string[]): Promise<Map<string, RasterLayerAssetFile[]>> => {
    const grouped = new Map<string, RasterLayerAssetFile[]>();
    if (rasterLayerIds.length === 0) return grouped;

    const rows = await requestData.entityManager
      .getRepository(RasterLayerAssetEntity)
      .createQueryBuilder('rla')
      .innerJoin('rla.file', 'f', 'f.deleted_at IS NULL')
      .where('rla.raster_layer_id IN (:...rasterLayerIds)', { rasterLayerIds })
      .select('rla.raster_layer_id', 'raster_layer_id')
      .addSelect('rla.file_id', 'file_id')
      .addSelect('f.name', 'name')
      .addSelect('f.file_path', 'file_path')
      .getRawMany<RasterLayerAssetFile>();

    for (const row of rows) {
      const existing = grouped.get(row.raster_layer_id) ?? [];
      existing.push(row);
      grouped.set(row.raster_layer_id, existing);
    }
    return grouped;
  };

  getSoilData = async (
    requestData: RequestData,
    filter: DataFilter,
    requestedSlugs: string[],
    limit: number,
    cursor?: string,
    sort?: string,
  ): Promise<SoilDataSample[]> => {
    const rasterCursor = cursor ? decodeRasterCursor(decodeCursor(cursor), sort) : undefined;
    const datasetSlugs = await entitlementService.enforceDatasetEntitlements(requestData, requestedSlugs, Capability.PREVIEW);
    if (datasetSlugs.length === 0) {
      return [];
    }

    return await requestData.entityManager.transaction(async transactionalEntityManager => {
      await transactionalEntityManager.query(SET_LOCAL_WORK_MEM_SQL);
      await transactionalEntityManager.query("SET LOCAL statement_timeout = '60s';");

      // Every vector row comes before every raster row (docs/adr/0045): a raster cursor means the
      // vector rows were exhausted on an earlier page, so they are not queried again.
      const rows: SoilDataSample[] = [];
      // Each row's depth_range is under the Filter's set, as its depth_ranges are matched
      const { edges } = await labelDepthRangeSet(transactionalEntityManager, filter);
      if (!rasterCursor) {
        const enabledRasterFilterTables = await getEnabledRasterFilterTables(transactionalEntityManager);
        const { sql, params } = buildRawSoilQuery(filter, datasetSlugs, {
          limit,
          cursor,
          sort,
          mode: 'data',
          enabledRasterFilterTables,
          depthRangeEdges: edges,
        });

        const results = await transactionalEntityManager.query(sql, params);
        rows.push(...results.map((row: any) => dataRowTranslation(row, sort, edges)));
      }

      // Fewer vector rows than the limit means there are no more of them, and raster rows fill the
      // rest of the page.
      const remaining = limit - rows.length;
      if (remaining > 0) {
        rows.push(
          ...(await this.getRasterSoilData(
            transactionalEntityManager,
            filter,
            datasetSlugs,
            remaining,
            rasterCursor,
            sort,
            requestData.signal,
            edges,
          )),
        );
      }
      return rows;
    });
  };

  /**
   * Raster rows of GET /soil-data (docs/adr/0045): one per pixel of each matching Raster Layer that
   * touches the Filter's AOI and is not nodata, ordered by Raster Layer, then pixel row, then column.
   *
   * Raster Layers match as matchRasterLayers resolves them, among the requested Datasets that
   * getSoilData has already narrowed to those that exist for the caller (docs/adr/0057) and checked
   * for preview. Dataset-level criteria are read as this endpoint's vector rows read them.
   *
   * `signal` stops the pixel reads when the client disconnects: they run outside Postgres, where the
   * request's backend cancellation can't reach them.
   */
  private getRasterSoilData = async (
    entityManager: EntityManager,
    filter: DataFilter,
    datasetSlugs: string[],
    max: number,
    after: RasterCursor | undefined,
    sort: string | undefined,
    signal: AbortSignal | undefined,
    depthRangeEdges: readonly number[],
  ): Promise<SoilDataSample[]> => {
    const { layers: matched, aoi } = await this.matchRasterLayers(entityManager, filter, datasetSlugs, 'vector-rows', depthRangeEdges);
    // Raster Layers before the cursor's were read on earlier pages. Comparing uuid text agrees with
    // ORDER BY rl.id: Postgres orders uuids bytewise, which is the order of their lower-case hex.
    const layers = after ? matched.filter(row => row.id >= after.layer) : matched;
    if (layers.length === 0 || !aoi) {
      return [];
    }

    const pixels = await timed(
      'getSoilData.rasterPixels',
      () =>
        readRasterPixels(
          layers.map(row => ({
            id: row.id,
            file_path: row.file_path,
            band: Number(row.band),
            wkt: row.wkt,
            nodata_value: row.nodata_value,
            resolution_m: row.resolution_m,
          })),
          aoi,
          max,
          after ? { layerId: after.layer, row: after.row, col: after.col } : undefined,
          signal,
        ),
      { layers: layers.length, max },
    );
    const layersById = new Map(layers.map(row => [row.id as string, row]));
    return pixels.map(pixel => rasterRowTranslation(layersById.get(pixel.layerId), pixel, sort, depthRangeEdges));
  };

  /**
   * The Raster Layers of `datasetSlugs` that a Filter selects, in id order, and the AOI they were
   * matched against. Shared by the raster export and the raster rows of /soil-data, so both take
   * the Raster Layers coverage (filterRaster) does: a bbox and valid-data footprint meeting the AOI,
   * through the same layer groups (ADR-0046), and the Filter's criteria as they apply to a Raster
   * Layer. `rules` says how the Dataset-level criteria read (RasterDatasetRules).
   *
   * Needs an AOI, so a Filter without geometries matches nothing. With raster filters the AOI is
   * the geometries intersected with the selected classes (getVectorMaskCtes). `datasetSlugs` are
   * taken as given: Ingestion Status and Entitlements are the caller's.
   */
  private matchRasterLayers = async (
    entityManager: EntityManager,
    filter: DataFilter,
    datasetSlugs: string[],
    rules: RasterDatasetRules,
    depthRangeEdges?: readonly number[],
  ): Promise<{ layers: any[]; aoi: Polygon | MultiPolygon | null }> => {
    const { geometryIds, parameters: filters } = filter;
    const rasterTypeAdmitted =
      rules === 'coverage'
        ? isRasterTypeRequested(filters)
        : !filters.data_types?.length || filters.data_types.includes(GISDataType.RASTER);
    if (geometryIds.length === 0 || datasetSlugs.length === 0 || !rasterTypeAdmitted) {
      return { layers: [], aoi: null };
    }
    const schema = process.env.POSTGRES_SCHEMA;

    // Non-spatial candidates first: they are cheap, and an empty result (no raster Dataset among the
    // requested ones, as for the export's vector batches) skips the AOI work below entirely.
    const params: any[] = [];
    const p = (val: any) => {
      params.push(val);
      return `$${params.length}`;
    };
    const where = [
      'rl.deleted_at IS NULL',
      'ds.deleted_at IS NULL',
      `ds.gis_datatype = ${p(GISDataType.RASTER)}`,
      `ds.slug IN (${datasetSlugs.map(s => p(s)).join(', ')})`,
      ...buildRasterLayerCriteria(filters, p, { includeVisibility: rules === 'coverage', depthRangeSet: filter.depthRangeSet }),
    ];
    // Ordered by id, which is also the order the raster cursor walks Raster Layers in
    const candidatesSql = `
      SELECT
        rl.id,
        rl.band,
        rl.resolution_m,
        rl.nodata_value,
        rl.description->>'description' AS layer_description,
        rl.is_categorical,
        rl.min_depth,
        rl.max_depth,
        ${depthRangeEdges ? effectiveDepthRangeCaseSql('rl', 'ds', depthRangeEdges) : 'NULL::int'} AS depth_range_start,
        rl.reference_period_start,
        rl.reference_period_stop,
        f.file_path,
        f.metadata->>'epsg' AS epsg,
        f.metadata->>'wkt' AS wkt,
        ds.slug AS dataset_slug,
        ds.name AS dataset_name,
        ds.gis_datatype,
        sp.slug AS soil_property,
        sp.property_acronym,
        sp.property_name,
        sp.standard_unit,
        sp.classes,
        license_fallback.name AS license_name,
        ${PROCEDURE_COLUMNS}
      FROM ${schema}.raster_layers rl
      INNER JOIN ${schema}.datasets ds ON ds.id = rl.dataset_id
      INNER JOIN ${schema}.files f ON f.id = rl.file_id AND f.deleted_at IS NULL
      INNER JOIN ${schema}.soil_properties sp ON sp.id = rl.soil_property_id
      -- A Raster Layer has no Layer of its own to carry a licence, so it takes the one a vector row
      -- falls back to: the Dataset's first.
      LEFT JOIN ${schema}.licenses license_fallback ON license_fallback.slug = ds.licenses[1]
      ${procedureJoins(schema!, 'rl.procedure_id')}
      WHERE ${where.join('\n        AND ')}
      ORDER BY rl.id
    `;
    // Cached like coverage's raster queries: none of the three depends on the cursor, so every page
    // of a /soil-data pagination repeats them exactly, as an export's count and fetch do.
    const candidates = await timed('matchRasterLayers.candidates', () =>
      cachedQuery<any[]>(entityManager, candidatesSql, params, CACHE_TTL_SPATIAL_MS),
    );
    if (candidates.length === 0) {
      return { layers: [], aoi: null };
    }

    // Unlike the filtering paths, this aoi leaves the database as GeoJSON (pixel reads, export
    // clipping), so it is one unioned geometry rather than subdivision pieces.
    const aoiCtes: CteDef[] = hasRasterFilters(filters)
      ? await getVectorMaskCtes(entityManager, filter)
      : [
          {
            name: 'aoi',
            sql: `SELECT ST_CollectionExtract(ST_Union(ug.geom), 3) AS geom
              FROM ${schema}.user_geometries ug WHERE ug.id = ANY(:geometryIds::uuid[])`,
            materialized: true,
          },
        ];
    const [aoiRow] = await timed('matchRasterLayers.aoi', () =>
      cachedQuery<{ geom: Polygon | MultiPolygon | null }[]>(
        entityManager,
        `WITH ${renderCtes(aoiCtes, '$1')} SELECT ST_AsGeoJSON(geom)::json AS geom FROM aoi`,
        [geometryIds],
        CACHE_TTL_SPATIAL_MS,
      ),
    );
    const aoi = aoiRow?.geom;
    if (!aoi || aoi.coordinates.length === 0) {
      return { layers: [], aoi: null };
    }

    // The bbox and footprint fences of filterRaster. Without raster filters the AOI is the
    // geometries' subdivision pieces, as there; with them, the masked AOI just computed, subdivided.
    const spatialSql = `
      WITH aoi AS MATERIALIZED (
        ${
          hasRasterFilters(filters)
            ? 'SELECT ST_Subdivide(ST_SetSRID(ST_GeomFromGeoJSON($1::text), 4326)) AS geom'
            : selectGeometryPiecesByIds('$1')
        }
      )
      , aoi_extent AS MATERIALIZED (
        SELECT ST_Extent(geom)::geometry AS geom FROM aoi
      )
      , ${aoiLayerGroupCtes(schema!, filters, '$1')}
      ${layersInAoiGroupsSql(
        schema!,
        `SELECT rl.id
          FROM ${schema}.raster_layers rl
          CROSS JOIN aoi_extent
          WHERE rl.id = ANY($2::uuid[])
            AND rl.bbox && aoi_extent.geom`,
      )}
    `;
    const spatialRows = await timed('matchRasterLayers.spatial', () =>
      cachedQuery<{ id: string }[]>(
        entityManager,
        spatialSql,
        [hasRasterFilters(filters) ? JSON.stringify(aoi) : geometryIds, candidates.map(row => row.id)],
        CACHE_TTL_SPATIAL_MS,
      ),
    );
    const spatialIds = new Set(spatialRows.map(row => row.id));
    return { layers: candidates.filter(row => spatialIds.has(row.id)), aoi };
  };

  getSoilDataCount = async (requestData: RequestData, filter: DataFilter, requestedSlugs: string[]): Promise<number> => {
    const datasetSlugs = (await existingDatasets(requestData, requestedSlugs)).map(d => d.slug);
    if (datasetSlugs.length === 0) {
      return 0;
    }
    return await requestData.entityManager.transaction(async transactionalEntityManager => {
      await transactionalEntityManager.query(SET_LOCAL_WORK_MEM_SQL);
      await transactionalEntityManager.query("SET LOCAL statement_timeout = '60s';");

      const enabledRasterFilterTables = await getEnabledRasterFilterTables(transactionalEntityManager);
      const { sql, params } = buildRawSoilQuery(filter, datasetSlugs, {
        mode: 'count',
        enabledRasterFilterTables,
      });

      const result = await cachedQuery<{ count: string }[]>(transactionalEntityManager, sql, params, CACHE_TTL_SPATIAL_MS);

      return parseInt(result[0]!.count, 10);
    });
  };

  getDaiPointData = async (
    entityManager: EntityManager,
    filter: DataFilter,
    bbox: [number, number, number, number],
  ): Promise<
    Array<{
      lon: number;
      lat: number;
      num_soil_properties: number;
      num_props_below_30: number;
      num_dated_layers: number;
      num_distinct_years: number;
    }>
  > => {
    const { geometryIds, parameters: filters } = filter;
    const schema = process.env.POSTGRES_SCHEMA;
    // $1..$4 = viewport envelope, $5 = geometryIds when present (ADR 0010);
    // p() continues the numbering from wherever viewportAoiParams left it.
    const params: any[] = viewportAoiParams(bbox, geometryIds);
    const p = (val: any) => {
      params.push(val);
      return `$${params.length}`;
    };
    const aoiCte = `aoi AS MATERIALIZED (${viewportAoiSql(geometryIds.length > 0)})`;

    const whereClauses: string[] = [];
    const joins: string[] = [];
    const effective = effectiveLayer('layer', 'ds');

    if (filters.data_types && filters.data_types.length > 0) {
      whereClauses.push(`ds.gis_datatype IN (${filters.data_types.map(v => p(v)).join(', ')})`);
    }
    if (filters.visibility) {
      whereClauses.push(`ds.visibility = ${p(filters.visibility)}`);
    }
    if (filters.min_sampling_date === null) {
      whereClauses.push('layer.sampling_date IS NULL');
    } else if (filters.min_sampling_date) {
      whereClauses.push(datasetEndsOnOrAfter('ds.reference_period_stop', p(filters.min_sampling_date)));
      whereClauses.push(endsOnOrAfter(effective.stop, p(filters.min_sampling_date)));
    }
    if (filters.max_sampling_date === null) {
      whereClauses.push('layer.sampling_date IS NULL');
    } else if (filters.max_sampling_date) {
      whereClauses.push(startsOnOrBefore('ds.reference_period_start', p(filters.max_sampling_date)));
      whereClauses.push(startsOnOrBefore(effective.start, p(filters.max_sampling_date)));
    }
    if (filters.min_depth === null) {
      whereClauses.push('layer.min_depth IS NULL');
    } else if (filters.min_depth !== undefined) {
      whereClauses.push(`(ds.soil_depth->>'max')::int >= ${p(filters.min_depth)}`);
      whereClauses.push(`${effective.maxDepth} >= ${p(filters.min_depth)}`);
    }
    if (filters.max_depth === null) {
      whereClauses.push('layer.max_depth IS NULL');
    } else if (filters.max_depth !== undefined) {
      whereClauses.push(`(ds.soil_depth->>'min')::int <= ${p(filters.max_depth)}`);
      whereClauses.push(`${effective.minDepth} <= ${p(filters.max_depth)}`);
    }
    // Effective range (the Dataset's for a Layer with no depth), under the Filter's own set (ADR 0096)
    const depthRanges = filterDepthRangeSql('layer', 'ds', filters, filter.depthRangeSet);
    if (depthRanges) whereClauses.push(depthRanges);
    if (filters.horizons && filters.horizons.length > 0) {
      const nonNull = filters.horizons.filter(h => h !== null);
      const nullClause = filters.horizons.includes(null) ? ' OR layer.horizon IS NULL' : '';
      if (nonNull.length > 0) {
        whereClauses.push(`(layer.horizon IN (${nonNull.map(h => p(h)).join(', ')})${nullClause})`);
      } else {
        whereClauses.push('layer.horizon IS NULL');
      }
    }
    if (filters.soil_properties && filters.soil_properties.length > 0) {
      joins.push(`INNER JOIN ${schema}.soil_properties sp ON sp.id = dl.soil_property_id AND sp.deleted_at IS NULL`);
      whereClauses.push(`sp.slug IN (${filters.soil_properties.map(v => p(v)).join(', ')})`);
    }
    if (filters.licenses && filters.licenses.length > 0) {
      joins.push(`LEFT JOIN ${schema}.licenses lic ON lic.id = layer.license AND lic.deleted_at IS NULL`);
      whereClauses.push(effectiveLicenseMatch('lic.slug', 'layer.license', 'ds', filters.licenses.map(v => p(v)).join(', ')));
    }

    const whereClause = whereClauses.length > 0 ? `AND ${whereClauses.join('\n      AND ')}` : '';

    const enabledRasterFilterTables = await getEnabledRasterFilterTables(entityManager);
    const { ctes: rasterCtes, usesMatchingFeatures } = buildRasterSql(filter, enabledRasterFilterTables);

    const featureSource = usesMatchingFeatures ? 'matching_features' : 'candidate_features';

    const spatialCtePart = usesMatchingFeatures
      ? rasterCtes
      : `candidate_features AS MATERIALIZED (
        SELECT f.id, f.geom
        FROM ${schema}.features f
        JOIN aoi ON ST_Intersects(f.geom, aoi.geom)
        GROUP BY f.id
      )`;

    // eligible_datasets once: joined inside the LATERAL, the dataset search ran again for every feature.
    const sql = `
      WITH
      ${aoiCte},
      ${spatialCtePart},
      eligible_datasets AS MATERIALIZED (
        SELECT * FROM ${schema}.datasets
        WHERE deleted_at IS NULL
          AND status = 'PUBLISHED'
          AND gis_datatype != 'raster'
          AND spatial_extent && (SELECT ST_SetSRID(ST_Extent(geom), 4326) FROM aoi)
      )
      SELECT
        ST_X(ST_Centroid(f.geom)) AS lon,
        ST_Y(ST_Centroid(f.geom)) AS lat,
        agg.num_soil_properties,
        agg.num_props_below_30,
        agg.num_dated_layers,
        agg.num_distinct_years
      FROM ${featureSource} f
      CROSS JOIN LATERAL (
        SELECT
          COUNT(DISTINCT dl.soil_property_id)::int AS num_soil_properties,
          COUNT(DISTINCT CASE WHEN layer.max_depth > 30 THEN dl.soil_property_id END)::int AS num_props_below_30,
          COUNT(DISTINCT layer.id) FILTER (WHERE layer.sampling_date IS NOT NULL)::int AS num_dated_layers,
          COUNT(DISTINCT LEFT(layer.sampling_date, 4)::int)::int AS num_distinct_years
        FROM ${schema}.dataset_layers dl
        INNER JOIN eligible_datasets ds ON ds.id = dl.dataset_id
        INNER JOIN ${schema}.layers layer ON layer.id = dl.layer_id
        ${joins.join('\n        ')}
        WHERE dl.feature_id = f.id
          ${whereClause}
      ) agg
      WHERE agg.num_soil_properties > 0
    `;

    await entityManager.query(SET_LOCAL_WORK_MEM_SQL);
    await entityManager.query("SET LOCAL statement_timeout = '60s';");
    return entityManager.query(sql, params);
  };

  getRasterCoverage = async (entityManager: EntityManager, filter: DataFilter, signal?: AbortSignal): Promise<Record<string, number[]>> => {
    const {
      geometryIds,
      parameters: { raster_filters },
      area: aoiAreaM2,
    } = filter;
    if (geometryIds.length === 0) {
      // No input geometry, raster coverage cannot be applied
      return {};
    }
    const enabledRasterFilterTables = await timed('getRasterCoverage.enabledRasterFilterTables', () =>
      getEnabledRasterFilterTables(entityManager),
    );

    if (enabledRasterFilterTables.length === 0) {
      // No raster data is available
      return {};
    }

    const schema = process.env.POSTGRES_SCHEMA;
    const calculateRealCoverage = aoiAreaM2 < 3_000_000_000_000;
    // Implemented as a raw query to overcome TypeORM FROM clause requirement (adding a dummy table adds query planning overhead).
    // Current query is composed of an "aoi" CTE and subqueries wrapped in arrays in SELECT clauses
    const selectClauses: string[] = [];

    for (const { id: baseTable, resolutionM } of enabledRasterFilterTables) {
      const outputColumn = `#${baseTable}`; // Prefixing column name with "#" to detect it in the results
      const values = raster_filters?.[baseTable];
      const hasFilteringValues = values && values.length > 0;
      const table = selectOverviewTable(baseTable, aoiAreaM2, resolutionM);
      if (hasFilteringValues) {
        // Adding same input values
        selectClauses.push(`ARRAY[${values.join(',')}] as "${outputColumn}"`);
      } else {
        // Get all values from mappings, which are keyed by pixel value
        let selectValues = `ARRAY(SELECT key::numeric FROM jsonb_each_text((SELECT mappings FROM ${schema}.raster_filters WHERE id = '${baseTable}')))`;
        if (calculateRealCoverage) {
          // Add a select column with the distinct values of every pixel the input geometry touches.
          // touched => TRUE, as the raster filter masks clip: by default ST_Clip keeps only pixels
          // whose centre is inside, so an AOI smaller than a pixel, like a point lookup's H3 cell,
          // would find no value at all (ADR 0045 rejects the pixel-centre rule for the same reason).
          selectValues = `ARRAY(
            SELECT DISTINCT value
            FROM ${table} rr
            JOIN aoi ON ST_Intersects(rr.rast, aoi.geom)
            CROSS JOIN LATERAL ST_ValueCount(
              ST_Clip(rr.rast, aoi.geom, true, touched => TRUE),
              1
            ) AS vc(value, cnt)
        )`;
        }
        selectClauses.push(`${selectValues} as "${outputColumn}"`);
      }
    }
    const aoi_cte = `aoi AS MATERIALIZED (
          SELECT ugs.geom
          FROM ${schema}.user_geometry_subdivisions ugs WHERE ugs.user_geometry_id = ANY($1::uuid[])
    )`;
    const sql = `
      WITH
      ${aoi_cte}
      SELECT ${selectClauses.join(', ')}
    `;
    const results = await runCancelableQuery(entityManager, signal, async transactionalEntityManager => {
      await transactionalEntityManager.query(SET_LOCAL_WORK_MEM_SQL);
      return timed(
        'getRasterCoverage.query',
        () => cachedQuery<any[]>(transactionalEntityManager, sql, [geometryIds], CACHE_TTL_SPATIAL_MS),
        {
          realCoverage: calculateRealCoverage,
        },
      );
    });
    assert(results.length === 1, 'Expecting one raster coverage aggregated result row');

    return decodeRasterColumns(results[0]);
  };
}

export const hasRasterFilters = (filters: FilterCriteria): boolean => {
  return Boolean(filters.raster_filters && Object.keys(filters.raster_filters).length > 0);
};

// Kept importable from here, where they used to live
export { getEnabledRasterFilterTables, resetEnabledRasterFilterTablesCache } from './EnabledRasterFilters';

const decodeRasterColumns = (row: any): any => {
  const output = new Map<string, number[]>();
  for (const key of Object.keys(row)) {
    if (!key.startsWith('#')) {
      continue;
    }
    const table = key.substring(1);
    output.set(table, row[key]);
  }
  return Object.fromEntries(output);
};

/** A row's depth_range from the start its query labelled it with, under `edges`. */
const rowDepthRange = (start: number | string | null, edges: readonly number[] | undefined): DepthRange | null =>
  start === null || start === undefined || !edges ? null : depthRangeStartingAt(Number(start), edges);

const dataRowTranslation = (row: any, sort?: string, depthRangeEdges?: readonly number[]): SoilDataSample => {
  const output = {
    id: row.id,
    dataset_id: row.dataset_slug,
    dataset_name: row.dataset_name,
    gis_datatype: row.gis_datatype,
    soil_property: row.soil_property,
    property_acronym: row.property_acronym,
    property_name: row.property_name,
    standard_unit: row.standard_unit,
    value: parseFloat(row.value),
    value_label: row.value_label ?? null,
    geometry: row.geometry,
    license_name: row.license_name,
    sampling_date: row.sampling_date,
    min_depth: row.min_depth !== null ? parseFloat(row.min_depth) : null,
    max_depth: row.max_depth !== null ? parseFloat(row.max_depth) : null,
    depth_range: rowDepthRange(row.depth_range_start, depthRangeEdges),
    resolution_m: null,
    reference_period_start: null,
    reference_period_stop: null,
    // TODO: to be restored | horizon: row.horizon,
    sample_pretreatment: row.sample_pretreatment,
    technique: row.technique,
    laboratory_method: row.laboratory_method,
    extractant_concentration: row.extractant_concentration,
    extraction_ratio: row.extraction_ratio,
    extraction_base: row.extraction_base,
    measurement_procedure: row.measurement_procedure,
    limit_of_detection: row.limit_of_detection,
  };

  // Create and encode a cursor containing current row sorting value
  const cursor = encodeCursor(createCursor(row.id, sort, sort ? output[sort.replace('-', '')] : undefined));

  return { ...output, cursor };
};

/**
 * One raster row: a pixel of a Raster Layer in the vector row shape (docs/adr/0045). Its id names
 * the Raster Layer and the pixel, and is as opaque to clients as any other id. Its cursor carries the
 * pixel, plus the sort column so that changing `sort` mid-pagination fails as it does for vector rows.
 */
const rasterRowTranslation = (layer: any, pixel: LocatedPixel, sort?: string, depthRangeEdges?: readonly number[]): SoilDataSample => {
  const id = `${layer.id}:${pixel.row}:${pixel.col}`;
  const output = {
    id,
    dataset_id: layer.dataset_slug,
    dataset_name: layer.dataset_name,
    gis_datatype: layer.gis_datatype,
    soil_property: layer.soil_property,
    property_acronym: layer.property_acronym,
    property_name: layer.property_name,
    standard_unit: layer.standard_unit,
    value: pixel.value,
    // A categorical band's pixels are class codes, labelled as vector values are
    value_label: classLabel(layer.classes, pixel.value),
    geometry: pixel.geometry,
    license_name: layer.license_name,
    // A pixel is not sampled on a date: its period is reported below instead
    sampling_date: null,
    min_depth: layer.min_depth !== null ? Number(layer.min_depth) : null,
    max_depth: layer.max_depth !== null ? Number(layer.max_depth) : null,
    depth_range: rowDepthRange(layer.depth_range_start, depthRangeEdges),
    // A negative resolution_m records that the ingest could not measure it
    resolution_m: layer.resolution_m !== null && Number(layer.resolution_m) >= 0 ? Number(layer.resolution_m) : null,
    reference_period_start: layer.reference_period_start,
    reference_period_stop: layer.reference_period_stop,
    sample_pretreatment: layer.sample_pretreatment,
    technique: layer.technique,
    laboratory_method: layer.laboratory_method,
    extractant_concentration: layer.extractant_concentration,
    extraction_ratio: layer.extraction_ratio,
    extraction_base: layer.extraction_base,
    measurement_procedure: layer.measurement_procedure,
    limit_of_detection: layer.limit_of_detection,
  };
  const cursor = encodeCursor({ id, ...(sort ? { column: sort } : {}), raster: { layer: layer.id, row: pixel.row, col: pixel.col } });
  return { ...output, cursor };
};

/** A Raster Layer matched by matchRasterLayers, as the export writes it. */
const exportRasterLayer = (row: any): FilteredRasterLayer => ({
  id: row.id,
  dataset_name: row.dataset_name,
  path: row.file_path,
  ...(row.epsg ? { epsg: Number(row.epsg) } : {}),
  ...(row.wkt ? { wkt: row.wkt } : {}),
  band: Number(row.band),
  nodata_value: row.nodata_value ?? null,
  description: row.layer_description ?? null,
  is_categorical: row.is_categorical,
  min_depth: row.min_depth,
  max_depth: row.max_depth,
  reference_period_start: row.reference_period_start,
  reference_period_stop: row.reference_period_stop,
  soil_property_name: row.property_name,
  standard_unit: row.standard_unit,
  laboratory_method: row.laboratory_method ?? null,
  classes: row.classes ?? null,
});

/** The pixel a raster row's cursor points at, or undefined for a vector row's cursor. */
const decodeRasterCursor = (cursor: Cursor, sort?: string): RasterCursor | undefined => {
  if (typeof cursor !== 'object' || cursor === null || cursor.raster === undefined) return undefined;
  const { layer, row, col } = cursor.raster ?? ({} as Partial<RasterCursor>);
  if (typeof layer !== 'string' || !isUuid(layer) || !Number.isSafeInteger(row) || row! < 0 || !Number.isSafeInteger(col) || col! < 0) {
    throw new ErrorResponse('Cursor decoding failure: malformed raster position', StatusCodes.BAD_REQUEST);
  }
  if (sort && cursor.column !== sort) {
    throw new ErrorResponse(`Sort field is not matching cursor: ${sort} != ${cursor.column}`, StatusCodes.BAD_REQUEST);
  }
  return { layer, row: row!, col: col! };
};

/*
 * Partial dates (CONTEXT.md) in SQL. A date column and a Filter date each stand for the whole year,
 * month or day they name: a stop of `2015` reaches a range starting `2015-03-01`. A partial date sorts
 * just before its refinements (`2015` < `2015-03` < `2015-03-01`), so both helpers compare the bare
 * column and stay index-friendly.
 */

/**
 * The period `column` names ends on or after the day the Filter date `param` begins: it sorts at or
 * after `param`, or is one of its coarser prefixes. The year bound gives the index a range start.
 */
const endsOnOrAfter = (column: string, param: string): string =>
  `(${column} >= LEFT(${param}::text, 4) AND (${column} >= ${param}::text OR ${column} IN (LEFT(${param}::text, 4), LEFT(${param}::text, 7))))`;

/** The period `column` names begins on or before the day the Filter date `param` ends (padded as in latestEnding). */
const startsOnOrBefore = (column: string, param: string): string => `${column} <= rpad(${param}::text, 10, '-99-99')`;

/**
 * Vector Datasets loaded before ADR 0058 store their reference period stop as the text MAX of their
 * Layers' dates, which picks `2015-06-01` over `2015` though `2015` ends later. It is never wrong beyond
 * its own year, so it is compared at year precision: a coarser prune that never drops a Dataset with a
 * matching Layer, whose own date then decides. (Its stored start, the text MIN, is exact.)
 */
const datasetEndsOnOrAfter = (column: string, param: string): string => `LEFT(${column}, 4) >= LEFT(${param}::text, 4)`;

/**
 * SQL aggregate: the Partial date in `column` whose period ends last. Each is padded to its last possible
 * day for the comparison (`2015` as `2015-99-99`, which beats `2015-06-01`) and the padding is stripped
 * again; no real date has a month or day of 99. Plain MIN already gives the earliest start.
 */
export const latestEnding = (column: string): string => `regexp_replace(MAX(rpad(${column}, 10, '-99-99')), '(-99)+$', '')`;

/*
 * Dataset fallback (CONTEXT.md, ADR 0058): bounded criteria and coverage summaries read a value the
 * Layer did not record from its Dataset instead. Null criteria, and the dates and depths on rows, keep
 * the recorded one.
 */

/** Effective period bounds and depth bounds of a vector Layer `layer` within Dataset `ds`. */
export const effectiveLayer = (layer: string, ds: string) => ({
  start: `COALESCE(${layer}.sampling_date, ${ds}.reference_period_start)`,
  stop: `COALESCE(${layer}.sampling_date, ${ds}.reference_period_stop)`,
  minDepth: `COALESCE(${layer}.min_depth, (${ds}.soil_depth->>'min')::int)`,
  maxDepth: `COALESCE(${layer}.max_depth, (${ds}.soil_depth->>'max')::int)`,
});

/** Effective depth and period bounds over the matched Layers, as base_agg aggregates; `effective` from effectiveLayer. */
const layerBoundsSql = (effective: ReturnType<typeof effectiveLayer>): string => `MIN(${effective.start}) AS min_sampling_date,
          ${latestEnding(effective.stop)} AS max_sampling_date,
          MIN(${effective.minDepth}) AS min_depth,
          MAX(${effective.maxDepth}) AS max_depth`;

/** The layerBoundsSql columns of the base_agg rows rolled up. */
const ROLLED_UP_BOUNDS_SQL = `MIN(base_agg.min_sampling_date) AS min_sampling_date,
        ${latestEnding('base_agg.max_sampling_date')} AS max_sampling_date,
        MIN(base_agg.min_depth) AS min_depth,
        MAX(base_agg.max_depth) AS max_depth`;

/** The same for a Raster Layer, aliased `rl`, of Dataset `ds`. */
const EFFECTIVE_RASTER_LAYER = {
  start: 'COALESCE(rl.reference_period_start, ds.reference_period_start)',
  stop: 'COALESCE(rl.reference_period_stop, ds.reference_period_stop)',
  minDepth: `COALESCE(rl.min_depth, (ds.soil_depth->>'min')::int)`,
  maxDepth: `COALESCE(rl.max_depth, (ds.soil_depth->>'max')::int)`,
};

/** A recorded licence `licenseSlug` is selected, or the Layer has none and any of its Dataset's is. */
const effectiveLicenseMatch = (licenseSlug: string, layerLicense: string, ds: string, placeholders: string): string =>
  `(${licenseSlug} IN (${placeholders}) OR (${layerLicense} IS NULL AND ${ds}.licenses && ARRAY[${placeholders}]))`;

/**
 * Whether a Filter's `data_types` criterion admits raster Datasets to coverage. Note an empty list
 * admits none, unlike the vector paths (and /soil-data), where it constrains nothing.
 */
export const isRasterTypeRequested = (filters: FilterCriteria): boolean =>
  Boolean((filters.data_types?.length && filters.data_types.includes(GISDataType.RASTER)) || !filters.data_types);

/**
 * How matchRasterLayers reads the Filter's Dataset-level criteria. 'coverage', which the export
 * follows, applies `visibility` and reads `data_types` as isRasterTypeRequested does. 'vector-rows'
 * reads them as /soil-data's vector rows do (ADR 0045): no `visibility`, and an empty `data_types`
 * constrains nothing.
 */
type RasterDatasetRules = 'coverage' | 'vector-rows';

/**
 * The Filter's non-spatial criteria as they apply to a Raster Layer: its depth range and reference
 * period must overlap the Filter's, and its soil property, Dataset licences and Dataset visibility
 * must match. Expects the aliases `rl` (raster_layers), `ds` (datasets) and `sp` (soil_properties).
 * Horizons have no raster counterpart and are not applied. Shared by coverage (filterRaster) and
 * matchRasterLayers, so all raster paths select the same Raster Layers.
 *
 * `visibility` is applied unless `includeVisibility` is false: /soil-data never applies it, to raster
 * rows no more than to vector rows (see buildObservationCriteria), while coverage and the export do.
 */
export const buildRasterLayerCriteria = (
  filters: FilterCriteria,
  p: (val: any) => string,
  options: { includeVisibility?: boolean; depthRangeSet?: DepthRangeSet | null | undefined } = {},
): string[] => {
  const { includeVisibility = true } = options;
  const whereClauses: string[] = [];
  const depthRanges = filterDepthRangeSql('rl', 'ds', filters, options.depthRangeSet);
  if (depthRanges) whereClauses.push(depthRanges);
  if (filters.min_depth === null) {
    whereClauses.push('rl.min_depth IS NULL');
  } else if (filters.min_depth !== undefined) {
    whereClauses.push(`${EFFECTIVE_RASTER_LAYER.maxDepth} >= ${p(filters.min_depth)}`);
  }
  if (filters.max_depth === null) {
    whereClauses.push('rl.max_depth IS NULL');
  } else if (filters.max_depth !== undefined) {
    whereClauses.push(`${EFFECTIVE_RASTER_LAYER.minDepth} <= ${p(filters.max_depth)}`);
  }
  if (filters.min_sampling_date === null) {
    whereClauses.push('rl.reference_period_start IS NULL');
  } else if (filters.min_sampling_date) {
    whereClauses.push(endsOnOrAfter(EFFECTIVE_RASTER_LAYER.stop, p(filters.min_sampling_date)));
  }
  if (filters.max_sampling_date === null) {
    whereClauses.push('rl.reference_period_stop IS NULL');
  } else if (filters.max_sampling_date) {
    whereClauses.push(startsOnOrBefore(EFFECTIVE_RASTER_LAYER.start, p(filters.max_sampling_date)));
  }
  if (filters.soil_properties?.length) {
    whereClauses.push(`sp.slug IN (${filters.soil_properties.map(v => p(v)).join(', ')})`);
  }
  if (filters.licenses?.length) {
    whereClauses.push(`ds.licenses && ARRAY[${filters.licenses.map(v => p(v)).join(', ')}]`);
  }
  if (includeVisibility && filters.visibility) {
    whereClauses.push(`ds.visibility = ${p(filters.visibility)}`);
  }
  return whereClauses;
};

// Procedure-derived columns of a soil data row, over the joins procedureJoins adds.
const PROCEDURE_COLUMNS = `pv1.name AS sample_pretreatment,
      procedure.technique,
      pv2.name AS laboratory_method,
      pv3.name AS extractant_concentration,
      pv4.name AS extraction_ratio,
      pv5.name AS extraction_base,
      pv6.name AS measurement_procedure,
      pv7.name AS limit_of_detection`;

// The procedure named by `procedureIdColumn` (an Observation's, or a Raster Layer's) and its vocabulary.
const procedureJoins = (schema: string, procedureIdColumn: string): string =>
  `LEFT JOIN ${schema}.procedures procedure ON procedure.id = ${procedureIdColumn} AND procedure.deleted_at IS NULL
    LEFT JOIN ${schema}.vocabulary pv1 ON pv1.id = procedure.sample_pretreatment_id AND pv1.category = 'sample_pretreatment' AND pv1.deleted_at IS NULL
    LEFT JOIN ${schema}.vocabulary pv2 ON pv2.id = procedure.laboratory_method_id AND pv2.category = 'laboratory_method' AND pv2.deleted_at IS NULL
    LEFT JOIN ${schema}.vocabulary pv3 ON pv3.id = procedure.extractant_concentration_id AND pv3.category = 'extractant_concentration' AND pv3.deleted_at IS NULL
    LEFT JOIN ${schema}.vocabulary pv4 ON pv4.id = procedure.extraction_ratio_id AND pv4.category = 'extraction_ratio' AND pv4.deleted_at IS NULL
    LEFT JOIN ${schema}.vocabulary pv5 ON pv5.id = procedure.extraction_base_id AND pv5.category = 'extraction_base' AND pv5.deleted_at IS NULL
    LEFT JOIN ${schema}.vocabulary pv6 ON pv6.id = procedure.measurement_procedure_id AND pv6.category = 'measurement_procedure' AND pv6.deleted_at IS NULL
    LEFT JOIN ${schema}.vocabulary pv7 ON pv7.id = procedure.limit_of_detection_id AND pv7.category = 'limit_of_detection' AND pv7.deleted_at IS NULL`;

export interface ObservationCriteriaAliases {
  dataset: string;
  layer: string;
  soilProperty: string;
  license: string;
}

/**
 * Alias set used by buildRawSoilQuery: dataset predicates land on the
 * `target_dataset` CTE (`td`), the rest on the joins added over target_layers.
 */
export const DEFAULT_OBSERVATION_CRITERIA_ALIASES: ObservationCriteriaAliases = {
  dataset: 'td',
  layer: 'layer',
  soilProperty: 'soil_property',
  license: 'license',
};

export interface ObservationCriteria {
  whereClauses: string[];
  needsLayerJoin: boolean;
  needsSoilPropertyJoin: boolean;
  needsLicenseJoin: boolean;
}

/**
 * Translates FilterCriteria into predicates for a query that reaches `observations`
 * through dataset_layers — extracted verbatim from buildRawSoilQuery so both it and
 * the data-requests job share one implementation of the null-vs-absent semantics
 * (`min_depth: null` means "no recorded depth", an absent min_depth means
 * "unconstrained"; see the Flagged ambiguities in CONTEXT.md). Bounded criteria
 * apply the Dataset fallback, so `aliases.dataset` must carry `licenses` too.
 *
 * With the default aliases and `includeVisibility` off, the emitted SQL and the
 * parameter order are byte-identical to what buildRawSoilQuery produced inline —
 * that equivalence is what SoilDataStorage.test.ts / SoilDataStorageCount.test.ts
 * guard, so keep the clause order untouched when editing.
 *
 * `visibility` is opt-in because /soil-data never applied it (nor `status`) while
 * the coverage path does; adding it unconditionally would silently change
 * /soil-data's result set. Callers wanting coverage parity pass the flag AND add
 * `status = 'PUBLISHED'` themselves — status is a constant predicate, not a criterion.
 */
export const buildObservationCriteria = (
  filters: FilterCriteria,
  p: (val: any) => string,
  aliases: ObservationCriteriaAliases = DEFAULT_OBSERVATION_CRITERIA_ALIASES,
  options: { includeVisibility?: boolean; depthRangeSet?: DepthRangeSet | null | undefined } = {},
): ObservationCriteria => {
  const { dataset: ds, layer, soilProperty, license } = aliases;
  const whereClauses: string[] = [];
  const effective = effectiveLayer(layer, ds);
  let needsLayerJoin = false;
  let needsSoilPropertyJoin = false;
  let needsLicenseJoin = false;

  if (filters.data_types && filters.data_types.length > 0) {
    const dtPlaceholders = filters.data_types.map((v: string) => p(v)).join(', ');
    whereClauses.push(`${ds}.gis_datatype IN (${dtPlaceholders})`);
  }
  if (options.includeVisibility && filters.visibility) {
    whereClauses.push(`${ds}.visibility = ${p(filters.visibility)}`);
  }
  if (filters.min_sampling_date === null) {
    needsLayerJoin = true;
    whereClauses.push(`${layer}.sampling_date IS NULL`);
  } else if (filters.min_sampling_date) {
    needsLayerJoin = true;
    whereClauses.push(datasetEndsOnOrAfter(`${ds}.reference_period_stop`, p(filters.min_sampling_date)));
    whereClauses.push(endsOnOrAfter(effective.stop, p(filters.min_sampling_date)));
  }
  if (filters.max_sampling_date === null) {
    needsLayerJoin = true;
    whereClauses.push(`${layer}.sampling_date IS NULL`);
  } else if (filters.max_sampling_date) {
    needsLayerJoin = true;
    whereClauses.push(startsOnOrBefore(`${ds}.reference_period_start`, p(filters.max_sampling_date)));
    whereClauses.push(startsOnOrBefore(effective.start, p(filters.max_sampling_date)));
  }
  if (filters.min_depth === null) {
    needsLayerJoin = true;
    whereClauses.push(`${layer}.min_depth IS NULL`);
  } else if (filters.min_depth !== undefined) {
    needsLayerJoin = true;
    whereClauses.push(`(${ds}.soil_depth->>'max')::int >= ${p(filters.min_depth)}`);
    whereClauses.push(`${effective.maxDepth} >= ${p(filters.min_depth)}`);
  }
  if (filters.max_depth === null) {
    needsLayerJoin = true;
    whereClauses.push(`${layer}.max_depth IS NULL`);
  } else if (filters.max_depth !== undefined) {
    needsLayerJoin = true;
    whereClauses.push(`(${ds}.soil_depth->>'min')::int <= ${p(filters.max_depth)}`);
    whereClauses.push(`${effective.minDepth} <= ${p(filters.max_depth)}`);
  }
  const depthRanges = filterDepthRangeSql(layer, ds, filters, options.depthRangeSet);
  if (depthRanges) {
    needsLayerJoin = true;
    whereClauses.push(depthRanges);
  }
  if (filters.horizons && filters.horizons.length > 0) {
    needsLayerJoin = true;
    const nonNull = filters.horizons.filter((h: any) => h !== null);
    const hPlaceholders = nonNull.map((h: string | null) => p(h)).join(', ');
    const nullClause = filters.horizons.includes(null) ? ` OR ${layer}.horizon IS NULL` : '';
    if (nonNull.length > 0) {
      whereClauses.push(`(${layer}.horizon IN (${hPlaceholders})${nullClause})`);
    } else {
      whereClauses.push(`${layer}.horizon IS NULL`);
    }
  }
  if (filters.soil_properties && filters.soil_properties.length > 0) {
    needsSoilPropertyJoin = true;
    const spPlaceholders = filters.soil_properties.map((v: string) => p(v)).join(', ');
    whereClauses.push(`${soilProperty}.slug IN (${spPlaceholders})`);
  }
  if (filters.licenses && filters.licenses.length > 0) {
    needsLayerJoin = true;
    needsLicenseJoin = true;
    const lPlaceholders = filters.licenses.map((v: string) => p(v)).join(', ');
    whereClauses.push(effectiveLicenseMatch(`${license}.slug`, `${layer}.license`, ds, lPlaceholders));
  }

  return { whereClauses, needsLayerJoin, needsSoilPropertyJoin, needsLicenseJoin };
};

/**
 * The predicate keeping a filter's coverage and dataset list to Datasets at the given Ingestion
 * Statuses (listedDatasetStatuses). Bound as a parameter rather than inlined, so a query the cache
 * keys by its SQL and parameters keeps a Privileged caller's results apart from everyone else's.
 */
export const datasetStatusIn = (statuses: IngestionStatus[], p: (val: any) => string): string => `ds.status = ANY(${p(statuses)}::text[])`;

/** The Datasets, as `ds`, a filter's vector listing (/layers, coverage) reads: not deleted, at one of `statuses`. */
export const listedDatasetWhere = (statuses: IngestionStatus[], p: (val: any) => string): string[] => [
  'ds.deleted_at IS NULL',
  datasetStatusIn(statuses, p),
];

export const buildDatasetFilterClauses = (
  filters: FilterCriteria,
  p: (val: any) => string,
  schema: string,
  statuses: IngestionStatus[] = [IngestionStatus.PUBLISHED],
  depthRangeSet?: DepthRangeSet | null,
): { outerWhere: string[]; lateralJoins: string[]; lateralWhere: string[] } => {
  const outerWhere: string[] = [
    'ds.deleted_at IS NULL',
    `ds.spatial_extent && (SELECT ST_SetSRID(ST_Extent(geom), 4326) FROM aoi)`,
    datasetStatusIn(statuses, p),
  ];
  const lateralJoins: string[] = [];
  const lateralWhere: string[] = [];
  let needsLayerJoin = false;
  // The Dataset fallback reads the Layer's Dataset inside the lateral part too
  let needsDatasetJoin = false;
  const effective = effectiveLayer('layer', 'ds');

  if (filters.data_types && filters.data_types.length > 0) {
    outerWhere.push(`ds.gis_datatype IN (${filters.data_types.map(v => p(v)).join(', ')})`);
  }

  if (filters.visibility) {
    outerWhere.push(`ds.visibility = ${p(filters.visibility)}`);
  }

  if (filters.min_sampling_date === null) {
    lateralWhere.push('layer.sampling_date IS NULL');
    needsLayerJoin = true;
  } else if (filters.min_sampling_date) {
    outerWhere.push(datasetEndsOnOrAfter('ds.reference_period_stop', p(filters.min_sampling_date)));
    lateralWhere.push(endsOnOrAfter(effective.stop, p(filters.min_sampling_date)));
    needsLayerJoin = true;
    needsDatasetJoin = true;
  }

  if (filters.max_sampling_date === null) {
    lateralWhere.push('layer.sampling_date IS NULL');
    needsLayerJoin = true;
  } else if (filters.max_sampling_date) {
    outerWhere.push(startsOnOrBefore('ds.reference_period_start', p(filters.max_sampling_date)));
    lateralWhere.push(startsOnOrBefore(effective.start, p(filters.max_sampling_date)));
    needsLayerJoin = true;
    needsDatasetJoin = true;
  }

  if (filters.min_depth === null) {
    lateralWhere.push('layer.min_depth IS NULL');
    needsLayerJoin = true;
  } else if (filters.min_depth !== undefined) {
    outerWhere.push(`(ds.soil_depth->>'max')::int >= ${p(filters.min_depth)}`);
    lateralWhere.push(`${effective.maxDepth} >= ${p(filters.min_depth)}`);
    needsLayerJoin = true;
    needsDatasetJoin = true;
  }

  if (filters.max_depth === null) {
    lateralWhere.push('layer.max_depth IS NULL');
    needsLayerJoin = true;
  } else if (filters.max_depth !== undefined) {
    outerWhere.push(`(ds.soil_depth->>'min')::int <= ${p(filters.max_depth)}`);
    lateralWhere.push(`${effective.minDepth} <= ${p(filters.max_depth)}`);
    needsLayerJoin = true;
    needsDatasetJoin = true;
  }

  const depthRanges = filterDepthRangeSql('layer', 'ds', filters, depthRangeSet);
  if (depthRanges) {
    lateralWhere.push(depthRanges);
    needsLayerJoin = true;
    needsDatasetJoin = true;
  }

  if (filters.horizons && filters.horizons.length > 0) {
    const nonNull = filters.horizons.filter(h => h !== null);
    const nullClause = filters.horizons.includes(null) ? ' OR layer.horizon IS NULL' : '';
    lateralWhere.push(
      nonNull.length > 0 ? `(layer.horizon IN (${nonNull.map(h => p(h)).join(', ')})${nullClause})` : 'layer.horizon IS NULL',
    );
    needsLayerJoin = true;
  }

  if (filters.soil_properties && filters.soil_properties.length > 0) {
    lateralJoins.push(`INNER JOIN ${schema}.soil_properties sp ON sp.id = dl.soil_property_id AND sp.deleted_at IS NULL`);
    lateralWhere.push(`sp.slug IN (${filters.soil_properties.map(v => p(v)).join(', ')})`);
  }

  if (filters.licenses && filters.licenses.length > 0) {
    needsLayerJoin = true;
    needsDatasetJoin = true;
    lateralJoins.push(`LEFT JOIN ${schema}.licenses lic ON lic.id = layer.license AND lic.deleted_at IS NULL`);
    lateralWhere.push(effectiveLicenseMatch('lic.slug', 'layer.license', 'ds', filters.licenses.map(v => p(v)).join(', ')));
  }

  if (needsDatasetJoin) {
    lateralJoins.push(`INNER JOIN ${schema}.datasets ds ON ds.id = dl.dataset_id`);
  }

  // Layer join must come first since license joins through it
  if (needsLayerJoin) {
    lateralJoins.unshift(`INNER JOIN ${schema}.layers layer ON layer.id = dl.layer_id`);
  }

  return { outerWhere, lateralJoins, lateralWhere };
};

/**
 * Builds raster filter CTEs for raw SQL queries: candidate_features, clipped raster
 * CTEs, and matching_features.
 *
 * Used by filterVectorDatasets (LATERAL pattern), buildRawSoilQuery (CTE join pattern)
 * and the data-requests job. Returns { ctes, usesMatchingFeatures } where ctes is a
 * comma-joined string ready to insert after the aoi CTE. When usesMatchingFeatures is
 * false, ctes is empty and the caller handles its own spatial CTEs.
 *
 * Exported (rather than kept private) so the data-requests job gets raster-filter
 * parity with coverage without duplicating the clip/ST_ValueCount logic. It reads only
 * the `aoi` CTE, so any caller whose aoi is the subdivision pieces of a geometry set —
 * which is every caller — can reuse it unchanged.
 *
 * `fence`, a predicate on a Feature `f`, narrows the candidate Features, and the raster then
 * clipped to their extent: the match work is bounded by the fence, not by the whole aoi.
 */
export const buildRasterSql = (
  filter: DataFilter,
  enabledRasterFilterTables: EnabledRasterFilterTable[],
  fence?: string,
): { ctes: string; usesMatchingFeatures: boolean } => {
  const { geometryIds, parameters: filters, area: aoiAreaM2 } = filter;
  const hasGeometry = geometryIds.length > 0;
  if (!hasGeometry || !hasRasterFilters(filters) || enabledRasterFilterTables.length === 0) {
    return { ctes: '', usesMatchingFeatures: false };
  }

  const schema = process.env.POSTGRES_SCHEMA;
  const raster_filters = filters.raster_filters!;
  const clippedRasterCtes: string[] = [];
  const joinTables: string[] = [];
  const whereClauses: string[] = [];

  for (const { id: baseTable, resolutionM } of enabledRasterFilterTables) {
    const values = raster_filters[baseTable];
    if (!values || values.length === 0) continue;

    const table = selectOverviewTable(baseTable, aoiAreaM2, resolutionM);
    // Numbered, not named after the table: clipped_o_32_<id> can pass Postgres' 63 characters, and
    // two ids truncated to the same name would clash
    const clippedRaster = `clipped_${clippedRasterCtes.length}`;

    clippedRasterCtes.push(`${clippedRaster} AS MATERIALIZED (
      SELECT ST_Union(ST_Clip(rr.rast, aoi.geom, touched => TRUE)) AS rast
      FROM ${schema}.${table} rr
      CROSS JOIN aoi
      WHERE ST_Intersects(rr.rast, aoi.geom)${fence ? '\n        AND rr.rast && (SELECT ST_SetSRID(ST_Extent(geom)::geometry, 4326) FROM candidate_features)' : ''}
    )`);

    joinTables.push(`CROSS JOIN ${clippedRaster}`);
    whereClauses.push(`(
      (ST_GeometryType(cf.geom) = 'ST_Point'
        AND ST_Value(${clippedRaster}.rast, cf.geom, TRUE) = ANY(ARRAY[${values.join(',')}]::double precision[]))
      OR (ST_GeometryType(cf.geom) = ANY('{ST_Polygon,ST_MultiPolygon}')
        AND (SELECT SUM(cnt) FROM ST_ValueCount(
          ST_Clip(${clippedRaster}.rast, 1, cf.geom, touched => true), 1,
          ARRAY[${values.join(',')}]::double precision[]
        ) AS vc(value, cnt)) > 0)
    )`);
  }

  if (whereClauses.length === 0) {
    return { ctes: '', usesMatchingFeatures: false };
  }

  const allCtes: string[] = [];

  allCtes.push(`candidate_features AS MATERIALIZED (
    SELECT f.id, f.geom
    FROM ${schema}.features f
    JOIN aoi ON ST_Intersects(f.geom, aoi.geom)${fence ? `\n    WHERE ${fence}` : ''}
    GROUP BY f.id
  )`);

  allCtes.push(...clippedRasterCtes);

  allCtes.push(`matching_features AS MATERIALIZED (
    SELECT cf.id, cf.geom
    FROM candidate_features cf
    ${joinTables.join('\n    ')}
    WHERE ${whereClauses.join('\n      AND ')}
  )`);

  return { ctes: allCtes.join(',\n    '), usesMatchingFeatures: true };
};

/**
 * Builds a raw parameterised SQL query for soil data retrieval or counting.
 *
 * Drives the join order as:
 *   datasets (slug filter, 1 row)
 *   → dataset_layers  (index on dataset_id)
 *   → candidate_features (spatial index on features)
 *   → observations  (index on dataset_layer_id)
 *
 * This avoids the full seq-scans that TypeORM's query-builder plan produces
 * when it anchors from `dataset_layers` and hash-joins everything bottom-up.
 */
const buildRawSoilQuery = (
  filter: DataFilter,
  datasetSlugs: string[],
  options: {
    mode: 'count' | 'data';
    limit?: number | undefined;
    cursor?: string | undefined;
    sort?: string | undefined;
    enabledRasterFilterTables?: EnabledRasterFilterTable[] | undefined;
    // The set a data row's depth_range is labelled under; without it, rows carry none
    depthRangeEdges?: readonly number[] | undefined;
  },
): { sql: string; params: any[] } => {
  const { geometryIds, parameters: filters } = filter;
  const schema = process.env.POSTGRES_SCHEMA;
  const params: any[] = [];
  const p = (val: any) => {
    params.push(val);
    return `$${params.length}`;
  };

  // ── geometry / AOI ──────────────────────────────────────────────────────────
  const hasGeometry = geometryIds.length > 0;
  const geomIdsParam = hasGeometry ? p(geometryIds) : null;

  // ── slug placeholders ────────────────────────────────────────────────────────
  const slugPlaceholders = datasetSlugs.map(s => p(s)).join(', ');

  // Per-dataset_layer filters. None of these reference obs/procedure, so they
  // are evaluated once while building target_layers (below) rather than once
  // per observation joined to it.
  const { whereClauses, needsLayerJoin, needsSoilPropertyJoin, needsLicenseJoin } = buildObservationCriteria(
    filters,
    p,
    DEFAULT_OBSERVATION_CRITERIA_ALIASES,
    { depthRangeSet: filter.depthRangeSet },
  );

  const whereClause = whereClauses.length > 0 ? `AND ${whereClauses.join('\n  AND ')}` : '';
  // Aliased to tl (target_layers_by_feature), not dl: these joins apply on top of the
  // already feature-matched, materialized set — see the target_layers CTE comment below
  // for why they must not be joined directly onto dataset_layers.
  const targetLayersJoins = [
    needsLayerJoin ? `LEFT JOIN ${schema}.layers layer ON layer.id = tl.layer_id` : '',
    needsSoilPropertyJoin
      ? `LEFT JOIN ${schema}.soil_properties soil_property ON soil_property.id = tl.soil_property_id AND soil_property.deleted_at IS NULL`
      : '',
    needsLicenseJoin ? `LEFT JOIN ${schema}.licenses license ON license.id = layer.license AND license.deleted_at IS NULL` : '',
  ]
    .filter(Boolean)
    .join('\n      ');

  // ── spatial + raster CTEs ────────────────────────────────────────────────────
  const aoi_cte = hasGeometry
    ? `aoi AS MATERIALIZED (
        SELECT ugs.geom
        FROM ${schema}.user_geometry_subdivisions ugs WHERE ugs.user_geometry_id = ANY(${geomIdsParam}::uuid[])
      ),`
    : '';

  const enabledRasterFilterTables = options.enabledRasterFilterTables ?? [];
  const { ctes: rasterCtes, usesMatchingFeatures } = buildRasterSql(filter, enabledRasterFilterTables);

  // When buildRasterSql produced matching_features it also generated candidate_features
  // internally — skip generating it here to avoid duplicate CTEs.
  const candidate_features_cte =
    !usesMatchingFeatures && hasGeometry
      ? `candidate_features AS MATERIALIZED (
        SELECT f.id, f.geom
        FROM ${schema}.features f
        JOIN aoi ON ST_Intersects(f.geom, aoi.geom)
        GROUP BY f.id
      ),`
      : '';

  const featureSourceCte = usesMatchingFeatures ? 'matching_features' : 'candidate_features';
  const featureJoin = hasGeometry
    ? `INNER JOIN ${featureSourceCte} matching_features ON matching_features.id = dl.feature_id`
    : `INNER JOIN ${schema}.features matching_features ON matching_features.id = dl.feature_id`;

  // Feature geometry is joined back in only where actually needed - the final
  // projection (data mode always needs it for the `geometry` output column) and,
  // when sorting/paginating by geometry specifically, inside `matched` too.
  const featureGeomJoin = hasGeometry
    ? `LEFT JOIN ${featureSourceCte} feature_source ON feature_source.id = dl.feature_id`
    : `LEFT JOIN ${schema}.features feature_source ON feature_source.id = dl.feature_id`;

  const datasetSpatialFilter = hasGeometry ? `AND ds.spatial_extent && (SELECT ST_SetSRID(ST_Extent(geom), 4326) FROM aoi)` : '';

  // ── cursor / sort (data mode only) ──────────────────────────────────────────
  let cursorClause = '';
  let orderClause = 'ORDER BY obs.id ASC';
  // Set whenever the sort or cursor column resolves to feature geometry, so `matched`
  // (which otherwise never touches geometry) knows to join it in for that one case.
  let needsFeatureGeomInMatched = false;
  // Raw sort expression + direction, surfaced for the keyset page CTE below.
  let sortExpr: string | null = null;
  let pageDir = 'ASC';

  if (options.mode === 'data') {
    const sort = options.sort;
    const sortFieldMapping: Record<string, string> = {
      id: 'obs.id',
      value: 'obs.value',
      dataset_id: 'ds.slug',
      dataset_name: 'ds.name',
      soil_property: 'soil_property.slug',
      property_acronym: 'soil_property.property_acronym',
      standard_unit: 'soil_property.standard_unit',
      geometry: 'feature_source.geom',
      // As projected: the cursor carries the projected value, so sorting on license.name alone
      // misplaced rows falling back to the dataset's licence and skipped or repeated them across pages
      license_name: 'COALESCE(license.name, license_fallback.name)',
      sampling_date: 'layer.sampling_date',
      min_depth: 'layer.min_depth',
      max_depth: 'layer.max_depth',
      horizon: 'layer.horizon',
      sample_pretreatment: 'pv1.name',
      technique: 'procedure.technique',
      laboratory_method: 'pv2.name',
      extractant_concentration: 'pv3.name',
      extraction_ratio: 'pv4.name',
      extraction_base: 'pv5.name',
      measurement_procedure: 'pv6.name',
      limit_of_detection: 'pv7.name',
    };

    if (sort) {
      const isDesc = sort.startsWith('-');
      const sortKey = isDesc ? sort.substring(1) : sort;
      const qualifiedColumn = sortFieldMapping[sortKey];
      if (!qualifiedColumn) throw new ErrorResponse(`Unknown sort field: ${sortKey}`, StatusCodes.BAD_REQUEST);
      const dir = isDesc ? 'DESC' : 'ASC';
      orderClause = `ORDER BY ${qualifiedColumn} ${dir}, obs.id ${dir}`;
      sortExpr = qualifiedColumn;
      pageDir = dir;
      if (qualifiedColumn === 'feature_source.geom') needsFeatureGeomInMatched = true;
    }

    if (options.cursor) {
      const cursor = decodeCursor(options.cursor);
      if (sort && cursor.column !== sort) {
        throw new ErrorResponse(`Sort field is not matching cursor: ${sort} != ${cursor.column}`, StatusCodes.BAD_REQUEST);
      }
      if (cursor.column) {
        const isDesc = cursor.column.startsWith('-');
        const sortKey = isDesc ? cursor.column.substring(1) : cursor.column;
        const qualifiedColumn = sortFieldMapping[sortKey];
        if (qualifiedColumn === 'feature_source.geom') needsFeatureGeomInMatched = true;
        if (cursor.value !== null && cursor.value !== undefined) {
          const operator = isDesc ? '<' : '>';
          cursorClause = `AND (${qualifiedColumn}, obs.id) ${operator} (${p(cursor.value)}, ${p(cursor.id)})`;
        } else if (isDesc) {
          // DESC NULLS FIRST: remaining nulls (id < cursor) plus all non-null rows that follow
          cursorClause = `AND ((${qualifiedColumn} IS NULL AND obs.id < ${p(cursor.id)}) OR ${qualifiedColumn} IS NOT NULL)`;
        } else {
          // ASC NULLS LAST: only remaining null rows with higher id
          cursorClause = `AND ${qualifiedColumn} IS NULL AND obs.id > ${p(cursor.id)}`;
        }
      } else {
        cursorClause = `AND obs.id > ${p(cursor.id)}`;
      }
    }
  }

  // ── SELECT columns ───────────────────────────────────────────────────────────
  const selectColumns =
    options.mode === 'count'
      ? 'COUNT(*) AS count'
      : `obs.id,
      ds.slug AS dataset_slug,
      ds.name AS dataset_name,
      ds.gis_datatype,
      soil_property.slug AS soil_property,
      soil_property.property_acronym,
      soil_property.property_name,
      soil_property.standard_unit,
      obs.value,
      soil_property.classes -> trim_scale(obs.value)::text ->> 'label' AS value_label,
      ST_AsGeoJSON(feature_source.geom)::json AS geometry,
      COALESCE(license.name, license_fallback.name) AS license_name,
      layer.sampling_date,
      layer.min_depth,
      layer.max_depth,
      ${options.depthRangeEdges ? effectiveDepthRangeCaseSql('layer', 'ds', options.depthRangeEdges) : 'NULL::int'} AS depth_range_start,
      layer.horizon,
      ${PROCEDURE_COLUMNS}`;

  const limitClause = options.mode === 'data' && options.limit ? `LIMIT ${parseInt(String(options.limit), 10)}` : '';
  if (options.mode === 'count') orderClause = '';

  // LEFT JOINs for projection/sort, reused by the filter phase and the projection phase.
  // Unreferenced unique LEFT JOINs are pruned by the planner, so it's safe to always include them.
  const leftJoinBlock = `LEFT JOIN ${schema}.layers layer ON layer.id = dl.layer_id
    LEFT JOIN ${schema}.soil_properties soil_property ON soil_property.id = dl.soil_property_id AND soil_property.deleted_at IS NULL
    LEFT JOIN ${schema}.licenses license ON license.id = layer.license AND license.deleted_at IS NULL
    ${procedureJoins(schema!, 'obs.procedure_id')}`;
  // Kept out of leftJoinBlock because it reads ds, which `matched` and the count phase only join
  // when a dataset column is needed. Joined only where license_fallback is read, so it is never
  // pruned; UQ_licenses_slug makes it a unique lookup there.
  const licenseFallbackJoin = `LEFT JOIN ${schema}.licenses license_fallback ON license_fallback.slug = ds.licenses[1]`;
  const sortAndCursor = `${sortExpr ?? ''} ${cursorClause}`;
  const needsLicenseFallbackInMatched = sortAndCursor.includes('license_fallback.');

  // Spatial/raster fences + dataset/layer narrowing, shared by every mode.
  const ctePrefix = `WITH
    ${aoi_cte}
    ${usesMatchingFeatures ? `${rasterCtes},` : candidate_features_cte}
    -- Resolve slug(s) to dataset id(s) first — drives the join order
    target_dataset AS MATERIALIZED (
      SELECT ds.id, ds.gis_datatype, ds.reference_period_start, ds.reference_period_stop, ds.soil_depth, ds.licenses
      FROM ${schema}.datasets ds
      WHERE ds.slug IN (${slugPlaceholders})
        AND ds.deleted_at IS NULL
        ${datasetSpatialFilter}
    ),
    -- Narrow dataset_layers by dataset + spatial feature match ONLY, using the
    -- (dataset_id, feature_id) prefix of the dataset_layers unique index — this is
    -- always the selective entry point. Kept as its own MATERIALIZED stage (an
    -- optimization fence) so the planner cannot instead enter via the per-layer
    -- filters applied below: (dataset_id, soil_property_id) is also a prefix of
    -- that same index, but with feature_id/layer_id unpinned it is far less
    -- selective and can multiply row counts badly on large AOIs / broad date
    -- ranges (regression found via live EXPLAIN, SP-5492) if the planner is left
    -- free to choose it as the starting join instead.
    -- Feature geometry is deliberately NOT carried here: it's only needed for the
    -- final projection (and, rarely, for sorting by geometry - see featureGeomJoin),
    -- not for any of the filtering that happens against this materialized set, so
    -- joining it back in only for the rows that survive to the returned page avoids
    -- materializing a full geometry per row for every candidate layer.
    target_layers_by_feature AS MATERIALIZED (
      SELECT dl.*
      FROM ${schema}.dataset_layers dl
      INNER JOIN target_dataset td ON td.id = dl.dataset_id
      ${featureJoin}
    ),
    -- Per-layer filters (soil_property, license, depth, date, horizon) applied on
    -- top of the already feature-matched, materialized set above, so they shrink
    -- target_layers itself instead of being re-checked once per observation later
    -- joined to it — without reopening a second path into dataset_layers/layers.
    target_layers AS MATERIALIZED (
      SELECT tl.*
      FROM target_layers_by_feature tl
      INNER JOIN target_dataset td ON td.id = tl.dataset_id
      ${targetLayersJoins}
      WHERE 1=1
        ${whereClause}
    )`;

  // target_layers holds only target_dataset's live datasets, so joining datasets adds no filter;
  // it is joined only where a column of it is read.
  const datasetJoin = `INNER JOIN ${schema}.datasets ds ON ds.id = dl.dataset_id`;
  // The licence fallback joins on ds.licenses
  const needsDatasetInMatched = needsLicenseFallbackInMatched || /\bds\./.test(sortAndCursor);

  // FROM/JOIN block anchored on target_layers, used for the count phase.
  const baseFrom = `FROM target_layers dl
    INNER JOIN ${schema}.observations obs ON obs.dataset_layer_id = dl.id
    ${leftJoinBlock}`;

  // The `matched` phase anchors on observations instead, reached through the
  // `INNER JOIN target_layers dl ON dl.id = obs.dataset_layer_id` below, which
  // forces an index scan on observations(dataset_layer_id) via the correlated
  // equality alone. (An earlier revision additionally filtered on
  // `obs.dataset_layer_id = ANY(ARRAY(SELECT id FROM target_layers))` — logically
  // redundant with this join — as a planner nudge; measured live, that redundant
  // array-membership check was itself re-evaluated once per joined row against
  // the full target_layers id set, dominating query time, so it was removed.)
  // target_layers is still joined back for the projection/filter columns.
  const matchedFrom = `FROM ${schema}.observations obs
    INNER JOIN target_layers dl ON dl.id = obs.dataset_layer_id
    ${needsDatasetInMatched ? datasetJoin : ''}
    ${leftJoinBlock}
    ${needsLicenseFallbackInMatched ? licenseFallbackJoin : ''}
    ${needsFeatureGeomInMatched ? featureGeomJoin : ''}`;

  let sql: string;
  if (options.mode === 'count') {
    sql = `
    ${ctePrefix}
    SELECT ${selectColumns}
    ${baseFrom}
  `;
  } else {
    // Two-phase keyset pagination — avoids the early-stopping observations_pkey
    // index scan that made `ORDER BY obs.id ASC LIMIT n` effectively non-terminating
    // when matching rows are sparse:
    //  • matched: filter-first, keys only, no ORDER BY/LIMIT → reaches observations
    //    by index on dataset_layer_id (the target_layers join) instead of walking the PK.
    //  • page: ORDER BY + LIMIT over the *materialized* keys → cheap Top-N, the base
    //    index is no longer reachable so the bad plan can't recur.
    //  • outer: project the heavy columns for the LIMIT rows only. It reaches the layer through
    //    dataset_layers' PK, not target_layers: matched already confined obs to target_layers,
    //    and a CTE has no index.
    const pageOrderClause = `ORDER BY ${sortExpr ? `__sort_val ${pageDir}, ` : ''}id ${pageDir}`;
    sql = `
    ${ctePrefix},
    matched AS MATERIALIZED (
      SELECT obs.id${sortExpr ? `, ${sortExpr} AS __sort_val` : ''}
      ${matchedFrom}
      WHERE 1=1
        ${cursorClause}
    ),
    page AS (
      SELECT id
      FROM matched
      ${pageOrderClause}
      ${limitClause}
    )
    SELECT ${selectColumns}
    FROM page
    INNER JOIN ${schema}.observations obs ON obs.id = page.id
    INNER JOIN ${schema}.dataset_layers dl ON dl.id = obs.dataset_layer_id
    ${datasetJoin}
    ${leftJoinBlock}
    ${licenseFallbackJoin}
    ${featureGeomJoin}
    ${orderClause}
  `;
  }

  return { sql, params };
};

/** Whether a Filter can match any vector DatasetLayer: it has geometries and admits point or polygonal Datasets. */
export const mayMatchDatasetLayers = (filter: DataFilter): boolean => {
  const { geometryIds, parameters: filters } = filter;
  const vectorTypeRequested: boolean =
    (filters.data_types?.length && [GISDataType.POINT, GISDataType.POLYGONAL].some(dt => filters.data_types?.includes(dt))) ||
    !filters.data_types;
  return geometryIds.length > 0 && vectorTypeRequested;
};

/**
 * The DatasetLayers a Filter matches among vector Datasets in `statuses`: AOI, raster filters, depth,
 * period, property, licence and visibility. Shared by filterVector and filterVectorLayers, so both
 * read the same Layers (filterVectorLayers only those whose DatasetLayers have Observations). `ctes` ends in CTE `base_agg`: one row per (Dataset, licence) with
 * the `aggregates` built from the effective Layer bounds, over its matched Layers (`pl`, `layer`, `ds` in scope). `from` reads the `base_agg`
 * rows of the matching Datasets, joined to `ds` and `license`. With `byFilterLayer`, base_agg has one
 * row per (Dataset, licence, Soil Property, procedure) of the matching Observations instead, with the
 * slugs in `soil_property` and `procedure` (null for Observations with no procedure).
 */
const matchingDatasetLayersSql = async (
  entityManager: EntityManager,
  filter: DataFilter,
  statuses: IngestionStatus[],
  aggregates: (effective: ReturnType<typeof effectiveLayer>) => string,
  { byFilterLayer = false }: { byFilterLayer?: boolean } = {},
): Promise<{ ctes: string; from: string; params: any[] }> => {
  const { geometryIds, parameters: filters } = filter;
  const schema = process.env.POSTGRES_SCHEMA;
  const enabledRasterFilterTables = await timed('matchingDatasetLayers.enabledRasterFilterTables', () =>
    getEnabledRasterFilterTables(entityManager),
  );
  const { ctes: rasterCtes, usesMatchingFeatures } = buildRasterSql(filter, enabledRasterFilterTables);

  // Feature IDs resolved entirely in-DB: the MATERIALIZED feature CTE is evaluated
  // first, then matched against dataset_layers via `= ANY(ARRAY(SELECT id FROM ...))`.
  // The array form lets the planner drive a bitmap index scan on
  // dataset_layers(feature_id), touching only the AOI-scoped rows instead of
  // seq-scanning all ~6.6M. Those rows are collapsed to one row per (dataset, layer)
  // in per_layer BEFORE joining layers/datasets, because the planner has no reliable
  // cardinality for the AOI row set (a country-sized AOI yields ~1.5M rows where the
  // estimate says ~700) and would otherwise nested-loop the layers PK ~1.5M times.
  const params: any[] = [geometryIds];
  const p = (val: any) => {
    params.push(val);
    return `$${params.length}`;
  };

  const featureSource = usesMatchingFeatures ? 'matching_features' : 'aoi_features';
  // JOIN (not EXISTS) so the planner can drive IDX_features_geom from the small aoi
  // side; an EXISTS semi-join pins features as the outer relation and falls back to
  // a seq scan. DISTINCT dedupes features intersecting multiple subdivision pieces.
  const aoiFeaturesCte = usesMatchingFeatures
    ? `, ${rasterCtes}`
    : `,
          aoi_features AS MATERIALIZED (
            SELECT DISTINCT f.id
            FROM ${schema}.features f
            JOIN aoi ON ST_Intersects(f.geom, aoi.geom)
          )`;

  // Dataset predicates apply in the outer query and layer predicates in base_agg:
  // both key on a GROUP BY column of the stage below them (dataset_id / layer_id),
  // so filtering after the per_layer collapse is equivalent to filtering the raw
  // dataset_layers rows. Soil-property filtering happens in active_soil_properties.
  const datasetWhere: string[] = listedDatasetWhere(statuses, p);
  const layerWhere: string[] = [];
  const effective = effectiveLayer('layer', 'ds');

  if (filters.data_types && filters.data_types.length > 0) {
    datasetWhere.push(`ds.gis_datatype IN (${filters.data_types.map(v => p(v)).join(', ')})`);
  }
  if (filters.visibility) {
    datasetWhere.push(`ds.visibility = ${p(filters.visibility)}`);
  }
  if (filters.min_sampling_date === null) {
    layerWhere.push('layer.sampling_date IS NULL');
  } else if (filters.min_sampling_date) {
    datasetWhere.push(datasetEndsOnOrAfter('ds.reference_period_stop', p(filters.min_sampling_date)));
    layerWhere.push(endsOnOrAfter(effective.stop, p(filters.min_sampling_date)));
  }
  if (filters.max_sampling_date === null) {
    layerWhere.push('layer.sampling_date IS NULL');
  } else if (filters.max_sampling_date) {
    datasetWhere.push(startsOnOrBefore('ds.reference_period_start', p(filters.max_sampling_date)));
    layerWhere.push(startsOnOrBefore(effective.start, p(filters.max_sampling_date)));
  }
  if (filters.min_depth === null) {
    layerWhere.push('layer.min_depth IS NULL');
  } else if (filters.min_depth !== undefined) {
    datasetWhere.push(`(ds.soil_depth->>'max')::int >= ${p(filters.min_depth)}`);
    layerWhere.push(`${effective.maxDepth} >= ${p(filters.min_depth)}`);
  }
  if (filters.max_depth === null) {
    layerWhere.push('layer.max_depth IS NULL');
  } else if (filters.max_depth !== undefined) {
    datasetWhere.push(`(ds.soil_depth->>'min')::int <= ${p(filters.max_depth)}`);
    layerWhere.push(`${effective.minDepth} <= ${p(filters.max_depth)}`);
  }
  const depthRanges = filterDepthRangeSql('layer', 'ds', filters, filter.depthRangeSet);
  if (depthRanges) layerWhere.push(depthRanges);
  if (filters.horizons && filters.horizons.length > 0) {
    const nonNull = filters.horizons.filter(h => h !== null);
    const nullClause = filters.horizons.includes(null) ? ' OR layer.horizon IS NULL' : '';
    layerWhere.push(
      nonNull.length > 0 ? `(layer.horizon IN (${nonNull.map(h => p(h)).join(', ')})${nullClause})` : 'layer.horizon IS NULL',
    );
  }

  const outerWhere: string[] = [...datasetWhere];
  let soilPropertiesWhere: string = '';
  if (filters.soil_properties && filters.soil_properties.length > 0) {
    soilPropertiesWhere = ` AND slug IN (${filters.soil_properties.map(v => p(v)).join(', ')})`;
  }
  if (filters.licenses && filters.licenses.length > 0) {
    outerWhere.push(effectiveLicenseMatch('license.slug', 'base_agg.license', 'ds', filters.licenses.map(v => p(v)).join(', ')));
  }

  const activeSoilPropertiesCte = `,
          active_soil_properties AS MATERIALIZED (
            SELECT id, slug
            FROM ${schema}.soil_properties
            WHERE deleted_at IS NULL ${soilPropertiesWhere}
          )`;
  const layerWhereClause = layerWhere.length > 0 ? `WHERE ${layerWhere.join('\n          AND ')}` : '';
  // Per Filter Layer, per_layer has one row per (Dataset, Layer, Soil Property, procedure) of the matching
  // Observations instead of one per (Dataset, Layer); ADR 0091
  const perLayer = byFilterLayer
    ? {
        select: `soil_property.slug AS soil_property,
          obs.procedure_id`,
        join: `\n        CROSS JOIN LATERAL (SELECT DISTINCT o.procedure_id FROM ${schema}.observations o WHERE o.dataset_layer_id = dl.id) obs`,
        groupBy: ', soil_property.slug, obs.procedure_id',
      }
    : {
        select: `COUNT(DISTINCT dl.feature_id) AS feature_layer_count,
          ARRAY_AGG(DISTINCT soil_property.slug) AS prop_slugs`,
        join: '',
        groupBy: '',
      };
  const baseAgg = byFilterLayer
    ? {
        select: '\n          pl.soil_property,\n          proc.slug AS procedure,',
        join: `\n        LEFT JOIN ${schema}.procedures proc ON proc.id = pl.procedure_id`,
        groupBy: ', pl.soil_property, proc.slug',
      }
    : { select: '', join: '', groupBy: '' };

  const ctes = `
      WITH
      aoi AS MATERIALIZED (
        SELECT ugs.geom
        FROM ${schema}.user_geometry_subdivisions ugs WHERE ugs.user_geometry_id = ANY($1::uuid[])
      )
      ${aoiFeaturesCte}
      ${activeSoilPropertiesCte}
      -- per_layer: shrink the AOI's dataset_layers rows before joining layers and datasets
      -- (the planner underestimates the AOI row count, see the comment at the top of
      -- matchingDatasetLayersSql, and would probe layers once per raw row).
      -- Default: one row per (dataset, layer), with the number of distinct features
      -- (feature_layer_count) and the soil property slugs (prop_slugs). Summing
      -- feature_layer_count over a Dataset's rows gives its number of distinct
      -- (feature, layer) pairs, because each pair falls in exactly one layer group.
      -- byFilterLayer: one row per (dataset, layer, soil property, procedure) of the
      -- Observations, with procedure_id NULL for Observations that have none. A DatasetLayer
      -- with no Observation gives no row. There are more rows than in the default, so the
      -- joins in base_agg run more often. The LATERAL DISTINCT collapses the Observations of
      -- each DatasetLayer to its procedures before the GROUP BY, so far fewer rows reach it.
      , per_layer AS (
        SELECT
          dl.dataset_id,
          dl.layer_id,
          ${perLayer.select}
        FROM ${schema}.dataset_layers dl
        INNER JOIN active_soil_properties soil_property on dl.soil_property_id=soil_property.id${perLayer.join}
        WHERE dl.feature_id = ANY(ARRAY(SELECT id FROM ${featureSource})::uuid[])
        GROUP BY dl.dataset_id, dl.layer_id${perLayer.groupBy}
      )
      -- License rollup and layer-level filters on the collapsed set: layers is now
      -- probed once per distinct (dataset, layer) instead of once per raw row.
      -- datasets supplies the Dataset fallback for the filters and the aggregates.
      , base_agg AS (
        SELECT
          pl.dataset_id,
          layer.license,${baseAgg.select}
          ${aggregates(effective)}
        FROM per_layer pl
        INNER JOIN ${schema}.layers layer ON layer.id = pl.layer_id
        INNER JOIN ${schema}.datasets ds ON ds.id = pl.dataset_id${baseAgg.join}
        ${layerWhereClause}
        GROUP BY pl.dataset_id, layer.license${baseAgg.groupBy}
      )`;
  const from = `FROM base_agg
      INNER JOIN ${schema}.datasets ds ON ds.id = base_agg.dataset_id
      LEFT JOIN ${schema}.licenses license ON license.id = base_agg.license AND license.deleted_at IS NULL
      WHERE ${outerWhere.join('\n        AND ')}`;
  return { ctes, from, params };
};

/** Whether a Filter can match any Raster Layer: it has geometries and admits raster Datasets. */
const mayMatchRasterLayers = (filter: DataFilter): boolean => filter.geometryIds.length > 0 && isRasterTypeRequested(filter.parameters);

/**
 * The WITH clause, ending in CTE `surviving_layers`, of the Raster Layers a Filter matches among
 * Datasets in `statuses`: AOI footprint (masked by raster filters), depth, period, property, licence
 * and visibility. Shared by filterRaster and filterRasterLayers, so both select the same layers.
 */
const matchingRasterLayersSql = async (
  entityManager: EntityManager,
  filter: DataFilter,
  statuses: IngestionStatus[],
): Promise<{ ctes: string; params: any[] }> => {
  const { geometryIds, parameters: filters } = filter;
  const schema = process.env.POSTGRES_SCHEMA;

  const aoiCtes: CteDef[] = hasRasterFilters(filters)
    ? await timed('matchingRasterLayers.vectorMaskCtes', () => getVectorMaskCtes(entityManager, filter))
    : [{ name: 'aoi', sql: selectGeometryPiecesByIds(), materialized: true }];

  // AOI → layers goes through layer groups (ADR-0046), see aoiLayerGroupCtes
  const params: any[] = [];
  const p = (val: any) => {
    params.push(val);
    return `$${params.length}`;
  };
  const geometryIdsParam = p(geometryIds);

  const candidateWhere: string[] = [
    'ds.deleted_at IS NULL',
    datasetStatusIn(statuses, p),
    `ds.gis_datatype = ${p(GISDataType.RASTER)}`,
    'ds.spatial_extent && aoi_extent.geom',
    'rl.bbox && aoi_extent.geom',
    ...buildRasterLayerCriteria(filters, p, { depthRangeSet: filter.depthRangeSet }),
  ];

  const ctes = `
      WITH ${renderCtes(aoiCtes, geometryIdsParam)}
      -- One bbox for the cheap layer/dataset prefilter, without unioning the pieces.
      , aoi_extent AS MATERIALIZED (
        SELECT ST_Extent(geom)::geometry AS geom FROM aoi
      )
      , ${aoiLayerGroupCtes(schema!, filters, geometryIdsParam)}
      , candidate_layers AS MATERIALIZED (
        SELECT rl.id
        FROM ${schema}.raster_layers rl
        INNER JOIN ${schema}.datasets ds ON ds.id = rl.dataset_id
        -- A deleted File's layers are kept until the next Raster Load removes them, but never served
        INNER JOIN ${schema}.files f ON f.id = rl.file_id AND f.deleted_at IS NULL
        INNER JOIN ${schema}.soil_properties sp ON sp.id = rl.soil_property_id
        CROSS JOIN aoi_extent
        WHERE ${candidateWhere.join('\n          AND ')}
      )
      , surviving_layers AS MATERIALIZED (
        ${layersInAoiGroupsSql(schema!, 'SELECT id FROM candidate_layers')}
      )`;
  return { ctes, params };
};

/**
 * CTEs `fp_candidates` and `aoi_groups`: the layer groups (ADR-0046) with a footprint that meets an
 * `aoi` CTE of geometry pieces. Each footprint carries the group of layers referencing it, so the
 * spatial side yields ~1K group ids instead of millions of raster_layer_footprints rows. Shared by
 * coverage (filterRaster) and matchRasterLayers, so all raster paths resolve the same Raster Layers.
 * Shaped after EXPLAIN ANALYZE on a 990-piece country AOI:
 *  - fp_candidates: one bbox-only bitmap pass over raster_footprints for all AOI pieces at
 *    once (`&& ANY(ARRAY(...))` is only usable through a bitmap scan, which prefetches and
 *    visits each heap page once). It needs no geometry, so it never touches TOAST.
 *  - aoi_groups: the exact test, but only until the first footprint of each group really
 *    intersects (~93% of bbox hits do). The LIMIT stops the planner from decorrelating the
 *    LATERAL into a single all-footprints join, which tested ~300K footprints instead of ~1K.
 * Without raster filters, aoi is the user geometries' subdivision pieces, named by `geometryIdsParam`:
 * the exact test probes them through their GiST index, so each footprint is tested only against the
 * few pieces near it. With raster filters, aoi is the masked geometry, tested directly; its bbox pass
 * uses subdivided pieces, as one bbox around a spread-out mask lets in most footprints (France with
 * its overseas parts: 1.2M candidates, 36s, against 27K and 1.5s).
 * An EXISTS rather than a join, and the OFFSET 0 is load-bearing: it stops Postgres from
 * turning the EXISTS into a semi-join, so it stays a per-footprint subplan and the group's
 * footprint ids are always the driving side. As a join, a single-piece AOI (estimated rows=1)
 * let the planner drive from the piece instead: it enumerated every footprint under it through
 * the GiST index, once per group, and matched them against the ids.
 */
const aoiLayerGroupCtes = (schema: string, filters: FilterCriteria, geometryIdsParam: string): string => {
  const bboxPieces = hasRasterFilters(filters) ? 'SELECT ST_Subdivide(geom, 256) FROM aoi' : 'SELECT geom FROM aoi';
  const exactIntersectionTest = hasRasterFilters(filters)
    ? 'EXISTS (SELECT 1 FROM aoi WHERE ST_Intersects(aoi.geom, rf2.geom) OFFSET 0)'
    : `EXISTS (
            SELECT 1 FROM ${schema}.user_geometry_subdivisions ugs
            WHERE ugs.user_geometry_id = ANY(${geometryIdsParam}::uuid[])
              AND ugs.geom && rf2.geom
              AND ST_Intersects(ugs.geom, rf2.geom)
            OFFSET 0
          )`;
  return `fp_candidates AS MATERIALIZED (
        SELECT rf.layer_group_id, array_agg(rf.id) AS footprint_ids
        FROM ${schema}.raster_footprints rf
        WHERE rf.geom && ANY (ARRAY(${bboxPieces}))
          AND rf.layer_group_id IS NOT NULL
        GROUP BY rf.layer_group_id
      )
      , aoi_groups AS MATERIALIZED (
        SELECT c.layer_group_id
        FROM fp_candidates c
        CROSS JOIN LATERAL (
          SELECT 1
          FROM unnest(c.footprint_ids) AS f(id)
          INNER JOIN ${schema}.raster_footprints rf2 ON rf2.id = f.id
          WHERE ${exactIntersectionTest}
          LIMIT 1
        ) hit
      )`;
};

/**
 * Ids of the Raster Layers among `candidateIdsSql` that a group in aoiLayerGroupCtes' `aoi_groups`
 * reaches. IN rather than joins: with the planner's rows=1 estimates on the CTEs, joins became a
 * nested loop probing every (candidate layer, group) pair; IN gets two hash semi-joins.
 */
const layersInAoiGroupsSql = (schema: string, candidateIdsSql: string): string => `SELECT DISTINCT m.raster_layer_id AS id
        FROM ${schema}.raster_layer_group_members m
        WHERE m.layer_group_id IN (SELECT layer_group_id FROM aoi_groups)
          AND m.raster_layer_id IN (${candidateIdsSql})`;

/** The subdivision pieces of a filter's geometries, whose ids are bound at `geometryIds`. */
export const selectGeometryPiecesByIds = (geometryIds: string = ':geometryIds'): string => {
  const schema = process.env.POSTGRES_SCHEMA;
  return `SELECT ugs.geom
          FROM ${schema}.user_geometry_subdivisions ugs WHERE ugs.user_geometry_id = ANY(${geometryIds}::uuid[])`;
};
