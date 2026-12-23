import type { PluginFilterLayerTileProtocol, PluginVectorTileSource } from 'frontend-plugin-types';
import { httpClient } from '../api-client/httpClient';
import { buildApiUrl } from 'utilities/buildApiUrl';

const PROTOCOL: PluginFilterLayerTileProtocol = 'soilhive-filter-layer';
const PREFIX = `${PROTOCOL}://`;
const TILE_PATH = /^data-filters\/([^/?#]+)\/layers\/([^/?#]+)\/tiles\/(\d+)\/(\d+)\/(\d+)$/;

// Plugins pass these URLs to fetchFilterLayerTile through maplibregl.addProtocol (ADR 0095).
export function filterLayerTileSource(filterId: string, layerId: string): PluginVectorTileSource {
  return {
    type: 'vector',
    tiles: [`${PREFIX}data-filters/${encodeURIComponent(filterId)}/layers/${encodeURIComponent(layerId)}/tiles/{z}/{x}/{y}`],
    minzoom: 0,
    // A raster tile is 64 squares a side, so a square is about 10 m at zoom 16, and 38 m at 14.
    maxzoom: 16,
  };
}

// Decodes one path segment; undefined when it could leave its place in the path.
function decodeSegment(segment: string): string | undefined {
  let decoded: string;
  try {
    decoded = decodeURIComponent(segment);
  } catch {
    return undefined;
  }
  return decoded.includes('/') || decoded === '.' || decoded === '..' ? undefined : decoded;
}

// The API path of a tile URL; undefined for any URL that is not exactly one Filter Layer tile.
function tileApiPath(url: string): string | undefined {
  if (!url.startsWith(PREFIX)) return undefined;
  const match = TILE_PATH.exec(url.slice(PREFIX.length));
  if (!match) return undefined;
  const [, rawFilterId, rawLayerId, z, x, y] = match;
  const filterId = decodeSegment(rawFilterId);
  const layerId = decodeSegment(rawLayerId);
  if (filterId === undefined || layerId === undefined) return undefined;
  return `/data-filters/${encodeURIComponent(filterId)}/layers/${encodeURIComponent(layerId)}/tiles/${z}/${x}/${y}`;
}

// Sends the user's token, so the plugin never holds it. Only Filter Layer tiles can be read this way.
export async function fetchFilterLayerTile(url: string, signal?: AbortSignal): Promise<ArrayBuffer> {
  const path = tileApiPath(url);
  if (!path) throw new Error(`Not a Filter Layer tile URL: ${url}`);
  const blob = await httpClient<Blob | undefined>({ url: buildApiUrl(path), signal, isBlobResponse: true, showErrorNotification: false });
  // An empty tile (204) has no body.
  return blob ? blob.arrayBuffer() : new ArrayBuffer(0);
}
