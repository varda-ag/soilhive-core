import { renderHook } from '@testing-library/react';
import { useMyMoreDataRequestRows } from 'hooks/useMyMoreDataRequestRows';
import { useApiQuery } from 'hooks/useApiQuery';

jest.mock('hooks/useApiQuery', () => ({ useApiQuery: jest.fn() }));

const moreData = (id: string, overrides: object = {}) => ({
  id,
  kind: 'more_data',
  requested_by: 'jane@example.com',
  capabilities: null,
  location_name: 'Turin, Italy',
  filter_id: null,
  coverage_filter_id: null,
  requested_data: 'pH, Organic matter',
  message: 'A vineyard study',
  status: 'pending',
  reason: null,
  closed_at: null,
  created_at: '2026-11-26T10:00:00.000Z',
  items: [],
  ...overrides,
});

// GET /user-requests/mine, newest first
const mine = [
  moreData('request-4', { status: 'withdrawn', created_at: '2026-11-27T10:00:00.000Z' }),
  moreData('request-3'),
  // An Access Request, which this tab doesn't list
  {
    id: 'request-2',
    kind: 'access',
    requested_by: 'jane@example.com',
    capabilities: ['preview'],
    message: 'A land-restoration study',
    status: 'pending',
    created_at: '2026-11-25T10:00:00.000Z',
    items: [{ dataset: { slug: 'a', name: 'Dataset A' }, status: 'pending', granted: null, reason: null, decided_at: null }],
  },
  moreData('request-1', {
    location_name: 'Tanzania',
    status: 'finished',
    reason: 'Added the KALRO data',
    closed_at: '2026-11-25T09:00:00.000Z',
    created_at: '2026-11-24T10:00:00.000Z',
  }),
];

const mockQuery = (overrides: object = {}) =>
  (useApiQuery as jest.Mock).mockReturnValue({ data: mine, isLoading: false, isFetchedAfterMount: true, isError: false, ...overrides });

describe('useMyMoreDataRequestRows', () => {
  afterEach(() => {
    jest.clearAllMocks();
  });

  it("reads the user's own requests again on each visit, under the same key as the Private datasets tab, without a toast", () => {
    mockQuery();
    renderHook(() => useMyMoreDataRequestRows());

    expect(useApiQuery).toHaveBeenCalledWith(
      expect.objectContaining({
        endpoint: '/user-requests/mine',
        method: 'GET',
        queryKey: ['access-requests', 'mine'],
        showErrorNotification: false,
        disableCache: true,
      }),
    );
  });

  it('lists the requests for more data, newest first, without the withdrawn ones', () => {
    mockQuery();
    const { result } = renderHook(() => useMyMoreDataRequestRows());

    expect(result.current.rows.map(row => [row.id, row.status])).toEqual([
      ['request-3', 'pending'],
      ['request-1', 'finished'],
    ]);
  });

  it("keeps the place, what was asked for, the date and the admin's message", () => {
    mockQuery();
    const { result } = renderHook(() => useMyMoreDataRequestRows());

    expect(result.current.rows[1]).toEqual({
      id: 'request-1',
      locationName: 'Tanzania',
      requestedData: 'pH, Organic matter',
      createdAt: '2026-11-24T10:00:00.000Z',
      status: 'finished',
      reason: 'Added the KALRO data',
    });
  });

  it('shows the whole message as what was asked for on a request sent before SP-6097', () => {
    mockQuery({
      data: [moreData('old', { requested_data: null, message: 'Requested data: pH\n\nWhy: a study' })],
    });
    const { result } = renderHook(() => useMyMoreDataRequestRows());

    expect(result.current.rows[0].requestedData).toBe('Requested data: pH\n\nWhy: a study');
  });

  it('has no rows while loading, while a list cached from before is read again, or after a failed read', () => {
    mockQuery({ data: undefined, isLoading: true, isFetchedAfterMount: false });
    expect(renderHook(() => useMyMoreDataRequestRows()).result.current).toEqual({ rows: [], isLoading: true, isError: false });

    mockQuery({ isFetchedAfterMount: false });
    expect(renderHook(() => useMyMoreDataRequestRows()).result.current).toEqual({ rows: [], isLoading: true, isError: false });

    mockQuery({ isError: true });
    expect(renderHook(() => useMyMoreDataRequestRows()).result.current).toEqual({ rows: [], isLoading: false, isError: true });
  });
});
