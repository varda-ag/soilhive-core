import type { BoundingBox } from 'types/backend';

export const TILE_SIZE = 256;
const MAX_LATITUDE = 85.0511287798;
const MAX_ZOOM = 9;
// Share of the map the bounding box may take at most
const FIT_RATIO = 0.8;
// So a single point still shows
const MIN_BOX_SIZE = 6;

export interface StaticMapTile {
  url: string;
  left: number;
  top: number;
}

export interface StaticMapBox {
  left: number;
  top: number;
  width: number;
  height: number;
}

export interface StaticMapView {
  tiles: StaticMapTile[];
  box: StaticMapBox | null;
}

export const openStreetMapTileUrl = (z: number, x: number, y: number) => `https://tile.openstreetmap.org/${z}/${x}/${y}.png`;

const lonToX = (lon: number, worldSize: number) => ((lon + 180) / 360) * worldSize;

const latToY = (lat: number, worldSize: number) => {
  const sin = Math.sin((Math.max(-MAX_LATITUDE, Math.min(MAX_LATITUDE, lat)) * Math.PI) / 180);
  return (0.5 - Math.log((1 + sin) / (1 - sin)) / (4 * Math.PI)) * worldSize;
};

// Rounded so the server and every browser write the same positions, whatever their Math.log
const round = (value: number) => Math.round(value * 100) / 100;

/**
 * The Web Mercator tiles covering a width × height map that fits the bounding box, and where the box
 * falls on it, in pixels. With no bounding box, the whole world at zoom 0.
 */
export function staticMapView(
  bbox: BoundingBox | null | undefined,
  width: number,
  height: number,
  tileUrl: (z: number, x: number, y: number) => string = openStreetMapTileUrl,
): StaticMapView {
  // West > east when the box crosses the antimeridian
  const extentAt = (worldSize: number) =>
    bbox && {
      x0: lonToX(bbox[0], worldSize),
      x1: lonToX(bbox[0] > bbox[2] ? bbox[2] + 360 : bbox[2], worldSize),
      y0: latToY(bbox[3], worldSize),
      y1: latToY(bbox[1], worldSize),
    };

  let zoom = 0;
  if (bbox) {
    for (let z = MAX_ZOOM; z > 0; z--) {
      const extent = extentAt(TILE_SIZE * 2 ** z)!;
      if (extent.x1 - extent.x0 <= width * FIT_RATIO && extent.y1 - extent.y0 <= height * FIT_RATIO) {
        zoom = z;
        break;
      }
    }
  }

  const tilesPerSide = 2 ** zoom;
  const worldSize = TILE_SIZE * tilesPerSide;
  const extent = extentAt(worldSize);
  const centreX = extent ? (extent.x0 + extent.x1) / 2 : worldSize / 2;
  let centreY = extent ? (extent.y0 + extent.y1) / 2 : worldSize / 2;
  // Keeps blank space beyond the poles out of the map
  if (worldSize >= height) centreY = Math.min(Math.max(centreY, height / 2), worldSize - height / 2);
  const originX = centreX - width / 2;
  const originY = centreY - height / 2;

  const tiles: StaticMapTile[] = [];
  const firstRow = Math.max(0, Math.floor(originY / TILE_SIZE));
  const lastRow = Math.min(tilesPerSide - 1, Math.floor((originY + height - 1) / TILE_SIZE));
  for (let column = Math.floor(originX / TILE_SIZE); column <= Math.floor((originX + width - 1) / TILE_SIZE); column++) {
    // Columns wrap around the world
    const x = ((column % tilesPerSide) + tilesPerSide) % tilesPerSide;
    for (let row = firstRow; row <= lastRow; row++) {
      tiles.push({ url: tileUrl(zoom, x, row), left: round(column * TILE_SIZE - originX), top: round(row * TILE_SIZE - originY) });
    }
  }

  let box: StaticMapBox | null = null;
  if (extent) {
    const boxWidth = Math.max(extent.x1 - extent.x0, MIN_BOX_SIZE);
    const boxHeight = Math.max(extent.y1 - extent.y0, MIN_BOX_SIZE);
    box = {
      left: round((extent.x0 + extent.x1) / 2 - boxWidth / 2 - originX),
      top: round((extent.y0 + extent.y1) / 2 - boxHeight / 2 - originY),
      width: round(boxWidth),
      height: round(boxHeight),
    };
  }

  return { tiles, box };
}
