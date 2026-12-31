import { hashKey } from '@tanstack/react-query';
import { bbox as turfBbox } from '@turf/turf';
import type { MultiPolygon, Polygon } from 'geojson';
import type { BackendStoredDataFilter, DataFilterDTO, FilterCriteria, SavedMapLinkDTO } from 'types/backend';
import type { DatasetFrontendFilters, TimeFilterState } from 'types/availability';
import type { SoilhiveMapSelectionType } from '../components/Map/SoilhiveMapSelectionChangeEvent';
import type { MapSelection } from '../contexts/AvailabilityMapContext';
import { withoutDataScopeCriteria } from './applyDataScopeCriteria';

// A Map link: Home's URL, naming the page's Filters by id (docs/adr/0089)

type BoundingBox = [number, number, number, number];

export const MAP_LINK_PARAMS = [
  'filterId',
  'coverageFilterId',
  'bbox',
  'selectionType',
  'locationName',
  'datasets',
  'allDatasets',
  'search',
  'coverageMap',
] as const;

// Where a sign-in started off Home carries the Map link, for Home's state and Back
export const MAP_LINK_SIGNIN_STATE_KEY = 'mapLink';

const SELECTION_TYPES: SoilhiveMapSelectionType[] = ['drawn-polygon', 'h3-cell', 'country', 'continent'];

export type MapLink = {
  filterId: string;
  coverageFilterId?: string;
  bbox?: BoundingBox;
  // Absent when nothing is selected: the AOI is then the Filter's box
  selectionType?: SoilhiveMapSelectionType;
  locationName?: string;
  datasets: string[];
  allDatasets: boolean;
  search: string;
  coverageMap?: boolean;
};

/** What Home's state needs to be written as a Map link. */
export type MapLinkState = {
  filterId: string;
  coverageFilterId: string;
  boundingBox: BoundingBox;
  selectionType?: SoilhiveMapSelectionType;
  locationName?: string;
  selectedDatasets: string[];
  isAllSelected: boolean;
  searchValue: string;
  isDaiEnabled: boolean;
};

export type RestoredMapState = {
  selection: MapSelection;
  geometryFilter: (Polygon | MultiPolygon)[];
  boundingBox: BoundingBox;
  selectionType: SoilhiveMapSelectionType;
  locationName?: string;
  showSelectionToolbar: boolean;
  isDaiEnabled: boolean;
  // Where the area card opens. Never from a page load (docs/adr/0089); a saved search opened in place sets it
  selectedPoint?: [number, number];
};

export type RestoredAvailabilityState = {
  selectedDatasets: string[];
  isAllSelected: boolean;
  searchValue: string;
  datasetFrontendFilters: DatasetFrontendFilters;
  datasetFilters: FilterCriteria;
  selectedSoilProperties: string[];
  selectedTimeFilter: TimeFilterState;
};

export type RestoredMapLink = {
  map: RestoredMapState;
  availability: RestoredAvailabilityState;
  filters: { full: BackendStoredDataFilter; coverage: BackendStoredDataFilter };
};

/** Undefined unless the URL names a Filter: other params alone (e.g. `utm_source`) are no Map link. */
export function parseMapLink(search: string): MapLink | undefined {
  const params = new URLSearchParams(search);
  const filterId = params.get('filterId');
  if (!filterId) return undefined;
  return {
    filterId,
    coverageFilterId: params.get('coverageFilterId') || undefined,
    bbox: parseBbox(params.get('bbox')),
    selectionType: parseSelectionType(params.get('selectionType')),
    locationName: params.get('locationName') || undefined,
    datasets: (params.get('datasets') ?? '').split(',').filter(Boolean),
    allDatasets: params.get('allDatasets') === 'true',
    search: params.get('search') ?? '',
    coverageMap: params.has('coverageMap') ? params.get('coverageMap') === 'true' : undefined,
  };
}

/** A `selectionType` URL param; undefined (nothing selected) when absent or unknown. */
export function parseSelectionType(value: string | null): SoilhiveMapSelectionType | undefined {
  return SELECTION_TYPES.find(type => type === value);
}

