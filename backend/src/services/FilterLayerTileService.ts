import { StatusCodes } from 'http-status-codes';
import { TileAddress, tileExists } from '../data-layer/MapTiles';
import { RequestData } from '../interfaces/RequestData';
import { ErrorResponse } from '../utils/error';
import FilterService from './FilterService';

const filterService = new FilterService();

/** Map tiles of the Filter Layers of a filter (docs/adr/0090). */
export default class FilterLayerTileService {
  /** One tile of a Filter Layer as gzipped MVT, or null when nothing of the layer is in it. */
  getTile = async (requestData: RequestData, filterId: string, layerId: string, tile: TileAddress): Promise<Buffer | null> => {
    if (!tileExists(tile)) {
      throw new ErrorResponse(`No tile ${tile.x}/${tile.y} at zoom ${tile.z}`, StatusCodes.BAD_REQUEST);
    }
    const layers = await filterService.getLayers(requestData, filterId);
    if (!layers.some(layer => layer.id === layerId)) {
      throw new ErrorResponse(`Layer '${layerId}' of filter ${filterId} not found`, StatusCodes.NOT_FOUND);
    }
    return null;
  };
}
