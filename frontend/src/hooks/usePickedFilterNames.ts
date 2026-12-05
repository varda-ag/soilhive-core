import { useMemo } from 'react';
import useAvailability from './useAvailability';

// The names of what is picked in the map's filters, as the filter pills show them: soil properties,
// then the classes of the raster filters (soil groups, agro-ecological zones, land cover...), then
// horizons. Each name once.
export function usePickedFilterNames(): string[] {
  const { allSoilProperties, selectedSoilProperties, allRasterCategories, datasetFilters } = useAvailability();

  return useMemo(() => {
    const properties = allSoilProperties
      .filter(property => selectedSoilProperties.includes(property.id))
      .map(property => property.property_name);
    const rasterClasses = allRasterCategories.flatMap(category =>
      (datasetFilters.raster_filters?.[category.id] ?? []).map(value => category.mappings?.[String(value)] ?? `${category.name} ${value}`),
    );
    return [...new Set([...properties, ...rasterClasses, ...(datasetFilters.horizons ?? [])])];
  }, [allSoilProperties, selectedSoilProperties, allRasterCategories, datasetFilters.raster_filters, datasetFilters.horizons]);
}
