import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook } from '@testing-library/react';
import type { ReactNode } from 'react';
import { useUserRequestWithdraw } from 'hooks/useUserRequestWithdraw';
import { useRequest } from '../../src/api-client';

jest.mock('../../src/api-client', () => ({ useRequest: jest.fn() }));
jest.mock('../../src/configuration/api', () => ({ BACKEND_BASE_URL: 'https://api.example.com' }));

const request = jest.fn();
(useRequest as jest.Mock).mockReturnValue({ request });

const httpError = (status: number) => Object.assign(new Error(`HTTP ${status}`), { status });

// The real react-query, to see when the deletion resolves
const renderWithdraw = () => {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const invalidateQueries = jest.spyOn(queryClient, 'invalidateQueries');
  const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>;
  const { result } = renderHook(() => useUserRequestWithdraw(), { wrapper });
  return { result, invalidateQueries };
};

describe('useUserRequestWithdraw', () => {
  afterEach(() => {
    jest.clearAllMocks();
  });

  it('deletes the request without a body or the global toast, then reads the list again', async () => {
    request.mockResolvedValue(null);
    const { result, invalidateQueries } = renderWithdraw();

    await act(() => result.current.mutateAsync('request/1'));

    expect(request).toHaveBeenCalledWith({
      url: 'https://api.example.com/user-requests/request%2F1',
      method: 'DELETE',
      showErrorNotification: false,
    });
    expect(invalidateQueries).toHaveBeenCalledWith({ queryKey: ['access-requests', 'mine'] });
  });

  it('resolves only once the list has been read again', async () => {
    request.mockResolvedValue(null);
    const { result, invalidateQueries } = renderWithdraw();
    let finishRead!: () => void;
    invalidateQueries.mockReturnValueOnce(new Promise<void>(resolve => (finishRead = resolve)));

    let isResolved = false;
    let deletion!: Promise<void>;
    act(() => {
      deletion = result.current.mutateAsync('request-1').then(() => {
        isResolved = true;
      });
    });
    await act(async () => {
      await Promise.resolve();
    });
    expect(isResolved).toBe(false);

    finishRead();
    await act(() => deletion);
    expect(isResolved).toBe(true);
  });

  // An admin answered it meanwhile: the list on screen is out of date
  it('passes a refusal on to the page, and reads the list again all the same', async () => {
    request.mockRejectedValue(httpError(409));
    const { result, invalidateQueries } = renderWithdraw();

    await act(async () => {
      await expect(result.current.mutateAsync('request-1')).rejects.toMatchObject({ status: 409 });
    });

    expect(invalidateQueries).toHaveBeenCalledWith({ queryKey: ['access-requests', 'mine'] });
  });
});
