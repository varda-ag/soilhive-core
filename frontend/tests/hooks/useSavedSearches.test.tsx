import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook } from '@testing-library/react';
import type { ReactNode } from 'react';
import { useApiQuery } from 'hooks/useApiQuery';
import { useSavedSearchDelete, useSavedSearches, useSavedSearchFilterPanelToggle } from 'hooks/useSavedSearches';
import { useRequest } from '../../src/api-client';

jest.mock('hooks/useApiQuery', () => ({ useApiQuery: jest.fn() }));
jest.mock('../../src/api-client', () => ({ useRequest: jest.fn() }));
jest.mock('../../src/configuration/api', () => ({ BACKEND_BASE_URL: 'https://api.example.com' }));

const request = jest.fn();
(useRequest as jest.Mock).mockReturnValue({ request });

const httpError = (status: number) => Object.assign(new Error(`HTTP ${status}`), { status });

// The real react-query, to see when a change resolves
const renderWithClient = <T,>(hook: () => T) => {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const invalidateQueries = jest.spyOn(queryClient, 'invalidateQueries');
  const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>;
  const { result } = renderHook(hook, { wrapper });
  return { result, invalidateQueries };
};

describe('useSavedSearches', () => {
  afterEach(() => {
    jest.clearAllMocks();
  });

  it('reads the list afresh on each visit, without the global toast', () => {
    (useApiQuery as jest.Mock).mockReturnValue({ data: [], isLoading: false, isFetchedAfterMount: true, isError: false });
    renderHook(() => useSavedSearches());

    expect(useApiQuery).toHaveBeenCalledWith({
      endpoint: '/saved-searches',
      method: 'GET',
      queryKey: ['saved-searches'],
      enabled: true,
      showErrorNotification: false,
      disableCache: true,
    });
  });

  it('shows no list cached from an earlier visit while it is read again', () => {
    (useApiQuery as jest.Mock).mockReturnValue({ data: [{ id: 'old' }], isLoading: false, isFetchedAfterMount: false, isError: false });

    expect(renderHook(() => useSavedSearches()).result.current).toEqual({ savedSearches: undefined, isLoading: true, isError: false });
  });

  it('gives no list after a failed read', () => {
    (useApiQuery as jest.Mock).mockReturnValue({ data: [{ id: 'old' }], isLoading: false, isFetchedAfterMount: true, isError: true });

    expect(renderHook(() => useSavedSearches()).result.current).toEqual({ savedSearches: undefined, isLoading: false, isError: true });
  });
});

describe('useSavedSearchFilterPanelToggle', () => {
  afterEach(() => {
    jest.clearAllMocks();
  });

  it('changes only show_in_filter_panel, without the global toast, then reads the list again', async () => {
    request.mockResolvedValue({});
    const { result, invalidateQueries } = renderWithClient(() => useSavedSearchFilterPanelToggle());

    await act(() => result.current.mutateAsync({ id: 'search/1', showInFilterPanel: true }));

    expect(request).toHaveBeenCalledWith({
      url: 'https://api.example.com/saved-searches/search%2F1',
      method: 'PATCH',
      body: { show_in_filter_panel: true },
      showErrorNotification: false,
    });
    expect(invalidateQueries).toHaveBeenCalledWith({ queryKey: ['saved-searches'] });
  });

  it('reads the list again after a failure too, and passes the failure on', async () => {
    request.mockRejectedValue(httpError(404));
    const { result, invalidateQueries } = renderWithClient(() => useSavedSearchFilterPanelToggle());

    await act(() => expect(result.current.mutateAsync({ id: 's1', showInFilterPanel: false })).rejects.toMatchObject({ status: 404 }));

    expect(invalidateQueries).toHaveBeenCalledWith({ queryKey: ['saved-searches'] });
  });
});

describe('useSavedSearchDelete', () => {
  afterEach(() => {
    jest.clearAllMocks();
  });

  it('deletes the Saved Search without a body or the global toast, then reads the list again', async () => {
    request.mockResolvedValue(null);
    const { result, invalidateQueries } = renderWithClient(() => useSavedSearchDelete());

    await act(() => result.current.mutateAsync('search/1'));

    expect(request).toHaveBeenCalledWith({
      url: 'https://api.example.com/saved-searches/search%2F1',
      method: 'DELETE',
      showErrorNotification: false,
    });
    expect(invalidateQueries).toHaveBeenCalledWith({ queryKey: ['saved-searches'] });
  });

  it('resolves only once the list has been read again', async () => {
    request.mockResolvedValue(null);
    const { result, invalidateQueries } = renderWithClient(() => useSavedSearchDelete());
    let finishRead!: () => void;
    invalidateQueries.mockReturnValueOnce(new Promise<void>(resolve => (finishRead = resolve)));

    let isResolved = false;
    let deletion!: Promise<void>;
    act(() => {
      deletion = result.current.mutateAsync('s1').then(() => {
        isResolved = true;
      });
    });
    await act(async () => {
      await Promise.resolve();
    });
    expect(isResolved).toBe(false);

    await act(async () => {
      finishRead();
      await deletion;
    });
    expect(isResolved).toBe(true);
  });
});
