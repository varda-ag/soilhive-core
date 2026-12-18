import type { FilterCriteria } from '../interfaces/DatasetFilter';

/** Per Subject (docs/adr/0094). */
export const SAVED_SEARCH_MAX_PER_SUBJECT = 100;

/** West, south, east, north, as Home's Map link writes `bbox`. */
export type BoundingBox = [number, number, number, number];

/** saved-searches.yaml lists the values; Home's Map link has the same ones (docs/adr/0089). */
export type SelectionType = 'drawn-polygon' | 'h3-cell' | 'country' | 'continent';

/** Home's Map link (docs/adr/0089), in snake case. Optional fields take their defaults when absent. */
export interface SavedMapLink {
  filter_id: string;
  coverage_filter_id: string;
  bbox: BoundingBox;
  selection_type?: SelectionType | null;
  /** Only with `selection_type`. */
  location_name?: string | null;
  /** Not with `all_datasets`. */
  datasets?: string[];
  all_datasets?: boolean;
  search?: string;
  coverage_map?: boolean | null;
}

export interface SavedSearchCreateBody {
  name: string;
  show_in_filter_panel?: boolean;
  map_link: SavedMapLink;
}

/** A `map_link` replaces the saved one as a whole. */
export type SavedSearchUpdateBody = Partial<SavedSearchCreateBody>;

export interface SavedSearchView {
  id: string;
  name: string;
  show_in_filter_panel: boolean;
  map_link: Required<SavedMapLink>;
  /** The full Filter's area, the sum of its geometries' areas. */
  area_m2: number;
  /** The full Filter's criteria, for showing which filters it applies. */
  parameters: FilterCriteria;
  created_at: Date;
  updated_at: Date;
}
