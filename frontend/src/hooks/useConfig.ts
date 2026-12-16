import { useQueryClient } from '@tanstack/react-query';
import { useApiQuery } from './useApiQuery';
import { useApiMutation } from './useApiMutation';
import { useEntitlements } from './useEntitlementsHook';
import { Capability, EntitlementScope } from 'types/backend';
import { PLUGIN_CONFIG_ID_PATTERN } from './pluginConfigId';
import type { PluginConfigError } from 'frontend-plugin-types';

const getConfigEndpoint = (id: string) => `/configs/${id}`;

const MAX_RETRIES = 3;

// saveConfig refused: the caller can't write this host config
export class ConfigNotWritableError extends Error {
  constructor(id: string) {
    super(`Config "${id}" is not writable by this user`);
    this.name = 'ConfigNotWritableError';
  }
}

// saveConfig refused: the GET has not answered, so the save would overwrite what it never read
export class ConfigNotLoadedError extends Error {
  constructor(id: string) {
    super(`Config "${id}" has not loaded`);
    this.name = 'ConfigNotLoadedError';
  }
}

export const isConfigSaveRefusal = (error: unknown): error is ConfigNotWritableError | ConfigNotLoadedError =>
  error instanceof ConfigNotWritableError || error instanceof ConfigNotLoadedError;

// A 403 is final, e.g. a dashboard whose Datasets the user may not preview: retrying only delays the answer.
const retryConfig = (failureCount: number, error: unknown): boolean => {
  const { status } = (error ?? {}) as { status?: number };
  return status !== 403 && failureCount < MAX_RETRIES;
};

// The status and problem body of a failed GET. A 404 is no error: it reads as the default config.
const toConfigError = (error: unknown): PluginConfigError | undefined => {
  if (!error) {
    return undefined;
  }
  const { status, raw } = error as { status?: number; raw?: unknown };
  return { status: status ?? 0, body: raw };
};

const useConfig = <T>(id: string, defaultConfig?: T) => {
  const { can } = useEntitlements(EntitlementScope.CONFIGS);
  const queryClient = useQueryClient();
  const endpoint = getConfigEndpoint(id);
  const queryKey = [endpoint];
  const saveMutation = useApiMutation<T, unknown>({
    endpoint,
    method: 'PUT',
  });

  // Must not force authenticate: false — GET is entitlements-gated now, so a logged-in caller's
  // token needs to be sent when present (see ADR 0037).
  const {
    data,
    isLoading,
    isError,
    error: queryError,
  } = useApiQuery<T>({
    endpoint,
    method: 'GET',
    queryKey,
    enabled: !!id,
    retry: retryConfig,
    showErrorNotification: false,
    notFoundAsNull: true,
  });

  // Backfill top-level keys that are missing in fetched data, keeping stored values
  // where present. (data ?? defaultConfig handles the not-found / null case.)
  const isObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null;

  const config: T | undefined = isObject(data) && isObject(defaultConfig) ? { ...defaultConfig, ...data } : (data ?? defaultConfig);

  const saveConfig = async (newConfig: unknown): Promise<void> => {
    // A 404 has answered (data is null); loading, paused or failed has not
    if (isError || data === undefined) {
      throw new ConfigNotLoadedError(id);
    }
    const hasWrite = can(Capability.WRITE, id);
    // Attempt plugin: ids even without a grant yet — first access is claimed by PUT itself, and
    // refusing here would make that bootstrap unreachable from the UI (see ADR 0037).
    if (!hasWrite && !PLUGIN_CONFIG_ID_PATTERN.test(id)) {
      throw new ConfigNotWritableError(id);
    }

    // The PUT returns the stored config (the same body as GET), so it goes straight into the cache.
    const savedConfig = await saveMutation.mutateAsync(newConfig);
    // A GET still running may have read the server before the PUT: cancel it, or it overwrites the
    // saved config with the old one when it finishes.
    await queryClient.cancelQueries({ queryKey });
    queryClient.setQueryData(queryKey, savedConfig);
    if (!hasWrite) {
      // First-access bootstrap just succeeded — refresh the cached CONFIGS entitlements so `can`
      // reflects the new grant. Not awaited: only later can() checks need it. It never rejects:
      // React Query swallows refetch errors unless throwOnError is set.
      void queryClient.invalidateQueries({ queryKey: ['entitlements', EntitlementScope.CONFIGS] });
    }
  };

  return { config, isLoading, isError, error: toConfigError(queryError), saveConfig };
};

export default useConfig;
