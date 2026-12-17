import { act, renderHook, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { pluginAccessListKey, usePluginAccessListMutation, usePluginAccessLists } from 'hooks/usePluginAccessList';
import { useRequest } from '../../src/api-client';

jest.mock('../../src/api-client', () => ({ useRequest: jest.fn() }));
jest.mock('../../src/configuration/api', () => ({ BACKEND_BASE_URL: 'https://api.example.com' }));

const request = jest.fn(async ({ url }: { url: string }) => {
  if (url.includes('/plugins/broken/')) throw { status: 500, message: 'Boom' };
  return url.includes('/plugins/closed/') ? { restricted: true, emails: ['a@x.org'] } : { restricted: false, emails: [] };
});

let queryClient: QueryClient;
const wrapper = ({ children }: { children: React.ReactNode }) => <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>;

describe('usePluginAccessLists', () => {
  beforeEach(() => {
    queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    (useRequest as jest.Mock).mockReturnValue({ request });
  });

  afterEach(() => jest.clearAllMocks());

  it("reads each Plugin's list by pluginId, undefined for one that failed", async () => {
    const { result } = renderHook(() => usePluginAccessLists(['open', 'closed', 'broken']), { wrapper });

    await waitFor(() => expect(result.current.closed).toBeDefined());
    expect(result.current).toEqual({
      open: { restricted: false, emails: [] },
      closed: { restricted: true, emails: ['a@x.org'] },
      broken: undefined,
    });
    expect(request).toHaveBeenCalledWith({ url: 'https://api.example.com/plugins/open/entitlements', method: 'GET' });
  });

  it('reads nothing without pluginIds', () => {
    const { result } = renderHook(() => usePluginAccessLists([]), { wrapper });

    expect(result.current).toEqual({});
    expect(request).not.toHaveBeenCalled();
  });

  it('shares its cache entries with the single-list key', async () => {
    const { result } = renderHook(() => usePluginAccessLists(['closed']), { wrapper });

    await waitFor(() => expect(result.current.closed).toBeDefined());
    expect(queryClient.getQueryData(pluginAccessListKey('closed'))).toEqual({ restricted: true, emails: ['a@x.org'] });
  });
});

describe('usePluginAccessListMutation', () => {
  const put = jest.fn();

  beforeEach(() => {
    queryClient = new QueryClient();
    put.mockResolvedValue({ restricted: true, emails: [] });
    (useRequest as jest.Mock).mockReturnValue({ request: put });
  });

  it('PUTs the whole list to the plugin', async () => {
    const { result } = renderHook(() => usePluginAccessListMutation('my plugin'), { wrapper });

    await act(() => result.current.mutateAsync({ restricted: true, emails: [] }));

    expect(put).toHaveBeenCalledWith(
      expect.objectContaining({
        url: 'https://api.example.com/plugins/my%20plugin/entitlements',
        method: 'PUT',
        body: { restricted: true, emails: [] },
      }),
    );
  });
});
