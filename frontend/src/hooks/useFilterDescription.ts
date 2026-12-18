import { useMemo } from 'react';
import type { FilterCriteria, License } from 'types/backend';
import { describeFilter } from '../domain/mapDescription';
import { useApiQuery } from './useApiQuery';
import { useRaster } from './useRaster';
import { useSoilProperties } from './useSoilProperties';

/** The Filter description of `criteria`; undefined until they and the names it needs have loaded. */
export function useFilterDescription(criteria: FilterCriteria | undefined): string | undefined {
  const { data: soilProperties, isLoading: areSoilPropertiesLoading } = useSoilProperties();
  const { allCategories: rasterCategories, isLoading: areRasterCategoriesLoading } = useRaster();
  const { data: licenses, isLoading: areLicensesLoading } = useApiQuery<License[]>({
    endpoint: '/licenses',
    method: 'GET',
    queryKey: ['licenses'],
    enabled: true,
  });

  return useMemo(() => {
    if (!criteria || areSoilPropertiesLoading || areRasterCategoriesLoading || areLicensesLoading) return undefined;
    // A list that failed to load leaves its picks out, and licenses named by id
    return describeFilter(criteria, {
      soilProperties: soilProperties ?? [],
      rasterCategories: rasterCategories ?? [],
      licenses: licenses ?? [],
    });
  }, [criteria, soilProperties, rasterCategories, licenses, areSoilPropertiesLoading, areRasterCategoriesLoading, areLicensesLoading]);
}
