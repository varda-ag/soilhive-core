import type { PluginFilterLayer, PluginQueryResult } from 'frontend-plugin-types';
import { useApiQuery } from './useApiQuery';

export function useFilterLayers(filterId: string | undefined): PluginQueryResult<PluginFilterLayer[]> {
  // encodeURIComponent keeps '.' and '..', and the browser would resolve them to another endpoint.
  const refused = filterId === '.' || filterId === '..';
  const { data, isLoading, isError } = useApiQuery<PluginFilterLayer[]>({
    endpoint: `/data-filters/${encodeURIComponent(filterId ?? '')}/layers`,
    method: 'GET',
    queryKey: ['data-filter-layers', filterId],
    enabled: !!filterId && !refused,
    // A missing filter is a 404; retrying won't change that.
    retry: false,
    // The plugin shows its own error.
    showErrorNotification: false,
  });

  return { data, isLoading, isError: isError || refused };
}
