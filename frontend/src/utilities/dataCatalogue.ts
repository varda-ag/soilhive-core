import { DATA_ACCESS_ITEMS, DATA_TYPE_ITEMS } from 'configuration/filters';
import { IngestionStatus, type BoundingBox, type Dataset, type License, type SoilProperty } from 'types/backend';
import { htmlToText } from 'utilities/htmlToText';

export const CATALOGUE_PAGE_SIZE = 5;

export interface CatalogueSoilProperty {
  id: string;
  name: string;
}

export interface CatalogueDataset {
  id: string;
  name: string;
  fullName: string | null;
  description: string | null;
  dataType: string | null;
  dataTypeLabel: string | null;
  soilProperties: CatalogueSoilProperty[];
  // License slugs: the Dataset's own list, which a load fills from its Layers
  licenses: string[];
  bbox: BoundingBox | null;
  isPrivate: boolean;
  // Everything the card shows, lowercased and without accents
  searchText: string;
}

/** Selected codes per filter; an empty list leaves that filter out */
export interface CatalogueFilters {
  soilProperties: string[];
  dataTypes: string[];
  access: string[];
  licenses: string[];
}

export const NO_CATALOGUE_FILTERS: CatalogueFilters = { soilProperties: [], dataTypes: [], access: [], licenses: [] };

export type CatalogueFilterName = keyof CatalogueFilters;

/** One value picked in one filter */
export interface CataloguePick {
  filter: CatalogueFilterName;
  code: string;
}

export interface CatalogueFilterOption {
  code: string;
  name: string;
}

export interface CatalogueFilterOptions {
  soilProperties: CatalogueFilterOption[];
  dataTypes: CatalogueFilterOption[];
  access: CatalogueFilterOption[];
  licenses: CatalogueFilterOption[];
}

export interface CatalogueStats {
  observations?: string;
  years?: { range: string; first: number };
  rasterLayers?: string;
  depth?: string;
}

// Fixed locales: the server and the browser must render the same text
const collator = new Intl.Collator('en', { sensitivity: 'base' });
const numberFormat = new Intl.NumberFormat('en-US');

export function normaliseSearchText(text: string): string {
  return text
    .normalize('NFD')
    .replace(/\p{Diacritic}/gu, '')
    .toLowerCase();
}

/** The Published Datasets alone: a Privileged caller is also sent unpublished ones (docs/adr/0088) */
export function publishedDatasets(datasets: Dataset[] | undefined): Dataset[] {
  return (datasets ?? []).filter(dataset => dataset.status === IngestionStatus.PUBLISHED);
}

export function toCatalogueDatasets(datasets: Dataset[], allSoilProperties: SoilProperty[] = []): CatalogueDataset[] {
  return datasets
    .map(dataset => {
      // Some older Datasets hold null entries, here and in licenses
      const propertyIds = new Set(dataset.measured_properties?.filter(Boolean).map(property => property.soil_property_id));
      const soilProperties = allSoilProperties
        .filter(property => propertyIds.has(property.id))
        .map(property => ({ id: property.id, name: property.property_name }));
      const dataTypeLabel = DATA_TYPE_ITEMS.find(item => item.id === dataset.gis_datatype)?.label ?? null;
      // The card shows text alone: a description is the Metadata page's rich text
      const name = htmlToText(dataset.name);
      const fullName = dataset.full_name ? htmlToText(dataset.full_name) || null : null;
      const description = dataset.description ? htmlToText(dataset.description) || null : null;
      const searchText = normaliseSearchText(
        [name, fullName, description, dataTypeLabel, ...soilProperties.map(property => property.name)].filter(Boolean).join(' '),
      );

      return {
        id: dataset.id,
        name,
        fullName,
        description,
        dataType: dataset.gis_datatype ?? null,
        dataTypeLabel,
        soilProperties,
        licenses: dataset.licenses?.filter(Boolean) ?? [],
        bbox: dataset.bbox ?? null,
        isPrivate: dataset.visibility === 'private',
        searchText,
      };
    })
    .sort((a, b) => collator.compare(a.name, b.name));
}

/** The Datasets holding every word of the query */
export function searchCatalogue(datasets: CatalogueDataset[], query: string): CatalogueDataset[] {
  const words = normaliseSearchText(query).split(/\s+/).filter(Boolean);
  if (!words.length) return datasets;
  return datasets.filter(dataset => words.every(word => dataset.searchText.includes(word)));
}

const accessOf = (dataset: CatalogueDataset): string => (dataset.isPrivate ? 'private' : 'public');

