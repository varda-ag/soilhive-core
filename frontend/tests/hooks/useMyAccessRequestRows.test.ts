import { renderHook } from '@testing-library/react';
import { useMyAccessRequestRows } from 'hooks/useMyAccessRequestRows';
import { useApiQuery } from 'hooks/useApiQuery';

jest.mock('hooks/useApiQuery', () => ({ useApiQuery: jest.fn() }));

const item = (slug: string, status: string | null, reason: string | null = null) => ({
  dataset: { slug, name: `Dataset ${slug.toUpperCase()}` },
  status,
  granted: null,
  reason,
  decided_at: reason ? '2026-11-24T11:00:00.000Z' : null,
});

// GET /user-requests/mine, newest first
const mine = [
  // Another kind of User Request, which this page doesn't list
  {
    id: 'request-3',
    kind: 'more_data',
    requested_by: 'jane@example.com',
    capabilities: null,
    message: 'pH in Kenya',
    status: 'pending',
    created_at: '2026-11-26T10:00:00.000Z',
    items: [],
  },
  {
    id: 'request-2',
    kind: 'access',
    requested_by: 'jane@example.com',
    capabilities: ['preview'],
    message: 'A land-restoration study',
    status: 'pending',
    created_at: '2026-11-25T10:00:00.000Z',
    items: [item('a', 'pending'), item('b', 'approved', 'Granted for a year'), item('c', 'pending'), item('d', 'withdrawn')],
  },
  {
    id: 'request-1',
    kind: 'access',
    requested_by: 'jane@example.com',
    capabilities: ['preview'],
    message: null,
    status: 'finished',
    created_at: '2026-11-24T10:00:00.000Z',
    items: [item('a', 'denied', 'Not for this use')],
  },
];

const mockQuery = (overrides: object = {}) =>
  (useApiQuery as jest.Mock).mockReturnValue({ data: mine, isLoading: false, isFetchedAfterMount: true, isError: false, ...overrides });

describe('useMyAccessRequestRows', () => {
  afterEach(() => {
    jest.clearAllMocks();
  });

  it("reads the user's own requests again on each visit, under the key a new request refreshes, without a toast", () => {
    mockQuery();
    renderHook(() => useMyAccessRequestRows());

    expect(useApiQuery).toHaveBeenCalledWith(
      expect.objectContaining({
        endpoint: '/user-requests/mine',
        method: 'GET',
        queryKey: ['access-requests', 'mine'],
        enabled: true,
        showErrorNotification: false,
        disableCache: true,
      }),
    );
  });

  it('lists one row per Dataset of the Access Requests, newest first, without the withdrawn ones', () => {
    mockQuery();
    const { result } = renderHook(() => useMyAccessRequestRows());

    expect(result.current.rows.map(row => [row.id, row.status])).toEqual([
      ['request-2/a', 'pending'],
      ['request-2/b', 'approved'],
      ['request-2/c', 'pending'],
      ['request-1/a', 'denied'],
    ]);
  });

  it("keeps the request's intended use and date, and each Dataset's answer from the admin", () => {
    mockQuery();
    const { result } = renderHook(() => useMyAccessRequestRows());

    expect(result.current.rows[1]).toEqual({
      id: 'request-2/b',
      requestId: 'request-2',
      datasetSlug: 'b',
      datasetName: 'Dataset B',
      message: 'A land-restoration study',
      createdAt: '2026-11-25T10:00:00.000Z',
      status: 'approved',
      reason: 'Granted for a year',
      otherPendingDatasetNames: ['Dataset A', 'Dataset C'],
    });
    expect(result.current.rows[3]).toMatchObject({ message: null, reason: 'Not for this use', otherPendingDatasetNames: [] });
  });

  it('names the other Datasets still pending in the same request, which deleting it withdraws too', () => {
    mockQuery();
    const { result } = renderHook(() => useMyAccessRequestRows());

    expect(result.current.rows[0].otherPendingDatasetNames).toEqual(['Dataset C']);
    expect(result.current.rows[2].otherPendingDatasetNames).toEqual(['Dataset A']);
  });

  it('has no rows while loading or after a failed read', () => {
    mockQuery({ data: undefined, isLoading: true, isFetchedAfterMount: false });
    expect(renderHook(() => useMyAccessRequestRows()).result.current).toEqual({ rows: [], isLoading: true, isError: false });

    mockQuery({ data: undefined, isError: true });
    expect(renderHook(() => useMyAccessRequestRows()).result.current).toEqual({ rows: [], isLoading: false, isError: true });
  });

  // From an earlier visit, or from the map's Access popup on the same key: an admin may have answered since
  it('is loading, with no rows, while a list cached from before is read again', () => {
    mockQuery({ isFetchedAfterMount: false });
    expect(renderHook(() => useMyAccessRequestRows()).result.current).toEqual({ rows: [], isLoading: true, isError: false });
  });

  it('has no rows after a failed read, also with a list cached from before', () => {
    mockQuery({ isError: true });
    expect(renderHook(() => useMyAccessRequestRows()).result.current).toEqual({ rows: [], isLoading: false, isError: true });
  });

  it('is not loading while the list is read again after a delete, so the table stays', () => {
    mockQuery();
    const { result } = renderHook(() => useMyAccessRequestRows());

    expect(result.current.isLoading).toBe(false);
    expect(result.current.rows).toHaveLength(4);
  });
});
