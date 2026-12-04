// The server render, with the backend's answers faked. Under jsdom the page's modules read the
// backend's URL from window._env_ when loaded, and render's prefetch reads it from process.env
// (below). entry-server also sets up i18next when loaded, so it is imported only once both are ready.
(window as unknown as { _env_: Record<string, string> })._env_ = { BACKEND_BASE_URL: 'http://backend.test' };
jest.unmock('react-i18next');

const DATASETS = [
  {
    id: 'soil-survey',
    slug: 'soil-survey',
    name: 'Soil survey',
    status: 'PUBLISHED',
    visibility: 'public',
    gis_datatype: 'point',
    bbox: [10, 40, 12, 42],
  },
];

const answer = (body: unknown, status = 200) => ({ ok: status < 400, status, json: async () => body });

const fetchMock = jest.fn(async (url: string) => {
  if (url.endsWith('/datasets')) return answer(DATASETS);
  if (url.endsWith('/soil-properties')) return answer([]);
  return answer(null, 404);
});

const loadEntryServer = () => import('../src/entry-server');

// render reads the backend's URL from process.env on each call, as the server does
const backendUrl = process.env.BACKEND_BASE_URL;

beforeAll(() => {
  global.fetch = fetchMock as unknown as typeof fetch;
  process.env.BACKEND_BASE_URL = 'http://backend.test';
});

afterAll(() => {
  if (backendUrl === undefined) delete process.env.BACKEND_BASE_URL;
  else process.env.BACKEND_BASE_URL = backendUrl;
});

beforeEach(() => {
  fetchMock.mockClear();
});

describe('matchSSRRoute', () => {
  it.each([
    ['/datasets', '/datasets'],
    ['/datasets/', '/datasets'],
    ['/datasets/abc', '/datasets/:id'],
    ['/datasets/abc/', '/datasets/:id'],
    ['/', null],
    ['/data-catalogue', null],
    ['/datasets//', null],
    ['/datasets/abc/files', null],
  ])('matches %s to %s', async (pathname, pattern) => {
    const { matchSSRRoute } = await loadEntryServer();
    expect(matchSSRRoute(pathname)).toBe(pattern);
  });
});

describe('withoutTrailingSlash', () => {
  it.each([
    ['/datasets/', '/datasets'],
    ['/datasets', '/datasets'],
    ['/availability/', '/availability'],
    ['/', '/'],
    ['/datasets//', '/datasets/'],
  ])('reads %s as %s', async (pathname, path) => {
    const { withoutTrailingSlash } = await loadEntryServer();
    expect(withoutTrailingSlash(pathname)).toBe(path);
  });
});

describe('render', () => {
  it('renders /datasets/ as the Data catalogue, as /datasets', async () => {
    const { render } = await loadEntryServer();
    const result = await render('/datasets/');

    expect(result).toMatchObject({ html: expect.stringContaining('Soil survey') });
    expect(result).toMatchObject({ head: expect.stringContaining('rel="canonical"') });
  });

  it('reads the dataset of /datasets/abc/ as that of /datasets/abc', async () => {
    const { render } = await loadEntryServer();

    // The backend has no such dataset, so the page sends the visitor home
    expect(await render('/datasets/abc/')).toEqual({ redirect: '/' });
    expect(fetchMock).toHaveBeenCalledWith('http://backend.test/datasets/abc', expect.anything());
  });
});