function parseBbox(value: string | null): BoundingBox | undefined {
  const numbers = (value ?? '').split(',').map(Number);
  return numbers.length === 4 && numbers.every(Number.isFinite) ? (numbers as BoundingBox) : undefined;
}

// About 1 m: too little to change what the map shows
const roundCoordinate = (value: number) => String(Number(value.toFixed(5)) || 0);

// Commas left readable: no value they separate can hold one
const encode = (value: string) => encodeURIComponent(value).replace(/%2C/g, ',');

export function buildMapLinkSearch(state: MapLinkState): string {
  const params: [string, string][] = [
    ['filterId', state.filterId],
    ['coverageFilterId', state.coverageFilterId],
    ['bbox', state.boundingBox.map(roundCoordinate).join(',')],
  ];
  if (state.selectionType) {
    params.push(['selectionType', state.selectionType]);
    if (state.locationName) params.push(['locationName', state.locationName]);
  }
  if (state.isAllSelected) params.push(['allDatasets', 'true']);
  else if (state.selectedDatasets.length) params.push(['datasets', state.selectedDatasets.join(',')]);
  if (state.searchValue) params.push(['search', state.searchValue]);
  params.push(['coverageMap', String(state.isDaiEnabled)]);
  return params.map(([name, value]) => `${name}=${encode(value)}`).join('&');
}

/**
 * A Map link as a Saved Search keeps it (docs/adr/0094). Undefined unless it names both Filters and
 * the camera, which every link Home writes does.
 */
export function toSavedMapLink(search: string): SavedMapLinkDTO | undefined {
  const link = parseMapLink(search);
  if (!link?.coverageFilterId || !link.bbox) return undefined;
  return {
    filter_id: link.filterId,
    coverage_filter_id: link.coverageFilterId,
    bbox: link.bbox,
    selection_type: link.selectionType ?? null,
    location_name: (link.selectionType && link.locationName) || null,
    datasets: link.allDatasets ? [] : link.datasets,
    all_datasets: link.allDatasets,
    search: link.search,
    coverage_map: link.coverageMap ?? null,
  };
}

/** A Saved Search's Map link, as Home's URL writes it. */
export function savedMapLinkSearch(link: SavedMapLinkDTO): string {
  const params: [string, string][] = [
    ['filterId', link.filter_id],
    ['coverageFilterId', link.coverage_filter_id],
    ['bbox', link.bbox.map(roundCoordinate).join(',')],
  ];
  if (link.selection_type) {
    params.push(['selectionType', link.selection_type]);
    if (link.location_name) params.push(['locationName', link.location_name]);
  }
  if (link.all_datasets) params.push(['allDatasets', 'true']);
  else if (link.datasets.length) params.push(['datasets', link.datasets.join(',')]);
  if (link.search) params.push(['search', link.search]);
  if (link.coverage_map !== null) params.push(['coverageMap', String(link.coverage_map)]);
  return params.map(([name, value]) => `${name}=${encode(value)}`).join('&');
}

/**
 * A Map link to the place a request for more data is about: the requester's Filters, with their
 * area drawn and named as the requester named it.
 */
export function buildRequestMapLinkSearch({
  filterId,
  coverageFilterId,
  locationName,
}: {
  filterId: string;
  coverageFilterId: string;
  locationName: string;
}): string {
  const params: [string, string][] = [
    ['filterId', filterId],
    ['coverageFilterId', coverageFilterId],
    ['selectionType', 'drawn-polygon'],
    ['locationName', locationName],
  ];
  return params.map(([name, value]) => `${name}=${encode(value)}`).join('&');
}

// The criteria the backend compares as sets when it deduplicates a Filter (computeFilterHash,
// docs/adr/0007), depth_ranges included. It hands back the Filter as first sent, so their order says
// nothing about the content: two visitors who ticked the same soil properties in another order share one Filter.
const LIST_CRITERIA = ['data_types', 'licenses', 'horizons', 'soil_properties'] as const;

