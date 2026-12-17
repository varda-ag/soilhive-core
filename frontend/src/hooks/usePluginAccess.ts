import type { PluginAccess } from 'frontend-plugin-types';
import { useApiQuery } from './useApiQuery';

// Whether the visitor may use a plugin, signed out too (ADR 0092). Refetched with every query on a sign-in change.
export function usePluginAccess(pluginId: string) {
  const { data, isLoading, isError, refetch } = useApiQuery<PluginAccess>({
    endpoint: `/plugins/${encodeURIComponent(pluginId)}/access`,
    method: 'GET',
    queryKey: ['plugin-access', pluginId],
    enabled: !!pluginId,
    disableCache: true,
    showErrorNotification: false,
  });
  return { data, isLoading, isError, refetch };
}
