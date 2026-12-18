import { renderHook } from '@testing-library/react';
import { useApiQuery } from 'hooks/useApiQuery';
import { usePluginAccess } from 'hooks/usePluginAccess';

jest.mock('hooks/useApiQuery', () => ({ useApiQuery: jest.fn() }));

const useApiQueryMock = useApiQuery as jest.Mock;

describe('usePluginAccess', () => {
  afterEach(() => {
    jest.clearAllMocks();
  });

  it("asks the core about the plugin, quietly: a refusal is the plugin's to show", () => {
    useApiQueryMock.mockReturnValue({ data: undefined, isLoading: true, isError: false, refetch: jest.fn() });

    renderHook(() => usePluginAccess('my plugin'));

    expect(useApiQuery).toHaveBeenCalledWith(
      expect.objectContaining({
        endpoint: '/plugins/my%20plugin/access',
        method: 'GET',
        queryKey: ['plugin-access', 'my plugin'],
        enabled: true,
        disableCache: true,
        showErrorNotification: false,
      }),
    );
  });

  it('asks nothing without a pluginId', () => {
    useApiQueryMock.mockReturnValue({ data: undefined, isLoading: false, isError: false, refetch: jest.fn() });

    renderHook(() => usePluginAccess(''));

    expect(useApiQuery).toHaveBeenCalledWith(expect.objectContaining({ enabled: false }));
  });

  it('returns only the PluginQueryResult fields', () => {
    const refetch = jest.fn();
    useApiQueryMock.mockReturnValue({ data: { allowed: false, restricted: true }, isLoading: false, isError: false, refetch, status: 'x' });

    const { result } = renderHook(() => usePluginAccess('demo'));

    expect(result.current).toEqual({ data: { allowed: false, restricted: true }, isLoading: false, isError: false, refetch });
  });
});
