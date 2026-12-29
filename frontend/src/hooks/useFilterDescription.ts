import { useMemo } from 'react';
import type { FilterCriteria, License } from 'types/backend';
import { describeFilter, groupFilter, type FilterGroups, type FilterNames } from '../domain/mapDescription';
import { useApiQuery } from './useApiQuery';
import { useRaster } from './useRaster';
import { useSoilProperties } from './useSoilProperties';

/** The names a Filter description needs; undefined until they have loaded, or failed to. */
export function useFilterNames(): FilterNames | undefined {
  const { data: soilProperties, isPending: areSoilPropertiesPending } = useSoilProperties();
  const { allCategories: rasterCategories, isError: isRasterError } = useRaster();
  const { data: licenses, isPending: areLicensesPending } = useApiQuery<License[]>({
    endpoint: '/licenses',
    method: 'GET',
    queryKey: ['licenses'],
    enabled: true,
  });

  // Pending, not loading: a read waiting for the connection is not "loading", and has no names yet
  const areRasterCategoriesPending = !rasterCategories && !isRasterError;

  return useMemo(() => {
    if (areSoilPropertiesPending || areRasterCategoriesPending || areLicensesPending) return undefined;
    // A list that failed to load leaves its picks out, and licenses named by id
    return { soilProperties: soilProperties ?? [], rasterCategories: rasterCategories ?? [], licenses: licenses ?? [] };
  }, [soilProperties, rasterCategories, licenses, areSoilPropertiesPending, areRasterCategoriesPending, areLicensesPending]);
}

/** The Filter description of `criteria`; undefined until they and the names it needs have loaded. */
export function useFilterDescription(criteria: FilterCriteria | undefined): string | undefined {
  const names = useFilterNames();
  return useMemo(() => (criteria && names ? describeFilter(criteria, names) : undefined), [criteria, names]);
}

/** The picks of `criteria` in the map's filter groups; undefined until they and the names they need have loaded. */
export function useFilterGroups(criteria: FilterCriteria | undefined): FilterGroups | undefined {
  const names = useFilterNames();
  return useMemo(() => (criteria && names ? groupFilter(criteria, names) : undefined), [criteria, names]);
}
