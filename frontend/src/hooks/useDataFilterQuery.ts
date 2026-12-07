import { useMemo } from 'react';
import type { BackendStoredDataFilter, DataFilterDTO } from 'types/backend';
import { isSameFilterContent } from '../domain/mapLink';
import { useApiQuery } from './useApiQuery';
import { useDebounce } from './useDebounce';

/**
 * The id of the Filter for `filters`, POSTed after `debounceTime`. While `filters` is the content of
 * `linked`, a Filter a Map link named, that Filter is used as it is and nothing is POSTed (docs/adr/0089).
 */
export function useDataFilterQuery(
  filters: DataFilterDTO,
  enabled: boolean = true,
  debounceTime: number = 500,
  linked?: BackendStoredDataFilter,
) {
  const { value: debounced, isPending } = useDebounce({ filters, enabled }, debounceTime);
  const { filters: debouncedFilters, enabled: debouncedEnabled } = debounced;

  // The debounce window counts as loading — without this, isLoading is false for debounceTime
  // between when inputs change and when the query actually starts.
  const isDebouncePending = enabled && isPending;

  const isLinked = useMemo(() => !!linked && isSameFilterContent(debouncedFilters, linked.filter), [debouncedFilters, linked]);

  const { data, isLoading, isError } = useApiQuery<BackendStoredDataFilter, DataFilterDTO>({
    endpoint: '/data-filters',
    method: 'POST',
    body: debouncedFilters,
    queryKey: ['data-filter', debouncedFilters],
    enabled: !!debouncedFilters.geometries.length && debouncedEnabled && !isLinked,
  });

  if (isLinked && debouncedEnabled) {
    return { filterId: linked!.id, selectedFilters: linked, isLoading: isDebouncePending, isError: false };
  }

  return {
    filterId: data?.id,
    selectedFilters: data,
    isLoading: isLoading || isDebouncePending,
    isError,
  };
}
