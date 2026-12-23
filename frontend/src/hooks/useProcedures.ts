import type { PluginProcedure, PluginQueryResult } from 'frontend-plugin-types';
import { useApiQuery } from './useApiQuery';

export function useProcedures(): PluginQueryResult<PluginProcedure[]> {
  const { data, isLoading, isError } = useApiQuery<PluginProcedure[]>({
    endpoint: '/procedures',
    method: 'GET',
    queryKey: ['procedures'],
    enabled: true,
    // The plugin shows its own error.
    showErrorNotification: false,
  });

  return { data, isLoading, isError };
}
