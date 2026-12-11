import type GeoTIFF from 'geotiff';
import type { GeoTIFFImage } from 'geotiff';
import { LRUCache } from 'lru-cache';
import proj4 from 'proj4';
import { GdalCLI } from '../utils/GdalCLI';
import { log } from '../utils/logger';
import { getErrorMessage } from '../utils/error';
import { nodataFromImage, openTiff } from '../utils/raster';
import { CELL_ZOOM_OFFSET, TileAddress, tileTouchesBounds } from './MapTiles';
import { gridFromImage, isWgs84, nodataPredicate, PixelGrid, resolveCrs } from './RasterPixels';

/** Cells per side of a raster tile: the tile is drawn as this many squares squared, at most (docs/adr/0090). */
export const RASTER_TILE_CELLS = 2 ** CELL_ZOOM_OFFSET;

// How long a File's presigned URL stays valid, and how long its open handle is kept: shorter, so no
// read goes through an expired URL
const URL_LIFETIME_S = 30 * 60;
const HANDLE_TTL_MS = 10 * 60_000;
// An evicted handle is closed this much later, so a read that took it just before finishes first
const CLOSE_GRACE_MS = 60_000;

const WGS84 = 'EPSG:4326';

/** A Raster Layer's File, as its tiles read it. */
export interface RasterTileSource {
  filePath: string;
  /** files.metadata.wkt: the native CRS (ADR 0026). */
  wkt: string | null;
  /** 1-based. */
  band: number;
  nodataValue: number | null;
  /** [west, south, east, north] in EPSG:4326. */
  bbox: [number, number, number, number];
}

interface OpenedRaster {
  tiff: GeoTIFF;
  /** The full image, then its overviews, finest first. */
  images: GeoTIFFImage[];
  /** The full image's grid; an overview's covers the same extent with fewer pixels. */
  grid: PixelGrid;
  crs: string;
}

const opened = new LRUCache<string, Promise<OpenedRaster>>({
  max: 256,
  ttl: HANDLE_TTL_MS,
  dispose: raster => {
    setTimeout(() => {
      raster
        .then(({ tiff }) => {
          tiff.close();
        })
        .catch(() => {});
    }, CLOSE_GRACE_MS).unref();
  },
});

const openRaster = (filePath: string, wkt: string | null): Promise<OpenedRaster> => {
  let raster = opened.get(filePath);
  if (!raster) {
    raster = (async () => {
      const tiff = await openTiff(filePath, URL_LIFETIME_S);
      const count = await tiff.getImageCount();
      const images = await Promise.all(Array.from({ length: count }, (_, i) => tiff.getImage(i)));
      // Masks are images too; an overview is as wide as the full image's own ratio says, so sort by width
      images.sort((a, b) => b.getWidth() - a.getWidth());
      return { tiff, images, grid: gridFromImage(images[0]!), crs: await resolveCrs(filePath, wkt, images[0]!) };
    })();
    // A File that failed to open is tried again on the next tile
    raster.catch(() => opened.delete(filePath));
    opened.set(filePath, raster);
  }
  return raster;
};

/** The EPSG:4326 centres of a tile's cells, row by row from the north-west, as [lon, lat]. */
export const cellCentres = ({ z, x, y }: TileAddress): [number, number][] => {
  const tiles = 2 ** z;
  const centres: [number, number][] = [];
  for (let row = 0; row < RASTER_TILE_CELLS; row++) {
    const tileRow = y + (row + 0.5) / RASTER_TILE_CELLS;
    const lat = (Math.atan(Math.sinh(Math.PI * (1 - (2 * tileRow) / tiles))) * 180) / Math.PI;
    for (let col = 0; col < RASTER_TILE_CELLS; col++) {
      const lon = ((x + (col + 0.5) / RASTER_TILE_CELLS) / tiles) * 360 - 180;
      centres.push([lon, lat]);
    }
  }
  return centres;
};

