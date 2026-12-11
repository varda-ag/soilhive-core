import { StatusCodes } from 'http-status-codes';
import { validate as isUuid } from 'uuid';
import SoilDataStorage from '../data-layer/SoilDataStorage';
import { findVectorTileLayer, TileLayer } from '../data-layer/FilterLayerTiles';
import { TileAddress, tileExists } from '../data-layer/MapTiles';
import { DataFilter } from '../interfaces/DatasetFilter';
import { RequestData } from '../interfaces/RequestData';
import { Capability } from '../types/enums';
import { IngestionStatus } from '../types/data';
import { listedDatasetStatuses } from '../utils/auth';
import { getEntityManager } from '../utils/data-source';
import { ErrorResponse } from '../utils/error';
import { vectorLayerId } from '../utils/filterLayers';
import { CACHE_TTL_SPATIAL_MS, cachedCompute } from '../utils/query-cache';
import EntitlementService from './EntitlementService';
import FilterService from './FilterService';

const sds = new SoilDataStorage();
const filterService = new FilterService();
const entitlementService = new EntitlementService();

/** Map tiles of the Filter Layers of a filter (docs/adr/0090). */
export default class FilterLayerTileService {
  /** One tile of a Filter Layer as gzipped MVT, or null when nothing of the layer is in it. */
  getTile = async (requestData: RequestData, filterId: string, layerId: string, tile: TileAddress): Promise<Buffer | null> => {
    if (!tileExists(tile)) {
      throw new ErrorResponse(`No tile ${tile.x}/${tile.y} at zoom ${tile.z}`, StatusCodes.BAD_REQUEST);
    }
    const filter = await filterService.getFilterById(requestData, filterId);
    const layer = await this.resolveLayer(requestData, filterId, filter, layerId);
    // Checked on every tile, uncached: a grant or a revocation takes effect at once
    await entitlementService.enforceDatasetEntitlements(requestData, [layer.datasetSlug], Capability.PREVIEW, { requireAll: true });
    return null;
  };

  /**
   * The Filter Layer `layerId` names, when the filter lists it for the caller; else a 404. Cached:
   * the match costs as much as listing the filter's layers, and a map asks it for every tile. A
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
    // The same queries as GET /data-filters/{filterId}/layers, so a map that just listed them hits the query cache
    const pooledEntityManager = await getEntityManager();
    if (isUuid(layerId)) {
      const listed = (await sds.filterRasterLayers(pooledEntityManager, filter, requestData.signal, statuses)).find(
        layer => layer.id === layerId,
      );
      if (!listed) {
        throw notFound;
      }
      return { kind: 'raster', id: listed.id, datasetSlug: listed.dataset_id };
    }
    const layer = await findVectorTileLayer(requestData.entityManager, layerId);
    if (!layer) {
      throw notFound;
    }
    const listed = await sds.filterVectorLayers(pooledEntityManager, filter, requestData.signal, statuses);
    if (!listed.some(row => vectorLayerId(row.dataset_id, row.soil_property, row.procedure) === layer.id)) {
      throw notFound;
    }
    return layer;
  };
}
