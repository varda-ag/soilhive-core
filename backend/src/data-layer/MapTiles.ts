import { promisify } from 'util';
import { gunzip, gzip } from 'zlib';
import { MERCATOR_MAX_LATITUDE } from './SoilIndex';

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

export const EXTENT = 4096;
export const BUFFER = 64;

/** Below the detail zoom a tile is 2^6 = 64 cells a side. */
export const CELL_ZOOM_OFFSET = 6;

/**
 * A tile's extent as [west, south, east, north] in EPSG:4326, widened by `margin` tiles. Computed
 * here rather than by transforming ST_TileEnvelope: a widened edge tile reaches past ±180°, which
 * PROJ wraps to the far side of the globe. Clamped to the globe, and the top and bottom rows reach
 * the poles, matching tile coordinates, which place geometries beyond Web Mercator's latitudes there.
 */
/** The longitude of a tile column at zoom z; a fractional column is inside the tile. */
export const tileColumnLongitude = (z: number, column: number): number => (column / 2 ** z) * 360 - 180;

/** The latitude of a tile row at zoom z; a fractional row is inside the tile. */
export const tileRowLatitude = (z: number, row: number): number =>
  (Math.atan(Math.sinh(Math.PI * (1 - (2 * row) / 2 ** z))) * 180) / Math.PI;

export function tileLonLatBounds({ z, x, y }: TileAddress, margin = 0): [number, number, number, number] {
  const tiles = 2 ** z;
  const longitude = (column: number) => Math.min(Math.max(tileColumnLongitude(z, column), -180), 180);
  const latitude = (row: number) => tileRowLatitude(z, row);
  return [
    longitude(x - margin),
    y === tiles - 1 ? -90 : latitude(y + 1 + margin),
    longitude(x + 1 + margin),
    y === 0 ? 90 : latitude(y - margin),
  ];
}

/**
 * Whether a tile, widened by its render buffer, can hold anything of a Run with these bounds. A
 * tile outside them is answered without a query.
 */
export function tileTouchesBounds(tile: TileAddress, [west, south, east, north]: [number, number, number, number]): boolean {
  const [tileWest, tileSouth, tileEast, tileNorth] = tileLonLatBounds(tile, BUFFER / EXTENT);
  return tileWest <= east && tileEast >= west && tileSouth <= north && tileNorth >= south;
}

/**
 * A geometry brought inside Web Mercator's latitudes, so it can be projected: a point onto the
 * nearest edge, a polygon clipped at it. Without this, a geometry beyond them is clipped out of every
 * tile, and one at a pole fails the transform, and with it every tile it falls in.
 */
export const withinMercatorSql = (geometry: string): string =>
  `CASE WHEN ST_GeometryType(${geometry}) = 'ST_Point'
     THEN ST_SetSRID(ST_MakePoint(ST_X(${geometry}), LEAST(GREATEST(ST_Y(${geometry}), -${MERCATOR_MAX_LATITUDE}), ${MERCATOR_MAX_LATITUDE})), 4326)
     ELSE ST_ClipByBox2D(${geometry}, ST_MakeEnvelope(-180, -${MERCATOR_MAX_LATITUDE}, 180, ${MERCATOR_MAX_LATITUDE}, 4326))
   END`;

/** The MVT a tile query returned, or null when it holds no feature. */
export const mvtOrNull = (row: { mvt: Buffer | null } | undefined): Buffer | null => (row?.mvt && row.mvt.length > 0 ? row.mvt : null);

export const gzipTile = (mvt: Buffer): Promise<Buffer> => gzipAsync(mvt);
export const gunzipTile = (data: Buffer): Promise<Buffer> => gunzipAsync(data);
