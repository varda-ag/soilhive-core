import type { FilterCriteria, License, RasterFilterCategory, SoilProperty } from 'types/backend';
import type { SoilhiveMapSelectionType } from '../components/Map/SoilhiveMapSelectionChangeEvent';

// The Area name and the Filter description (CONTEXT.md): what the map shows, in a few words

const AREA_NAME_KEYS: Record<SoilhiveMapSelectionType, string> = {
  'drawn-polygon': 'area_name.drawn_polygon',
  'h3-cell': 'area_name.h3_cell',
  country: 'area_name.other',
  continent: 'area_name.other',
};

/** `selectionType` is undefined when nothing is selected; `t` is the `common` namespace's. */
export function areaName(
  t: (key: string) => string,
  selectionType: SoilhiveMapSelectionType | undefined,
  locationName: string | undefined,
): string {
  return locationName?.trim() || t(selectionType ? AREA_NAME_KEYS[selectionType] : 'area_name.map_view');
}

export type FilterNames = {
  soilProperties: Pick<SoilProperty, 'id' | 'property_name'>[];
  rasterCategories: Pick<RasterFilterCategory, 'id' | 'name' | 'mappings'>[];
  licenses: Pick<License, 'id' | 'name'>[];
};

export function describeFilter(criteria: FilterCriteria, { soilProperties, rasterCategories, licenses }: FilterNames): string {
  const pickedProperties = criteria.soil_properties ?? [];
  const properties = soilProperties.filter(property => pickedProperties.includes(property.id)).map(property => property.property_name);
  const rasterClasses = rasterCategories.flatMap(category =>
    (criteria.raster_filters?.[category.id] ?? []).map(value => category.mappings?.[String(value)] ?? `${category.name} ${value}`),
  );
  const licenseNames = new Map(licenses.map(license => [license.id, license.name]));
  const pickedLicenses = (criteria.licenses ?? []).map(id => licenseNames.get(id) || id);
  const period = samplingPeriod(criteria);

  return [...new Set([...properties, ...rasterClasses, ...(criteria.horizons ?? []), ...(period ? [period] : []), ...pickedLicenses])].join(
    ', ',
  );
}

// As the period's pill shows it. Only a Filter made through the API has a single bound.
function samplingPeriod({ min_sampling_date, max_sampling_date }: FilterCriteria): string | undefined {
  const minYear = min_sampling_date?.slice(0, 4);
  const maxYear = max_sampling_date?.slice(0, 4);
  if (minYear && maxYear) return `${minYear}-${maxYear}`;
  if (minYear) return `≥ ${minYear}`;
  if (maxYear) return `≤ ${maxYear}`;
  return undefined;
}

/** The Area name followed by the Filter description, e.g. "My polygon, pH, Trees". */
export const joinAreaAndFilter = (area: string, filterDescription: string): string =>
  filterDescription ? `${area}, ${filterDescription}` : area;
