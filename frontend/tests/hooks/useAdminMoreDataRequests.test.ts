import { renderHook } from '@testing-library/react';
import { useAdminMoreDataRequests } from 'hooks/useAdminMoreDataRequests';
import { useApiQuery } from 'hooks/useApiQuery';
import { useRefreshPendingRequestsCount } from 'hooks/useAdminPendingRequestsCount';
import type { MoreDataUserRequestAdminView } from 'types/backend';

jest.mock('hooks/useApiQuery', () => ({ useApiQuery: jest.fn() }));
jest.mock('hooks/useAdminPendingRequestsCount', () => ({ useRefreshPendingRequestsCount: jest.fn() }));

const request = (id: string, createdAt: string, overrides: Partial<MoreDataUserRequestAdminView> = {}): MoreDataUserRequestAdminView => ({
  id,
  kind: 'more_data',
  requested_by: `${id}@example.com`,
  requester_name: null,
  location_name: 'My polygon',
  requested_data: 'pH, Organic matter',
  message: 'A soil carbon study',
  filter_id: 'filter-1',
  coverage_filter_id: 'coverage-1',
  status: 'pending',
  reason: null,
  closed_at: null,
  admin_notes: null,
  created_at: createdAt,
  ...overrides,
});

const mockList = (data: MoreDataUserRequestAdminView[] | undefined, state = {}) => {
  (useApiQuery as jest.Mock).mockReturnValue({ data, isLoading: false, isError: false, ...state });
};

describe('useAdminMoreDataRequests', () => {
  afterEach(() => {
    jest.clearAllMocks();
  });

  it('reads every pending request for more data and the latest others, fresh each time', () => {
    mockList([]);

    renderHook(() => useAdminMoreDataRequests());

    expect(useApiQuery).toHaveBeenCalledWith(
      expect.objectContaining({
        endpoint: '/user-requests',
        parameters: [
          ['kind', 'more_data'],
          ['status', 'all'],
        ],
        queryKey: ['user-requests', 'admin', 'more_data'],
        disableCache: true,
      }),
    );
  });

  it('lists the pending ones first, newest first in each group', () => {
    mockList([
      request('closed-new', '2026-12-08T10:00:00.000Z', { status: 'finished' }),
      request('pending-old', '2026-12-01T10:00:00.000Z'),
      request('withdrawn', '2026-12-05T10:00:00.000Z', { status: 'withdrawn' }),
      request('pending-new', '2026-12-07T10:00:00.000Z'),
    ]);

    const { result } = renderHook(() => useAdminMoreDataRequests());

    expect(result.current.rows.map(row => row.id)).toEqual(['pending-new', 'pending-old', 'closed-new', 'withdrawn']);
  });

  it("names the requester by their email when they gave no name, and links the place to the requester's map", () => {
    mockList([request('r1', '2026-12-01T10:00:00.000Z', { requester_name: '  ', location_name: 'Nakuru' })]);

    const { result } = renderHook(() => useAdminMoreDataRequests());

    expect(result.current.rows[0]).toMatchObject({
      requesterName: 'r1@example.com',
      email: 'r1@example.com',
      locationName: 'Nakuru',
      mapLinkSearch: 'filterId=filter-1&coverageFilterId=coverage-1&selectionType=drawn-polygon&locationName=Nakuru',
      requestedData: 'pH, Organic matter',
      message: 'A soil carbon study',
    });
  });

  it('links no map when the request has no Filter, and lets the full Filter stand in for a missing coverage one', () => {
    mockList([
      request('no-filter', '2026-12-02T10:00:00.000Z', { filter_id: null, coverage_filter_id: null }),
      request('no-coverage', '2026-12-01T10:00:00.000Z', { coverage_filter_id: null }),
    ]);

    const { result } = renderHook(() => useAdminMoreDataRequests());

    expect(result.current.rows[0].mapLinkSearch).toBeNull();
    expect(result.current.rows[1].mapLinkSearch).toContain('filterId=filter-1&coverageFilterId=filter-1&');
  });

  it('shows the whole message as the requested data of a request sent before they were apart', () => {
    const message = 'Requested data: pH\n\nWhy: A soil carbon study';
    mockList([request('old', '2026-12-01T10:00:00.000Z', { requested_data: null, message })]);

    const { result } = renderHook(() => useAdminMoreDataRequests());

    expect(result.current.rows[0]).toMatchObject({ requestedData: message, message: null });
  });

  it('keeps the rows of a list that only failed to be read again', () => {
    mockList([request('r1', '2026-12-01T10:00:00.000Z')], { isError: true });

    const { result } = renderHook(() => useAdminMoreDataRequests());

    expect(result.current.isError).toBe(false);
    expect(result.current.rows).toHaveLength(1);
  });

  it('says it failed when nothing could be read', () => {
    mockList(undefined, { isError: true });

    const { result } = renderHook(() => useAdminMoreDataRequests());

    expect(result.current.isError).toBe(true);
  });

  it("has the sidebar's count of pending requests read again each time the list is read", () => {
    (useApiQuery as jest.Mock).mockReturnValue({ data: [], dataUpdatedAt: 1234, isLoading: false, isError: false });

    renderHook(() => useAdminMoreDataRequests());

    expect(useRefreshPendingRequestsCount).toHaveBeenCalledWith(1234);
  });
});