/**
 * The image to read, by index into `resolutions` (pixel sizes, finest first): the coarsest no
 * coarser than a cell, so each cell still reads its own pixel; the full image when every one is.
 */
export const pickImage = (resolutions: number[], cellSize: number): number => {
  let picked = 0;
  resolutions.forEach((resolution, i) => {
    if (resolution <= cellSize) picked = i;
  });
  return picked;
};

/** EPSG:4326 points in `crs`. proj4 reads WKT itself; GDAL is spawned only for a CRS it cannot read. */
const toCrs = async (points: [number, number][], crs: string): Promise<[number, number][]> => {
  if (isWgs84(crs)) return points;
  let converter: proj4.Converter;
  try {
    converter = proj4(WGS84, crs);
  } catch (error) {
    log.warn('proj4 cannot read a raster CRS; reprojecting with GDAL', { error: getErrorMessage(error) });
    return GdalCLI.transformPoints(WGS84, points, crs);
  }
  return points.map(point => {
    try {
      return converter.forward(point) as [number, number];
    } catch {
      // Outside the projection's domain
      return [Number.NaN, Number.NaN];
    }
  });
};

/**
 * The value of each cell of a tile, row by row from the north-west: the pixel at the cell's centre,
 * or null for nodata or outside the raster. Null when no cell has a value. A tile outside `bbox`
 * opens no file. Cell centres are reprojected to the File's native CRS (ADR 0026), and the pixels
 * are read in one window of the coarsest image that still has a pixel per cell.
 */
export async function sampleRasterTile(
  source: RasterTileSource,
  tile: TileAddress,
  signal?: AbortSignal,
): Promise<(number | null)[] | null> {
  if (!tileTouchesBounds(tile, source.bbox)) {
    return null;
  }
  const { images, grid, crs } = await openRaster(source.filePath, source.wkt);
  const centres = await toCrs(cellCentres(tile), crs);

  // A cell's size in native units, across the middle row
  const middle = (RASTER_TILE_CELLS / 2) * RASTER_TILE_CELLS;
  const cellSize = Math.abs(centres[middle + RASTER_TILE_CELLS - 1]![0] - centres[middle]![0]) / (RASTER_TILE_CELLS - 1);
  const resolutions = images.map(image => Math.abs(grid.resX) * (grid.width / image.getWidth()));
  const image = images[pickImage(resolutions, Number.isFinite(cellSize) ? cellSize : 0)]!;
  const width = image.getWidth();
  const height = image.getHeight();
  const resX = (grid.resX * grid.width) / width;
  const resY = (grid.resY * grid.height) / height;

  const pixels = centres.map(([cx, cy]) => {
    const col = Math.floor((cx - grid.originX) / resX);
    const row = Math.floor((cy - grid.originY) / resY);
    return col >= 0 && col < width && row >= 0 && row < height ? { col, row } : null;
  });
  const inside = pixels.filter(pixel => pixel !== null);
  if (inside.length === 0) {
    return null;
  }
  const left = Math.min(...inside.map(pixel => pixel.col));
  const top = Math.min(...inside.map(pixel => pixel.row));
  const right = Math.max(...inside.map(pixel => pixel.col)) + 1;
  const bottom = Math.max(...inside.map(pixel => pixel.row)) + 1;
  const sample = source.band - 1;
  const data = (await image.readRasters({ window: [left, top, right, bottom], samples: [sample], signal }))[0] as ArrayLike<number>;

  const float32 = images[0]!.getSampleFormat(sample) === 3 && images[0]!.getBitsPerSample(sample) === 32;
  // raster_layers.nodata_value is an int column, so the File's own marker is honoured too
  const isNodata = nodataPredicate([source.nodataValue, nodataFromImage(images[0]!)], float32);
  const values = pixels.map(pixel => {
    if (!pixel) return null;
    const value = data[(pixel.row - top) * (right - left) + (pixel.col - left)]!;
    return isNodata(value) ? null : value;
  });
  return values.some(value => value !== null) ? values : null;
}
