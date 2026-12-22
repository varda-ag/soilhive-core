import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { onlineManager, QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router';
import { SAVED_SEARCHES_QUERY_KEY } from 'hooks/useSavedSearches';
import { SavedSearches } from '../../../src/pages/Profile/SavedSearches/SavedSearches';

// The page on the real React Query, hooks and table: only the requests are faked
const mockRequest = jest.fn();
jest.mock('../../../src/api-client', () => ({ useRequest: () => ({ request: mockRequest }) }));
jest.mock('../../../src/auth/AuthContextProvider', () => ({ useAuthContext: () => ({ isAuthenticated: true }) }));
jest.mock('hooks/useNotifications', () => ({ __esModule: true, default: () => ({ showNotification: jest.fn() }) }));
// Placed after each render, outside the test's act
jest.mock('react-tooltip', () => ({ Tooltip: () => null }));

const savedSearch = (id: string, name: string) => ({
  id,
  name,
  show_in_filter_panel: false,
  map_link: {
    filter_id: `full-${id}`,
    coverage_filter_id: `coverage-${id}`,
    bbox: [29.3, -11.7, 40.4, -1],
    selection_type: 'country',
    location_name: 'Tanzania',
    datasets: [],
    all_datasets: true,
    search: '',
    coverage_map: null,
  },
  area_m2: 945_087_000_000,
  parameters: { soil_properties: ['ph'] },
  created_at: '2026-11-17T12:09:21.000Z',
  updated_at: '2026-11-17T12:09:21.000Z',
});

const EMPTY = "You haven't saved any searches yet.";
const LOAD_FAILED = 'Your saved searches could not be loaded. Please try again later.';

// What the backend holds, and whether it answers the list
let stored: ReturnType<typeof savedSearch>[];
let isListFailing: boolean;

const renderPage = ({ alreadyRead }: { alreadyRead?: typeof stored } = {}) => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  if (alreadyRead) client.setQueryData(SAVED_SEARCHES_QUERY_KEY, alreadyRead);
  const { container } = render(
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <SavedSearches />
      </MemoryRouter>
    </QueryClientProvider>,
  );
  return { client, loader: () => container.querySelector('.LoaderOverlay') };
};

// React Query tells the page of a change in a timer, after the read has settled
const settle = (change: () => unknown) =>
  act(async () => {
    await change();
    await new Promise(resolve => setTimeout(resolve, 0));
  });

const listCalls = () => mockRequest.mock.calls.filter(([{ url, method }]) => method === 'GET' && url.endsWith('/saved-searches')).length;
const button = (name: string, index = 0) => screen.getAllByRole('button', { name })[index];

describe('SavedSearches, reading its lists', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    stored = [savedSearch('s1', 'pH in Tanzania'), savedSearch('s2', 'Vineyards')];
    isListFailing = false;
    mockRequest.mockImplementation(async ({ url, method, body }) => {
      const id = url.split('/saved-searches/')[1];
      if (method === 'DELETE') {
        stored = stored.filter(search => search.id !== id);
        return undefined;
      }
      if (method === 'PATCH') {
        stored = stored.map(search => (search.id === id ? { ...search, ...body } : search));
        return stored.find(search => search.id === id);
      }
      if (url.endsWith('/soil-properties')) return [{ id: 'ph', property_name: 'pH' }];
      if (!url.endsWith('/saved-searches')) return [];
      if (isListFailing) throw new Error('HTTP 500');
      return stored;
    });
  });

  afterEach(() => {
    onlineManager.setOnline(true);
  });

  it('keeps loading while offline, then lists the saved searches once back online', async () => {
    onlineManager.setOnline(false);
    const { loader } = renderPage();

    expect(mockRequest).not.toHaveBeenCalled();
    expect(screen.queryByText(EMPTY)).not.toBeInTheDocument();
    expect(loader()).toBeInTheDocument();

    await settle(() => onlineManager.setOnline(true));

    expect(await screen.findByText('pH in Tanzania')).toBeInTheDocument();
    expect(loader()).not.toBeInTheDocument();
  });

  it('keeps loading while the names of the filters wait for the connection, rather than saying "No filters"', async () => {
    onlineManager.setOnline(false);
    // The list was read before the connection went, e.g. by the map's filter panel
    const { loader } = renderPage({ alreadyRead: stored });

    expect(screen.queryByText('No filters')).not.toBeInTheDocument();
    expect(loader()).toBeInTheDocument();

    await settle(() => onlineManager.setOnline(true));

    expect(await screen.findAllByText('pH')).toHaveLength(2);
  });

  it('says the read failed when there is no list to show', async () => {
    isListFailing = true;
    renderPage();

    expect(await screen.findByText(LOAD_FAILED)).toBeInTheDocument();
    expect(screen.queryByText(EMPTY)).not.toBeInTheDocument();
  });

  it('keeps the list and the search box when reading it again fails', async () => {
    const { client } = renderPage();
    await screen.findByText('pH in Tanzania');

    isListFailing = true;
    await settle(() => client.invalidateQueries({ queryKey: SAVED_SEARCHES_QUERY_KEY }));

    expect(client.getQueryState(SAVED_SEARCHES_QUERY_KEY)?.status).toBe('error');
    expect(screen.queryByText(LOAD_FAILED)).not.toBeInTheDocument();
    expect(screen.getByText('pH in Tanzania')).toBeInTheDocument();
    expect(screen.getByPlaceholderText('Search by name or location')).toBeInTheDocument();
  });

  it('takes a deleted search off the list even when reading it again fails', async () => {
    renderPage();
    await screen.findByText('pH in Tanzania');

    isListFailing = true;
    fireEvent.click(button('Delete saved search'));
    fireEvent.click(button('Delete'));

    await waitFor(() => expect(listCalls()).toBe(2));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(screen.queryByText('pH in Tanzania')).not.toBeInTheDocument();
    expect(screen.getByText('Vineyards')).toBeInTheDocument();
  });

  it('shows a filter panel change even when reading the list again fails', async () => {
    renderPage();
    await screen.findByText('pH in Tanzania');

    isListFailing = true;
    fireEvent.click(button('Show this search in the filter panel'));

    await waitFor(() => expect(listCalls()).toBe(2));
    expect(await screen.findAllByRole('button', { name: 'Remove this search from the filter panel' })).toHaveLength(1);
  });
});
