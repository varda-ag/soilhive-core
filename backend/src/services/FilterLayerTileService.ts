import { StatusCodes } from 'http-status-codes';
import { EntityManager } from 'typeorm';
import { validate as isUuid } from 'uuid';
import SoilDataStorage from '../data-layer/SoilDataStorage';
import {
  findRasterTileSource,
  findVectorTileLayer,
  RasterTileLayer,
  renderRasterTile,
  renderVectorTile,
  TileLayer,
  vectorLayerMatches,
  VectorTileLayer,
} from '../data-layer/FilterLayerTiles';
import { gzipTile, TileAddress, tileExists } from '../data-layer/MapTiles';
import { sampleRasterTile } from '../data-layer/RasterTiles';
import { DataFilter } from '../interfaces/DatasetFilter';
import { RequestData } from '../interfaces/RequestData';
import { Capability } from '../types/enums';
import { IngestionStatus } from '../types/data';
import { listedDatasetStatuses } from '../utils/auth';
import { runCancelableQuery } from '../utils/cancelable-query';
import { getEntityManager } from '../utils/data-source';
import { ErrorResponse } from '../utils/error';
import { CACHE_TTL_SPATIAL_MS, cachedCompute } from '../utils/query-cache';
import { tileLimit } from '../utils/tile-limit';
import { getFilterTilesDetailZoom } from '../utils/utils';
import EntitlementService from './EntitlementService';
import FilterService from './FilterService';

const sds = new SoilDataStorage();
const filterService = new FilterService();
const entitlementService = new EntitlementService();

/**
 * Runs a tile's query on its own pooled connection, cancelled when the client goes away. A tile
 * nobody waits for 30 s is not worth its connection: a map asks dozens at once.
 */
const runTileQuery = async (signal: AbortSignal | undefined, run: (entityManager: EntityManager) => Promise<Buffer | null>) =>
  runCancelableQuery(await getEntityManager(), signal, async transactionalEntityManager => {
    await transactionalEntityManager.query("SET LOCAL statement_timeout = '30s'");
    return run(transactionalEntityManager);
  });

/** Map tiles of the Filter Layers of a filter (docs/adr/0090). */
export default class FilterLayerTileService {
  /**
   * One tile of a Filter Layer as gzipped MVT, or null when nothing of the layer is in it, or when
   * the client went away. Runs under the node's tile limit, and its queries are cancelled when the
   * client goes away.
   */
  getTile = async (requestData: RequestData, filterId: string, layerId: string, tile: TileAddress): Promise<Buffer | null> => {
    if (!tileExists(tile)) {
      throw new ErrorResponse(`No tile ${tile.x}/${tile.y} at zoom ${tile.z}`, StatusCodes.BAD_REQUEST);
    }
    const { signal } = requestData;
    return tileLimit(async () => {
      // Panned away from while queued: nobody is waiting for it.
      if (signal?.aborted) {
        return null;
      }
      try {
        const filter = await filterService.getFilterById(requestData, filterId);
        const layer = await this.resolveLayer(requestData, filterId, filter, layerId);
        // Checked on every tile, uncached: a grant or a revocation takes effect at once
        await entitlementService.enforceDatasetEntitlements(requestData, [layer.datasetSlug], Capability.PREVIEW, { requireAll: true });
        const mvt =
          layer.kind === 'vector'
            ? await this.renderVector(filter, layer, tile, signal)
            : await this.renderRaster(filter, layer, tile, signal);
        return mvt ? await gzipTile(mvt) : null;
      } catch (error) {
        // Cancelled because the client went away; there is no one to report the error to.
        if (signal?.aborted) {
          return null;
        }
        throw error;
      }
    });
  };

  private renderVector = (filter: DataFilter, layer: VectorTileLayer, tile: TileAddress, signal?: AbortSignal): Promise<Buffer | null> =>
    runTileQuery(signal, entityManager => renderVectorTile(entityManager, filter, layer, tile, getFilterTilesDetailZoom()));

  private renderRaster = async (
    filter: DataFilter,
    layer: RasterTileLayer,
    tile: TileAddress,
    signal?: AbortSignal,
  ): Promise<Buffer | null> => {
    const values = await sampleRasterTile(layer.source, tile, signal);
    if (!values) {
      return null;
    }
    return runTileQuery(signal, entityManager => renderRasterTile(entityManager, filter, tile, values));
  };

  /**
   * The Filter Layer `layerId` names, when the filter lists it for the caller; else a 404. Cached: a
   * map asks it for every tile, and a Raster Layer's match costs as much as listing the filter's. A
   * filter's content never changes (docs/adr/0007), and the statuses in the key keep an admin's
   * LOADED Datasets from other callers.
   */
  private resolveLayer = (requestData: RequestData, filterId: string, filter: DataFilter, layerId: string): Promise<TileLayer> => {
    const statuses = listedDatasetStatuses(requestData.token);
    return cachedCompute(`filter-layer-tile:${filterId}:${layerId}:${statuses.join(',')}`, CACHE_TTL_SPATIAL_MS, () =>
      this.matchLayer(requestData, filter, layerId, statuses),
    );
  };

  private matchLayer = async (
    requestData: RequestData,
    filter: DataFilter,
    layerId: string,
    statuses: IngestionStatus[],
  ): Promise<TileLayer> => {
    const notFound = new ErrorResponse(`Layer '${layerId}' not found in the filter`, StatusCodes.NOT_FOUND);
    const pooledEntityManager = await getEntityManager();
    if (isUuid(layerId)) {
      // The same query as GET /data-filters/{filterId}/layers, so a map that just listed them hits the query cache
      const [rasterLayers, source] = await Promise.all([
        sds.filterRasterLayers(pooledEntityManager, filter, requestData.signal, statuses),
        findRasterTileSource(requestData.entityManager, layerId),
      ]);
      const listed = rasterLayers.find(layer => layer.id === layerId);
      if (!listed || !source) {
        throw notFound;
      }
      return { kind: 'raster', datasetSlug: listed.dataset_id, source };
    }
    const layer = await findVectorTileLayer(requestData.entityManager, layerId);
    if (!layer) {
      throw notFound;
    }
    // This one layer alone: listing all the filter's layers can outlast the statement timeout
    const matches = await runCancelableQuery(pooledEntityManager, requestData.signal, transactionalEntityManager =>
      vectorLayerMatches(transactionalEntityManager, filter, layer, statuses),
    );
    if (!matches) {
      throw notFound;
    }
    return layer;
  };
}