/** As the map's Filter matches: any selected value within a filter, every filter used */
export function filterCatalogue(datasets: CatalogueDataset[], filters: CatalogueFilters): CatalogueDataset[] {
  return datasets.filter(
    dataset =>
      (!filters.soilProperties.length || dataset.soilProperties.some(property => filters.soilProperties.includes(property.id))) &&
      (!filters.dataTypes.length || (!!dataset.dataType && filters.dataTypes.includes(dataset.dataType))) &&
      (!filters.access.length || filters.access.includes(accessOf(dataset))) &&
      (!filters.licenses.length || dataset.licenses.some(license => filters.licenses.includes(license))),
  );
}

/** The picks once one filter holds these codes: kept picks stay in place, new ones go last */
export function updatePicks(picks: CataloguePick[], filter: CatalogueFilterName, codes: string[]): CataloguePick[] {
  const kept = picks.filter(pick => pick.filter !== filter || codes.includes(pick.code));
  const added = codes.filter(code => !kept.some(pick => pick.filter === filter && pick.code === code));
  return [...kept, ...added.map(code => ({ filter, code }))];
}

export function filtersOf(picks: CataloguePick[]): CatalogueFilters {
  const filters: CatalogueFilters = { soilProperties: [], dataTypes: [], access: [], licenses: [] };
  picks.forEach(pick => filters[pick.filter].push(pick.code));
  return filters;
}

/** Each filter's options: only the values some listed Dataset has. A license goes by its short name, or its slug if unknown. */
export function catalogueFilterOptions(datasets: CatalogueDataset[], allLicenses: License[] = []): CatalogueFilterOptions {
  const soilPropertyNames = new Map(datasets.flatMap(dataset => dataset.soilProperties.map(property => [property.id, property.name])));
  const dataTypes = new Set(datasets.map(dataset => dataset.dataType));
  const access = new Set(datasets.map(accessOf));
  // A License's id is its slug on the wire
  const licenseNames = new Map(allLicenses.map(license => [license.id, license.name]));
  const licenses = new Set(datasets.flatMap(dataset => dataset.licenses));

  return {
    soilProperties: [...soilPropertyNames].map(([code, name]) => ({ code, name })).sort((a, b) => collator.compare(a.name, b.name)),
    dataTypes: DATA_TYPE_ITEMS.filter(item => dataTypes.has(item.id)).map(item => ({ code: item.id, name: item.label })),
    access: DATA_ACCESS_ITEMS.filter(item => access.has(item.id)).map(item => ({ code: item.id, name: item.label })),
    licenses: [...licenses].map(code => ({ code, name: licenseNames.get(code) || code })).sort((a, b) => collator.compare(a.name, b.name)),
  };
}

/** Rounded down to 3 significant figures, with "+" when rounded: 418,312 → "418,000+" */
export function formatObservationCount(count: number): string {
  const digits = String(Math.trunc(count)).length;
  const step = digits > 3 ? 10 ** (digits - 3) : 1;
  const rounded = Math.floor(count / step) * step;
  return `${numberFormat.format(rounded)}${rounded < count ? '+' : ''}`;
}

/** In metres once the deepest reaches a metre: 0–200 cm → "0-2m" */
export function formatDepthRange(min: number, max: number): string {
  if (max < 100) return `${min}-${max}cm`;
  const metres = (cm: number) => String(Number((cm / 100).toFixed(2)));
  return `${metres(min)}-${metres(max)}m`;
}

const finite = (values: Array<number | null | undefined>): number[] =>
  values.filter((value): value is number => typeof value === 'number' && Number.isFinite(value));

// A Partial date ("2015", "2015-06" or a full date) starts with its year
const yearOf = (date: string | null | undefined): number | null => (date ? Number.parseInt(date.slice(0, 4), 10) : null);

/** The catalogue's four figures; one with no data behind it is left out */
export function catalogueStats(datasets: Dataset[]): CatalogueStats {
  const stats: CatalogueStats = {};

  const observations = finite(datasets.map(dataset => (dataset.n_observations ? Number(dataset.n_observations) : null))).reduce(
    (sum, count) => sum + count,
    0,
  );
  if (observations > 0) stats.observations = formatObservationCount(observations);

  const years = finite(datasets.flatMap(dataset => [yearOf(dataset.reference_period_start), yearOf(dataset.reference_period_stop)]));
  if (years.length) {
    const first = Math.min(...years);
    const last = Math.max(...years);
    stats.years = { range: first === last ? `${first}` : `${first}-${last}`, first };
  }

  const rasterLayers = finite(datasets.map(dataset => dataset.n_raster_layers)).reduce((sum, count) => sum + count, 0);
  if (rasterLayers > 0) stats.rasterLayers = numberFormat.format(rasterLayers);

  const depths = datasets.map(dataset => (dataset.soil_depth ?? {}) as { min?: number | null; max?: number | null });
  const minDepths = finite(depths.map(depth => depth.min));
  const maxDepths = finite(depths.map(depth => depth.max));
  if (minDepths.length && maxDepths.length) stats.depth = formatDepthRange(Math.min(...minDepths), Math.max(...maxDepths));

  return stats;
}
