import { promisify } from 'util';
import { gunzip, gzip } from 'zlib';

const gzipAsync = promisify(gzip);
const gunzipAsync = promisify(gunzip);

/** A map tile in the XYZ scheme ST_TileEnvelope uses. */
export interface TileAddress {
  z: number;
  x: number;
  y: number;
}

/** Whether the tile is on its zoom's grid: at zoom z, x and y run from 0 to 2^z - 1. */
export const tileExists = ({ z, x, y }: TileAddress): boolean => x < 2 ** z && y < 2 ** z;

export const gzipTile = (mvt: Buffer): Promise<Buffer> => gzipAsync(mvt);
export const gunzipTile = (data: Buffer): Promise<Buffer> => gunzipAsync(data);
