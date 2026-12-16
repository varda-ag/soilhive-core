import { renderHook } from '@testing-library/react';
import { useApiQuery } from 'hooks/useApiQuery';
import { useApiMutation } from 'hooks/useApiMutation';
import { useEntitlements } from 'hooks/useEntitlementsHook';
import { Capability, EntitlementScope } from 'types/backend';
import useConfig, { ConfigNotLoadedError, ConfigNotWritableError } from 'hooks/useConfig';

jest.mock('hooks/useApiQuery', () => ({ useApiQuery: jest.fn() }));
jest.mock('hooks/useApiMutation', () => ({ useApiMutation: jest.fn() }));
jest.mock('hooks/useEntitlementsHook', () => ({ useEntitlements: jest.fn() }));

const invalidateQueries = jest.fn();
const setQueryData = jest.fn();
const cancelQueries = jest.fn().mockResolvedValue(undefined);
jest.mock('@tanstack/react-query', () => ({
  useQueryClient: jest.fn(() => ({ invalidateQueries, setQueryData, cancelQueries })),
}));

const useApiQueryMock = useApiQuery as jest.Mock;
const useApiMutationMock = useApiMutation as jest.Mock;
const useEntitlementsMock = useEntitlements as jest.Mock;

describe('useConfig', () => {
  const configId = 'plugin:acme:widget';
  const systemConfigId = 'theme';
  const mutateAsync = jest.fn();

  beforeEach(() => {
    useApiQueryMock.mockReturnValue({ data: { some: 'value' }, isLoading: false, isError: false });
    useApiMutationMock.mockReturnValue({ mutateAsync });
    mutateAsync.mockResolvedValue({ stored: true });
    invalidateQueries.mockResolvedValue(undefined);
  });

  afterEach(() => {
    jest.clearAllMocks();
  });

  it('checks entitlements scoped to CONFIGS', () => {
    useEntitlementsMock.mockReturnValue({ can: jest.fn().mockReturnValue(false) });

    renderHook(() => useConfig(configId));

    expect(useEntitlements).toHaveBeenCalledWith(EntitlementScope.CONFIGS);
  });

  it('saveConfig stores the PUT response in the config cache, with no refetch, when the caller already holds WRITE', async () => {
    const can = jest.fn().mockReturnValue(true);
    useEntitlementsMock.mockReturnValue({ can });

    const { result } = renderHook(() => useConfig(configId));
    await result.current.saveConfig({ updated: true });

    expect(can).toHaveBeenCalledWith(Capability.WRITE, configId);
    expect(mutateAsync).toHaveBeenCalledWith({ updated: true });
    expect(cancelQueries).toHaveBeenCalledWith({ queryKey: [`/configs/${configId}`] });
    expect(setQueryData).toHaveBeenCalledWith([`/configs/${configId}`], { stored: true });
    // Already had the grant, nothing changed on the entitlements side — no need to refetch it either.
    expect(invalidateQueries).not.toHaveBeenCalled();
  });

  it('saveConfig rejects and leaves the config cache alone when the PUT fails', async () => {
    useEntitlementsMock.mockReturnValue({ can: jest.fn().mockReturnValue(true) });
    mutateAsync.mockRejectedValue(new Error('HTTP 500'));

    const { result } = renderHook(() => useConfig(configId));

    await expect(result.current.saveConfig({ updated: true })).rejects.toThrow('HTTP 500');
    expect(setQueryData).not.toHaveBeenCalled();
  });

  // ADR 0037: a plugin's first PUT is how it claims WRITE on a fresh plugin: id (the backend's
  // atomic first-access bootstrap in ConfigService.putConfig). Gating on can() here — a pure
  // client-side read of grants that, by definition, can't exist yet for an unclaimed id — would
  // make that bootstrap unreachable from the UI: exactly the outcome the ADR rejects.
  it('saveConfig attempts the PUT for a plugin: id even without an existing WRITE grant, then refreshes the CONFIGS entitlements cache in the background', async () => {
    const can = jest.fn().mockReturnValue(false);
    useEntitlementsMock.mockReturnValue({ can });
    // Never settles: the new grant only matters to later can() checks, so the save must not wait for it.
    invalidateQueries.mockReturnValue(new Promise(() => {}));

    const { result } = renderHook(() => useConfig(configId));
    await result.current.saveConfig({ updated: true });

    expect(can).toHaveBeenCalledWith(Capability.WRITE, configId);
    expect(mutateAsync).toHaveBeenCalledWith({ updated: true });
    // The caller just self-granted WRITE on the backend — the cached CONFIGS entitlements
    // (fetched once and reused by can()) don't know about it yet without a refetch.
    expect(invalidateQueries).toHaveBeenCalledTimes(1);
    expect(invalidateQueries).toHaveBeenCalledWith({ queryKey: ['entitlements', EntitlementScope.CONFIGS] });
  });

  it('saveConfig throws ConfigNotWritableError, with no request, for a host id the caller lacks WRITE on: the backend has no bootstrap for it', async () => {
    const can = jest.fn().mockReturnValue(false);
    useEntitlementsMock.mockReturnValue({ can });

    const { result } = renderHook(() => useConfig(systemConfigId));
    await expect(result.current.saveConfig({ updated: true })).rejects.toBeInstanceOf(ConfigNotWritableError);

    expect(can).toHaveBeenCalledWith(Capability.WRITE, systemConfigId);
    expect(mutateAsync).not.toHaveBeenCalled();
    expect(setQueryData).not.toHaveBeenCalled();
    expect(invalidateQueries).not.toHaveBeenCalled();
  });

  it.each([
    ['still loading', { data: undefined, isLoading: true, isError: false }],
    ['failed', { data: undefined, isLoading: false, isError: true }],
    ['failed on a refetch, keeping the old data', { data: { some: 'value' }, isLoading: false, isError: true }],
  ])('saveConfig throws ConfigNotLoadedError, with no request, while the GET has %s, plugin ids included', async (_, query) => {
    useApiQueryMock.mockReturnValue(query);
    useEntitlementsMock.mockReturnValue({ can: jest.fn().mockReturnValue(true) });

    const { result } = renderHook(() => useConfig(configId));

    await expect(result.current.saveConfig({ updated: true })).rejects.toBeInstanceOf(ConfigNotLoadedError);
    expect(mutateAsync).not.toHaveBeenCalled();
  });

  it('saveConfig writes once a 404 has answered the GET (read as null)', async () => {
    useApiQueryMock.mockReturnValue({ data: null, isLoading: false, isError: false });
    useEntitlementsMock.mockReturnValue({ can: jest.fn().mockReturnValue(true) });

    const { result } = renderHook(() => useConfig(configId));
    await result.current.saveConfig({ updated: true });

    expect(mutateAsync).toHaveBeenCalledWith({ updated: true });
  });

  it('fetches GET /configs/{id} with the token when one exists, so an anonymous visit stays anonymous but a caller does not lose access to their own entitled configs', () => {
    useEntitlementsMock.mockReturnValue({ can: jest.fn().mockReturnValue(false) });

    renderHook(() => useConfig(configId));

    expect(useApiQuery).toHaveBeenCalledWith(
      expect.objectContaining({
        endpoint: `/configs/${configId}`,
        method: 'GET',
        notFoundAsNull: true,
      }),
    );
    // authenticate must not be forced false — GET is entitlements-gated, so a logged-in caller
    // (WRITE holder, or an admin) needs their token sent, not just EVERYONE's grants.
    expect(useApiQuery).not.toHaveBeenCalledWith(expect.objectContaining({ authenticate: false }));
  });
});
