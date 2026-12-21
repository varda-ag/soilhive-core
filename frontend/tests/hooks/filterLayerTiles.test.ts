import { fetchFilterLayerTile, filterLayerTileSource } from 'hooks/filterLayerTiles';
import { getToken } from '../../src/auth/tokenStore';
import { refreshAccessToken } from '../../src/auth/tokenRefresher';

jest.mock('configuration/api', () => ({
  ...jest.requireActual('configuration/api'),
  BACKEND_BASE_URL: 'https://api.example/api/v1',
}));
jest.mock('../../src/auth/tokenStore', () => ({ getToken: jest.fn() }));
jest.mock('../../src/auth/tokenRefresher', () => ({ refreshAccessToken: jest.fn(), endSession: jest.fn() }));

const getTokenMock = getToken as jest.Mock;
const refreshMock = refreshAccessToken as jest.Mock;
const fetchMock = jest.fn();

const TILE_URL = 'soilhive-filter-layer://data-filters/f1/layers/ds-a%3Aph%3Ah2o/tiles/3/4/5';
const API_URL = 'https://api.example/api/v1/data-filters/f1/layers/ds-a%3Aph%3Ah2o/tiles/3/4/5';

function mockResponse(status: number, bytes?: Uint8Array): Response {
  const headers: Record<string, string> = { 'Content-Type': 'application/vnd.mapbox-vector-tile' };
  return {
    ok: status >= 200 && status < 300,
    status,
    statusText: '',
    headers: { get: (name: string) => headers[name] ?? null },
    json: async () => ({ detail: 'error' }),
    blob: async () => ({ arrayBuffer: async () => bytes!.buffer }),
  } as unknown as Response;
}

const authHeader = (callIndex: number): string | undefined =>
  (fetchMock.mock.calls[callIndex][1].headers as Record<string, string>).Authorization;

beforeEach(() => {
  jest.clearAllMocks();
  global.fetch = fetchMock as unknown as typeof fetch;
  getTokenMock.mockReturnValue('tok');
});

describe('fetchFilterLayerTile', () => {
  it("fetches the tile from the API with the user's token and returns its bytes", async () => {
    fetchMock.mockResolvedValueOnce(mockResponse(200, new Uint8Array([1, 2, 3])));

    const data = await fetchFilterLayerTile(TILE_URL);

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0][0]).toBe(API_URL);
    expect(authHeader(0)).toBe('Bearer tok');
    expect(Array.from(new Uint8Array(data))).toEqual([1, 2, 3]);
  });

  it('passes the abort signal to the request', async () => {
    fetchMock.mockResolvedValueOnce(mockResponse(200, new Uint8Array([1])));
    const controller = new AbortController();

    await fetchFilterLayerTile(TILE_URL, controller.signal);

    expect(fetchMock.mock.calls[0][1].signal).toBe(controller.signal);
  });

  it('returns an empty buffer for an empty tile (204)', async () => {
    fetchMock.mockResolvedValueOnce(mockResponse(204));

    const data = await fetchFilterLayerTile(TILE_URL);

    expect(data.byteLength).toBe(0);
  });

  it('rejects when the user may not preview the dataset (403)', async () => {
    fetchMock.mockResolvedValueOnce(mockResponse(403));

    await expect(fetchFilterLayerTile(TILE_URL)).rejects.toMatchObject({ status: 403 });
  });

  it('refreshes the token and retries once on a 401', async () => {
    refreshMock.mockResolvedValue({ outcome: 'renewed', token: 'fresh' });
    fetchMock.mockResolvedValueOnce(mockResponse(401)).mockResolvedValueOnce(mockResponse(200, new Uint8Array([7])));

    const data = await fetchFilterLayerTile(TILE_URL);

    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(authHeader(1)).toBe('Bearer fresh');
    expect(Array.from(new Uint8Array(data))).toEqual([7]);
  });

  it.each([
    ['another scheme', 'https://api.example/api/v1/data-filters/f1/layers/l1/tiles/3/4/5'],
    ['a .. segment', 'soilhive-filter-layer://data-filters/f1/layers/../tiles/3/4/5'],
    ['an encoded .. segment', 'soilhive-filter-layer://data-filters/%2E%2E/layers/l1/tiles/3/4/5'],
    ['a . segment', 'soilhive-filter-layer://data-filters/./layers/l1/tiles/3/4/5'],
    ['an encoded slash in a segment', 'soilhive-filter-layer://data-filters/f1/layers/..%2F..%2Fdatasets/tiles/3/4/5'],
    ['a query string', `${TILE_URL}?x=1`],
    ['a fragment', `${TILE_URL}#x`],
    ['another path', 'soilhive-filter-layer://datasets/x'],
    ['a non-numeric zoom', 'soilhive-filter-layer://data-filters/f1/layers/l1/tiles/z/4/5'],
    ['a malformed escape', 'soilhive-filter-layer://data-filters/%E0%A4%A/layers/l1/tiles/3/4/5'],
  ])('refuses %s without a request', async (_name, url) => {
    await expect(fetchFilterLayerTile(url)).rejects.toThrow('Not a Filter Layer tile URL');
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe('filterLayerTileSource', () => {
  it('builds a vector source on the soilhive-filter-layer scheme, ids encoded and placeholders kept', () => {
    expect(filterLayerTileSource('f1', 'ds-a:ph:h2o')).toEqual({
      type: 'vector',
      tiles: ['soilhive-filter-layer://data-filters/f1/layers/ds-a%3Aph%3Ah2o/tiles/{z}/{x}/{y}'],
      minzoom: 0,
      maxzoom: 14,
    });
  });

  it('builds URLs that fetchFilterLayerTile accepts', async () => {
    fetchMock.mockResolvedValueOnce(mockResponse(204));
    const template = filterLayerTileSource('f1', 'ds-a:ph:h2o').tiles[0];

    await fetchFilterLayerTile(template.replace('{z}/{x}/{y}', '3/4/5'));

    expect(fetchMock.mock.calls[0][0]).toBe(API_URL);
  });
});