const sortedUnique = <T extends string | number>(values: readonly T[]): T[] =>
  [...new Set(values)].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));

// An empty list stays as it is: the backend tells it apart from a missing one, which matches everything
function canonicalCriteria(parameters: FilterCriteria = {}): FilterCriteria {
  const canonical: FilterCriteria = { ...parameters };
  for (const key of LIST_CRITERIA) {
    const values = parameters[key];
    if (values) Object.assign(canonical, { [key]: sortedUnique(values as string[]) });
  }
  if (parameters.raster_filters) {
    canonical.raster_filters = Object.fromEntries(
      Object.entries(parameters.raster_filters).map(([table, values]) => [table, sortedUnique(values ?? [])]),
    );
  }
  if (parameters.depth_ranges) {
    // Keyed as the backend's depthRangeKey keys them: `0-30`, `200-` for an open range, null for no recorded depth
    const byKey = new Map(parameters.depth_ranges.map(range => [range && `${range.min_depth}-${range.max_depth ?? ''}`, range]));
    const keys = [...byKey.keys()].sort((a, b) => (a === b ? 0 : a === null ? -1 : b === null ? 1 : a < b ? -1 : 1));
    canonical.depth_ranges = keys.map(key => byKey.get(key) ?? null);
  }
  return canonical;
}

/**
 * Whether two Filter payloads are the same content as the backend judges it: whatever the order of
 * their keys, and of the values in a list criterion.
 */
export function isSameFilterContent(a: DataFilterDTO, b: DataFilterDTO): boolean {
  const canonical = (dto: DataFilterDTO) => ({ ...dto, parameters: canonicalCriteria(dto.parameters) });
  return hashKey([canonical(a)]) === hashKey([canonical(b)]);
}

const yearOf = (date: string | undefined) => (date ? Number(date.slice(0, 4)) || undefined : undefined);

/**
 * Home's starting state from a Map link and its two Filters, used as they are. Undefined when they
 * can't be: a Filter with no geometries, or a coverage Filter that isn't the full one without
 * Data type and Data access.
 */
export function restoreMapLink(
  link: MapLink,
  full: BackendStoredDataFilter,
  coverage: BackendStoredDataFilter,
  daiConfig: { isEnabled?: boolean; defaultValue?: boolean } | undefined,
): RestoredMapLink | undefined {
  const { geometries, parameters = {} } = full.filter;
  if (!geometries?.length) return undefined;
  if (!isSameFilterContent({ geometries, parameters: withoutDataScopeCriteria(parameters) }, coverage.filter)) return undefined;

  const isSelected = !!link.selectionType;
  const features = geometries.map(geometry => ({ type: 'Feature' as const, geometry, properties: {} }));
  return {
    map: {
      selection: { type: 'FeatureCollection', features: isSelected ? features : [] },
      geometryFilter: geometries,
      boundingBox: link.bbox ?? (turfBbox({ type: 'FeatureCollection', features }) as BoundingBox),
      selectionType: link.selectionType ?? 'drawn-polygon',
      locationName: isSelected ? link.locationName : undefined,
      showSelectionToolbar: isSelected,
      // Off where administrators have since turned the Coverage map off
      isDaiEnabled: !!daiConfig?.isEnabled && (link.coverageMap ?? !!daiConfig.defaultValue),
    },
    availability: {
      selectedDatasets: link.allDatasets ? [] : link.datasets,
      isAllSelected: link.allDatasets,
      searchValue: link.search,
      // Every option ticked and none ticked are the same criteria: the panel shows none
      datasetFrontendFilters: { type: parameters.data_types ?? [], visibility: parameters.visibility ? [parameters.visibility] : [] },
      datasetFilters: parameters,
      selectedSoilProperties: parameters.soil_properties ?? [],
      selectedTimeFilter: { min: yearOf(parameters.min_sampling_date), max: yearOf(parameters.max_sampling_date) },
    },
    filters: { full, coverage },
  };
}
