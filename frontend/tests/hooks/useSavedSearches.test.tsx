import { act, renderHook, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import {
  useDeleteSavedSearch,
  useFilterPanelSavedSearches,
  useSavedSearches,
  useSavedSearchFilterPanelToggle,
  useSaveSearch,
} from 'hooks/useSavedSearches';
import { useAuthContext } from '../../src/auth/AuthContextProvider';

const mockRequest = jest.fn();
jest.mock('../../src/auth/AuthContextProvider', () => ({ useAuthContext: jest.fn() }));
jest.mock('../../src/api-client', () => ({ useRequest: () => ({ request: mockRequest }) }));
jest.mock('../../src/configuration/api', () => ({ BACKEND_BASE_URL: '/api/v1' }));

const savedMapLink = (filterId: string) => ({
  filter_id: filterId,
  coverage_filter_id: `${filterId}-coverage`,
  bbox: [35, -1, 37, 1],
  selection_type: 'drawn-polygon',
  location_name: null,
  datasets: [],
  all_datasets: false,
  search: '',
  coverage_map: true,
});
const savedSearch = (id: string, createdAt: string) => ({
  id,
  name: id,
  show_in_filter_panel: true,
  map_link: savedMapLink(id),
  area_m2: 1000,
  parameters: {},
  created_at: createdAt,
  updated_at: createdAt,
});
const older = savedSearch('old', '2026-12-01T10:00:00.000Z');
const newer = savedSearch('new', '2026-12-10T10:00:00.000Z');

const MAP_LINK = 'filterId=c&coverageFilterId=c-coverage&bbox=35,-1,37,1&selectionType=drawn-polygon&coverageMap=true';
const SAVED_MAP_LINK = savedMapLink('c');
const quiet = { showErrorNotification: false };

const renderWithClient = <T,>(hook: () => T) => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return renderHook(hook, { wrapper: ({ children }) => <QueryClientProvider client={client}>{children}</QueryClientProvider> });
};

const listCalls = () => mockRequest.mock.calls.filter(([config]) => config.method === 'GET').length;

