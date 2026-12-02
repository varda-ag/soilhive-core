import { renderHook } from '@testing-library/react';
import { useMyAccessRequests } from 'hooks/useMyAccessRequests';
import { useApiQuery } from 'hooks/useApiQuery';

jest.mock('hooks/useApiQuery', () => ({ useApiQuery: jest.fn() }));

const refetch = jest.fn();
const mine = [
  {
    id: 'request-1',
    kind: 'access',
    requested_by: 'jane@example.com',
    capabilities: ['preview'],
    message: 'A soil project',
    status: 'pending',
    created_at: '2026-11-24T10:00:00.000Z',
    items: [
      { dataset: { slug: 'ds-a', name: 'Ds A' }, status: 'pending', granted: null, reason: null, decided_at: null },
      { dataset: { slug: 'ds-b', name: 'Ds B' }, status: 'denied', granted: null, reason: 'No', decided_at: '2026-11-24T11:00:00.000Z' },
    ],
  },
  // Another kind of User Request, which the plugin never sees
  {
    id: 'request-2',
    kind: 'wrong_data',
    requested_by: 'jane@example.com',
    capabilities: null,
    message: 'pH above 14',
    status: 'pending',
    created_at: '2026-11-25T10:00:00.000Z',
    items: [{ dataset: { slug: 'ds-a', name: 'Ds A' }, status: null, granted: null, reason: null, decided_at: null }],
  },
];

describe('useMyAccessRequests', () => {
  beforeEach(() => {
    (useApiQuery as jest.Mock).mockReturnValue({ data: mine, isLoading: false, isFetchedAfterMount: true, isError: false, refetch });
  });

  afterEach(() => {
    jest.clearAllMocks();
  });

  it("reads the user's own requests, without a toast or retries for a failed read", () => {
    renderHook(() => useMyAccessRequests());

    expect(useApiQuery).toHaveBeenCalledWith(
      expect.objectContaining({
        endpoint: '/user-requests/mine',
        method: 'GET',
        queryKey: ['access-requests', 'mine'],
        enabled: true,
        showErrorNotification: false,
        disableCache: true,
        retry: false,
      }),
    );
  });

  it('is loading, with no data, while a list cached from before is read again', () => {
    (useApiQuery as jest.Mock).mockReturnValue({ data: mine, isLoading: false, isFetchedAfterMount: false, isError: false, refetch });

    const { result } = renderHook(() => useMyAccessRequests());

    expect(result.current.isLoading).toBe(true);
    expect(result.current.data).toBeUndefined();
  });

  it('is loading on the first read', () => {
    (useApiQuery as jest.Mock).mockReturnValue({ data: undefined, isLoading: true, isFetchedAfterMount: false, isError: false, refetch });

    expect(renderHook(() => useMyAccessRequests()).result.current.isLoading).toBe(true);
  });

  it('is not loading while it refetches after that, e.g. once a request is sent', () => {
    (useApiQuery as jest.Mock).mockReturnValue({ data: mine, isLoading: false, isFetchedAfterMount: true, isError: false, refetch });

    expect(renderHook(() => useMyAccessRequests()).result.current.isLoading).toBe(false);
  });

  it('gives the plugin each Access Request, and no other kind, with the slug, the name and the status of its Datasets', () => {
    const { result } = renderHook(() => useMyAccessRequests());

    expect(result.current).toEqual({
      data: [
        {
          id: 'request-1',
          status: 'pending',
          createdAt: '2026-11-24T10:00:00.000Z',
          items: [
            { dataset: { slug: 'ds-a', name: 'Ds A' }, status: 'pending' },
            { dataset: { slug: 'ds-b', name: 'Ds B' }, status: 'denied' },
          ],
        },
      ],
      isLoading: false,
      isError: false,
      refetch,
    });
  });

  it('has no data after a failed read, also with a list cached from before', () => {
    (useApiQuery as jest.Mock).mockReturnValue({ data: mine, isLoading: false, isFetchedAfterMount: true, isError: true, refetch });

    const { result } = renderHook(() => useMyAccessRequests());

    expect(result.current.data).toBeUndefined();
    expect(result.current.isError).toBe(true);
  });
});
