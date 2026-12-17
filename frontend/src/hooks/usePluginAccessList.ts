import { useQueries } from '@tanstack/react-query';
import type { PluginAccessList } from 'types/plugins';
import { useRequest } from '../api-client';
import { BACKEND_BASE_URL } from '../configuration/api';
import { useApiQuery } from './useApiQuery';
import { useApiMutation } from './useApiMutation';

export const pluginAccessListKey = (pluginId: string | undefined) => ['plugin-access-list', pluginId];

const endpoint = (pluginId: string) => `/plugins/${encodeURIComponent(pluginId)}/entitlements`;

// For queryClient.fetchQuery and useQueries, which share the cache entries of usePluginAccessList
export const pluginAccessListUrl = (pluginId: string) => `${BACKEND_BASE_URL}${endpoint(pluginId)}`;

// A Plugin's access list, for admins (ADR 0092). Reads nothing without a pluginId, when the Plugin didn't load.
export function usePluginAccessList(pluginId: string | undefined) {
  return useApiQuery<PluginAccessList>({
    endpoint: endpoint(pluginId ?? ''),
    method: 'GET',
    queryKey: pluginAccessListKey(pluginId),
    enabled: !!pluginId,
    disableCache: true,
  });
}

// The access lists of several Plugins, by pluginId; undefined while one loads or when it failed
export function usePluginAccessLists(pluginIds: string[]): Record<string, PluginAccessList | undefined> {
  const { request } = useRequest<PluginAccessList>();
  const results = useQueries({
    queries: pluginIds.map(pluginId => ({
      queryKey: pluginAccessListKey(pluginId),
      queryFn: () => request({ url: pluginAccessListUrl(pluginId), method: 'GET' }),
      staleTime: 0,
    })),
  });
  return Object.fromEntries(pluginIds.map((pluginId, index) => [pluginId, results[index]?.data ?? undefined]));
}

export function usePluginAccessListMutation(pluginId: string) {
  return useApiMutation<PluginAccessList, PluginAccessList>({
    endpoint: endpoint(pluginId),
    method: 'PUT',
  });
}
