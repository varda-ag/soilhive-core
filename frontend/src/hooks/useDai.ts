import { useState } from 'react';
import type { DataAvailabilityIndex } from '../types/backend';
import { useApiQuery } from './useApiQuery';
import { useDebounce } from './useDebounce';

export function useDai(
  filterId: string | undefined,
  bbox: [number, number, number, number] | undefined,
  resolution: number | undefined,
  enabled = true,
) {
  const { value: debounced, isPending } = useDebounce({ filterId, bbox, resolution, enabled }, 500);
  const { filterId: debouncedFilterId, bbox: debouncedBbox, resolution: debouncedResolution, enabled: debouncedEnabled } = debounced;

  const isDebouncePending = enabled && isPending;

  const query = new URLSearchParams({
    bbox: debouncedBbox ? debouncedBbox.join(',') : '',
    resolution: debouncedResolution !== undefined ? String(debouncedResolution) : '',
  }).toString();
  const {
    data: dai,
    isLoading,
    isError,
  } = useApiQuery<DataAvailabilityIndex>({
    endpoint: `/data-filters/${debouncedFilterId}/dai?${query}`,
    method: 'GET',
    queryKey: ['dai', debouncedFilterId, debouncedBbox, debouncedResolution],
    enabled: debouncedEnabled && !!debouncedBbox && debouncedBbox.length === 4 && !!debouncedResolution && !!debouncedFilterId,
    abortOnNewQuery: true,
  });

  // The last DAI that loaded is kept until the next one arrives, so the map's coverage changes once
  // from the old area to the new one instead of going blank while the new filter and DAI load (SP-5984).
  // Not when the new DAI failed: the last one is for another area or filter, so showing it would be wrong.
  const [lastDai, setLastDai] = useState<DataAvailabilityIndex | undefined>(dai);
  if (dai && dai !== lastDai) {
    setLastDai(dai);
  }

  return {
    dai: isError ? undefined : (dai ?? lastDai),
    isLoading: isLoading || isDebouncePending,
    isError,
  };
}
