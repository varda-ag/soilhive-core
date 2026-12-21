import { useMemo } from 'react';
import type { FilterCriteria, License } from 'types/backend';
import { describeFilter, type FilterNames } from '../domain/mapDescription';
import { useApiQuery } from './useApiQuery';
import { useRaster } from './useRaster';
import { useSoilProperties } from './useSoilProperties';

/** The names a Filter description needs; undefined until they have loaded. */
export function useFilterNames(): FilterNames | undefined {
  const { data: soilProperties, isLoading: areSoilPropertiesLoading } = useSoilProperties();
  const { allCategories: rasterCategories, isLoading: areRasterCategoriesLoading } = useRaster();
  const { data: licenses, isLoading: areLicensesLoading } = useApiQuery<License[]>({
    endpoint: '/licenses',
    method: 'GET',
    queryKey: ['licenses'],
    enabled: true,
  });

  return useMemo(() => {
    if (areSoilPropertiesLoading || areRasterCategoriesLoading || areLicensesLoading) return undefined;
    // A list that failed to load leaves its picks out, and licenses named by id
    return { soilProperties: soilProperties ?? [], rasterCategories: rasterCategories ?? [], licenses: licenses ?? [] };
  }, [soilProperties, rasterCategories, licenses, areSoilPropertiesLoading, areRasterCategoriesLoading, areLicensesLoading]);
}

/** The Filter description of `criteria`; undefined until they and the names it needs have loaded. */
export function useFilterDescription(criteria: FilterCriteria | undefined): string | undefined {
  const names = useFilterNames();
  return useMemo(() => (criteria && names ? describeFilter(criteria, names) : undefined), [criteria, names]);
}
