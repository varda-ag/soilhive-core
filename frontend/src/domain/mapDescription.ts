import type { FilterCriteria, FilterDepthRange, License, RasterFilterCategory, SoilProperty } from 'types/backend';
import { DATA_ACCESS_ITEMS, DATA_TYPE_ITEMS } from '../configuration/filters';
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

export function describeFilter(criteria: FilterCriteria, names: FilterNames): string {
  const period = samplingPeriod(criteria);
  return [
    ...new Set([
      ...soilPropertyNames(criteria, names),
      ...rasterClassNames(criteria, names),
      ...(criteria.horizons ?? []),
      ...(period ? [period] : []),
      ...licenseNames(criteria, names),
    ]),
  ].join(', ');
}

/** A Filter's picks in the groups of the map's filter panel. A group with nothing picked is empty. */
export type FilterGroups = {
  dataScope: string[];
  soilParameters: string[];
  landEnvironment: string[];
};

// Horizons have no place on the map's panel (only a Filter made through the API has them): they go with the soil properties
export function groupFilter(criteria: FilterCriteria, names: FilterNames): FilterGroups {
  const depth = depthLabels(criteria);
  const period = samplingPeriod(criteria);
  const dataTypes = (criteria.data_types ?? []).map(type => DATA_TYPE_ITEMS.find(item => item.id === type)?.label ?? type);
  const access = criteria.visibility ? [DATA_ACCESS_ITEMS.find(item => item.id === criteria.visibility)?.label ?? criteria.visibility] : [];

  return {
    dataScope: unique([...depth, ...dataTypes, ...(period ? [period] : []), ...access, ...licenseNames(criteria, names)]),
    soilParameters: unique([...soilPropertyNames(criteria, names), ...(criteria.horizons ?? [])]),
    landEnvironment: unique(rasterClassNames(criteria, names)),
  };
}

const unique = (values: string[]) => [...new Set(values)];

function soilPropertyNames(criteria: FilterCriteria, { soilProperties }: FilterNames): string[] {
  const picked = criteria.soil_properties ?? [];
  return soilProperties.filter(property => picked.includes(property.id)).map(property => property.property_name);
}

function rasterClassNames(criteria: FilterCriteria, { rasterCategories }: FilterNames): string[] {
  return rasterCategories.flatMap(category =>
    (criteria.raster_filters?.[category.id] ?? []).map(value => category.mappings?.[String(value)] ?? `${category.name} ${value}`),
  );
}

function licenseNames(criteria: FilterCriteria, { licenses }: FilterNames): string[] {
  const names = new Map(licenses.map(license => [license.id, license.name]));
  return (criteria.licenses ?? []).map(id => names.get(id) || id);
}

// The map has no depth filter: only a Filter made through the API, or stored with one, has a depth.
// Also the Data Explorer's depth, so the sidebar writes a depth one way.
export function depthRange(criteria: FilterCriteria): string | undefined {
  const labels = depthLabels(criteria);
  return labels.length ? labels.join(', ') : undefined;
}

/**
 * A Filter's depth, one label per Standard Depth Range (by depth, no recorded depth last), as the export writes
 * them; or one label for its min_depth/max_depth. Empty with no depth criterion.
 */
export function depthLabels({ min_depth, max_depth, depth_ranges }: FilterCriteria): string[] {
  if (depth_ranges) return uniqueRanges(depth_ranges).map(depthRangeLabel);
  const hasMin = min_depth !== undefined && min_depth !== null;
  const hasMax = max_depth !== undefined && max_depth !== null;
  if (hasMin && hasMax) return [`${min_depth}-${max_depth} cm`];
  if (hasMin) return [`≥ ${min_depth} cm`];
  if (hasMax) return [`≤ ${max_depth} cm`];
  return [];
}

const depthRangeLabel = (range: FilterDepthRange | null): string => {
  if (range === null) return 'no recorded depth';
  return range.max_depth === null ? `deeper than ${range.min_depth} cm` : `${range.min_depth}-${range.max_depth} cm`;
};

/** The ranges without repeats, by depth, null (no recorded depth) last. */
const uniqueRanges = (ranges: readonly (FilterDepthRange | null)[]): (FilterDepthRange | null)[] => {
  const byKey = new Map(ranges.map(range => [range === null ? null : `${range.min_depth}-${range.max_depth ?? ''}`, range]));
  return [...byKey.values()].sort((a, b) => (a === null ? 1 : b === null ? -1 : a.min_depth - b.min_depth));
};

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
