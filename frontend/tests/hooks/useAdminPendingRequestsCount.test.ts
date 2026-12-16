import { renderHook } from '@testing-library/react';
import { useAdminPendingRequestsCount, useRefreshPendingRequestsCount } from 'hooks/useAdminPendingRequestsCount';
import { useApiQuery } from 'hooks/useApiQuery';

jest.mock('hooks/useApiQuery', () => ({ useApiQuery: jest.fn() }));

const invalidateQueries = jest.fn();
// The same client on each render, as in the app
const queryClient = { invalidateQueries };
jest.mock('@tanstack/react-query', () => ({
  ...jest.requireActual('@tanstack/react-query'),
  useQueryClient: () => queryClient,
}));

const accessRequest = (...statuses: string[]) => ({ kind: 'access', items: statuses.map(status => ({ status })) });

const mockList = (data: unknown[] | undefined) => {
  (useApiQuery as jest.Mock).mockReturnValue({ data, isLoading: false, isError: false });
};

describe('useAdminPendingRequestsCount', () => {
  afterEach(() => {
    jest.clearAllMocks();
  });

  it('reads only the pending requests, of every kind, fresh each time, with no error toast', () => {
    mockList([]);

    renderHook(() => useAdminPendingRequestsCount(true));

    expect(useApiQuery).toHaveBeenCalledWith(
      expect.objectContaining({
        endpoint: '/user-requests',
        parameters: [['status', 'pending']],
        queryKey: ['user-requests', 'admin', 'pending-count'],
        enabled: true,
        disableCache: true,
        showErrorNotification: false,
      }),
    );
  });

  it('does not read the requests when the user may not see them', () => {
    mockList(undefined);

    const { result } = renderHook(() => useAdminPendingRequestsCount(false));

    expect(useApiQuery).toHaveBeenCalledWith(expect.objectContaining({ enabled: false }));
    expect(result.current).toBe(0);
  });

  it('counts the pending Datasets of each Access Request and each request for more data', () => {
    mockList([accessRequest('pending', 'approved', 'pending'), accessRequest('pending'), { kind: 'more_data' }, { kind: 'more_data' }]);

    const { result } = renderHook(() => useAdminPendingRequestsCount(true));

    expect(result.current).toBe(5);
  });

  it('leaves out the kinds the app shows nowhere yet', () => {
    mockList([{ kind: 'wrong_data' }, { kind: 'suggestion' }, { kind: 'more_data' }]);

    const { result } = renderHook(() => useAdminPendingRequestsCount(true));

    expect(result.current).toBe(1);
  });

  it('is 0 while loading and when nothing is pending', () => {
    mockList(undefined);
    expect(renderHook(() => useAdminPendingRequestsCount(true)).result.current).toBe(0);

    mockList([]);
    expect(renderHook(() => useAdminPendingRequestsCount(true)).result.current).toBe(0);
  });
});

describe('useRefreshPendingRequestsCount', () => {
  afterEach(() => {
    jest.clearAllMocks();
  });

  it('reads the count again each time the list is read', () => {
    const { rerender } = renderHook(({ updatedAt }) => useRefreshPendingRequestsCount(updatedAt), { initialProps: { updatedAt: 1000 } });
    expect(invalidateQueries).toHaveBeenCalledTimes(1);
    expect(invalidateQueries).toHaveBeenCalledWith({ queryKey: ['user-requests', 'admin', 'pending-count'] });

    rerender({ updatedAt: 1000 });
    expect(invalidateQueries).toHaveBeenCalledTimes(1);

    rerender({ updatedAt: 2000 });
    expect(invalidateQueries).toHaveBeenCalledTimes(2);
  });

  it('does nothing before the list was ever read', () => {
    renderHook(() => useRefreshPendingRequestsCount(0));

    expect(invalidateQueries).not.toHaveBeenCalled();
  });
});
