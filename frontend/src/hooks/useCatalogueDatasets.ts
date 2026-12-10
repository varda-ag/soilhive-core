import { useMemo } from 'react';
import type { Dataset, License } from 'types/backend';
import { catalogueFilterOptions, catalogueStats, publishedDatasets, toCatalogueDatasets } from 'utilities/dataCatalogue';
import { useApiQuery } from './useApiQuery';
import { useSoilProperties } from './useSoilProperties';

// Shared with the server render, which fills it in advance (entry-server.tsx)
export const CATALOGUE_DATASETS_QUERY_KEY = ['catalogue', 'datasets'];

/** The Data catalogue's Datasets, read as a signed-out visitor so both routes show what the server rendered (docs/adr/0088) */
export function useCatalogueDatasets() {
  const { data, isLoading, isError } = useApiQuery<Dataset[]>({
    endpoint: '/datasets',
    method: 'GET',
    queryKey: CATALOGUE_DATASETS_QUERY_KEY,
    enabled: true,
    authenticate: false,
    showErrorNotification: false,
  });
  const { data: soilProperties } = useSoilProperties();
  // Names for the License filter's options
  const { data: licenses } = useApiQuery<License[]>({
    endpoint: '/licenses',
    method: 'GET',
    queryKey: ['licenses'],
    enabled: true,
    authenticate: false,
    showErrorNotification: false,
  });

  const published = useMemo(() => publishedDatasets(data), [data]);
  const datasets = useMemo(() => toCatalogueDatasets(published, soilProperties), [published, soilProperties]);
  const stats = useMemo(() => catalogueStats(published), [published]);
  const filterOptions = useMemo(() => catalogueFilterOptions(datasets, licenses), [datasets, licenses]);

  return { datasets, stats, filterOptions, isLoading, isError };
}