describe('useSavedSearches', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    (useAuthContext as jest.Mock).mockReturnValue({ isAuthenticated: true });
    mockRequest.mockImplementation(async ({ method }) => (method === 'GET' ? [older, newer] : newer));
  });

  it("lists the signed-in user's saved searches, newest first", async () => {
    const { result } = renderWithClient(() => useSavedSearches());

    await waitFor(() => expect(result.current.data).toEqual([newer, older]));
    expect(mockRequest).toHaveBeenCalledWith({ url: '/api/v1/saved-searches', method: 'GET' });
  });

  it('lists in the filter panel only those kept there', async () => {
    const profileOnly = { ...older, show_in_filter_panel: false };
    mockRequest.mockImplementation(async () => [profileOnly, newer]);

    const { result } = renderWithClient(() => useFilterPanelSavedSearches());

    expect(result.current).toEqual([]);
    await waitFor(() => expect(result.current).toEqual([newer]));
  });

  it('asks for nothing for a guest', () => {
    (useAuthContext as jest.Mock).mockReturnValue({ isAuthenticated: false });

    const { result } = renderWithClient(() => useSavedSearches());

    expect(result.current.data).toBeUndefined();
    expect(mockRequest).not.toHaveBeenCalled();
  });

  it('creates a saved search, listed in the filter panel as asked, and lists again', async () => {
    const { result } = renderWithClient(() => ({ list: useSavedSearches(), save: useSaveSearch() }));
    await waitFor(() => expect(result.current.list.isSuccess).toBe(true));

    await act(() => result.current.save.mutateAsync({ name: 'My polygon', showInFilterPanel: true, mapLink: MAP_LINK }));

    expect(mockRequest).toHaveBeenCalledWith({
      url: '/api/v1/saved-searches',
      method: 'POST',
      body: { name: 'My polygon', show_in_filter_panel: true, map_link: SAVED_MAP_LINK },
      ...quiet,
    });
    await waitFor(() => expect(listCalls()).toBe(2));
  });

  it('writes the name, the filter panel choice and the search over the saved search with the given id', async () => {
    const { result } = renderWithClient(() => useSaveSearch());

    await act(() => result.current.mutateAsync({ id: 'old', name: 'Renamed', showInFilterPanel: false, mapLink: MAP_LINK }));

    expect(mockRequest).toHaveBeenCalledWith({
      url: '/api/v1/saved-searches/old',
      method: 'PATCH',
      body: { name: 'Renamed', show_in_filter_panel: false, map_link: SAVED_MAP_LINK },
      ...quiet,
    });
    expect(mockRequest).not.toHaveBeenCalledWith(expect.objectContaining({ method: 'POST' }));
  });

  it('writes over the one saved meanwhile for the same Filter, which the 409 names', async () => {
    mockRequest.mockImplementation(async ({ method }) => {
      if (method === 'POST') throw { status: 409, raw: { saved_search_id: 'other-tab' } };
      return newer;
    });
    const { result } = renderWithClient(() => useSaveSearch());

    await act(() => result.current.mutateAsync({ name: 'My polygon', showInFilterPanel: true, mapLink: MAP_LINK }));

    expect(mockRequest).toHaveBeenCalledWith({
      url: '/api/v1/saved-searches/other-tab',
      method: 'PATCH',
      body: { name: 'My polygon', show_in_filter_panel: true, map_link: SAVED_MAP_LINK },
      ...quiet,
    });
  });

  it('rejects with the error of a failed save, e.g. at the limit', async () => {
    mockRequest.mockImplementation(async ({ method }) => {
      if (method === 'POST') throw { status: 429 };
      return [];
    });
    const { result } = renderWithClient(() => useSaveSearch());

    await expect(
      act(() => result.current.mutateAsync({ name: 'My polygon', showInFilterPanel: false, mapLink: MAP_LINK })),
    ).rejects.toEqual({ status: 429 });
    expect(mockRequest).not.toHaveBeenCalledWith(expect.objectContaining({ method: 'PATCH' }));
  });

  it('saves nothing from a link with nothing to keep', async () => {
    const { result } = renderWithClient(() => useSaveSearch());

    await expect(act(() => result.current.mutateAsync({ name: 'x', showInFilterPanel: false, mapLink: 'filterId=c' }))).rejects.toThrow();
    expect(mockRequest).not.toHaveBeenCalled();
  });

  it('deletes a saved search, and lists again', async () => {
    const { result } = renderWithClient(() => ({ list: useSavedSearches(), remove: useDeleteSavedSearch() }));
    await waitFor(() => expect(result.current.list.isSuccess).toBe(true));

    await act(() => result.current.remove.mutateAsync('old'));

    expect(mockRequest).toHaveBeenCalledWith({ url: '/api/v1/saved-searches/old', method: 'DELETE', ...quiet });
    await waitFor(() => expect(listCalls()).toBe(2));
  });

  it('lists a saved search in the filter panel, or stops, changing nothing else, and lists again', async () => {
    const { result } = renderWithClient(() => ({ list: useSavedSearches(), toggle: useSavedSearchFilterPanelToggle() }));
    await waitFor(() => expect(result.current.list.isSuccess).toBe(true));

    await act(() => result.current.toggle.mutateAsync({ id: 'old', showInFilterPanel: false }));

    expect(mockRequest).toHaveBeenCalledWith({
      url: '/api/v1/saved-searches/old',
      method: 'PATCH',
      body: { show_in_filter_panel: false },
      ...quiet,
    });
    await waitFor(() => expect(listCalls()).toBe(2));
  });

  it('rejects with the error of a failed filter panel change, and lists again', async () => {
    mockRequest.mockImplementation(async ({ method }) => {
      if (method === 'PATCH') throw { status: 404 };
      return [older];
    });
    const { result } = renderWithClient(() => ({ list: useSavedSearches(), toggle: useSavedSearchFilterPanelToggle() }));
    await waitFor(() => expect(result.current.list.isSuccess).toBe(true));

    await expect(act(() => result.current.toggle.mutateAsync({ id: 'old', showInFilterPanel: true }))).rejects.toEqual({ status: 404 });
    await waitFor(() => expect(listCalls()).toBe(2));
  });
});
