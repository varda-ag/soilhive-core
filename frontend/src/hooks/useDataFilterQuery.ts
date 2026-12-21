import { useMemo } from 'react';
import type { BackendStoredDataFilter, DataFilterDTO } from 'types/backend';
import { isSameFilterContent } from '../domain/mapLink';
import { useApiQuery } from './useApiQuery';
import { useDebounce } from './useDebounce';

const NO_LINKED_FILTERS: BackendStoredDataFilter[] = [];

/**
 * The id of the Filter for `filters`, POSTed after `debounceTime`. While `filters` is the content of
 * one of `linked`, the Filters a Map link named (the page load's, or one opened in place since), that
 * Filter is used as it is and nothing is POSTed (docs/adr/0089).
 */
export function useDataFilterQuery(
  filters: DataFilterDTO,
  enabled: boolean = true,
  debounceTime: number = 500,
  linked: BackendStoredDataFilter[] = NO_LINKED_FILTERS,
) {
  const { value: debounced, isPending } = useDebounce({ filters, enabled }, debounceTime);
  const { filters: debouncedFilters, enabled: debouncedEnabled } = debounced;

  // The debounce window counts as loading — without this, isLoading is false for debounceTime
  // between when inputs change and when the query actually starts.
  const isDebouncePending = enabled && isPending;

  // The latest one first: a link opened in place may name a Filter of the same content as an older one
  const linkedFilter = useMemo(
    () => [...linked].reverse().find(filter => isSameFilterContent(debouncedFilters, filter.filter)),
    [debouncedFilters, linked],
  );
  const isLinked = !!linkedFilter;

  const { data, isLoading, isError } = useApiQuery<BackendStoredDataFilter, DataFilterDTO>({
    endpoint: '/data-filters',
    method: 'POST',
    body: debouncedFilters,
    queryKey: ['data-filter', debouncedFilters],
    enabled: !!debouncedFilters.geometries.length && debouncedEnabled && !isLinked,
  });

  if (isLinked && debouncedEnabled) {
    return { filterId: linkedFilter!.id, selectedFilters: linkedFilter, isLoading: isDebouncePending, isError: false };
  }

  return {
    filterId: data?.id,
    selectedFilters: data,
    isLoading: isLoading || isDebouncePending,
    isError,
  };
}
