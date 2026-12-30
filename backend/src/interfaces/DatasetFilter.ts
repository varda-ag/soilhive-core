import { Polygon, MultiPolygon } from 'geojson';
import { GISDataType, IngestionStatus } from '../types/data';
import { SoilPropertyClasses } from './SoilProperty';
import type { DepthRangeSet } from '../utils/standardDepthRange';

export interface FilterCriteria {
  data_types?: GISDataType[]; // Enum
  licenses?: string[]; // slugs
  min_sampling_date?: string | null;
  max_sampling_date?: string | null;
  min_depth?: number | null;
  max_depth?: number | null;
  horizons?: (string | null)[]; // Short strings
  soil_properties?: string[]; // slugs
  raster_filters?: Record<string, number[]>; // Map <table_name, raster_values>
  visibility?: 'public' | 'private';
  // Standard Depth Ranges of the set below; null matches no range or no depth. Not with min_depth/max_depth.
  depth_ranges?: (DepthRange | null)[];
  // The Depth Range Set depth_ranges come from: stamped on write with the active set's when absent (ADR 0096)
  depth_range_set_id?: number;
}

export interface DataFilterDTO {
  geometries: (Polygon | MultiPolygon)[];
  parameters: FilterCriteria;
}

export interface DataFilter {
  geometryIds: string[];
  parameters: FilterCriteria;
  area: number; // Total area covered by the geometries in m2
  // The set the Filter's ranges are worked out under, loaded once by getFilterById: the set of parameters.depth_ranges,
  // else the active one. Builders throw when depth_ranges come without their set, so a DataFilter made elsewhere
  // can't silently drop them; responses label with the active set when it is absent.
  depthRangeSet?: DepthRangeSet | null;
}

export interface StoredDataFilter {
  id: string;
  filter: DataFilterDTO;
  name?: string;
}

export interface FilteredDatasetSummary extends FilterCriteria {
  id: string;
  name: string;
  data_type: GISDataType;
  visibility: 'public' | 'private';
  // Whether an Access Request may name it; only a private, published Dataset takes one either way
  allow_access_requests: boolean;
  // PUBLISHED, or LOADED for a Privileged caller (listedDatasetStatuses)
  status: IngestionStatus;
  dataset_layer_count?: number;
  raster_layer_count?: number;
}

/** A Standard Depth Range, in cm; `max_depth` is null for the open one. */
export interface DepthRange {
  min_depth: number;
  max_depth: number | null;
}

/** One Soil Property and procedure of a vector Dataset, over the Layers a Filter matches: a vector Filter Layer before it gets its id. */
export interface VectorFilterLayerRow {
  dataset_id: string; // the Dataset's slug
  dataset_name: string;
  data_type: GISDataType.POINT | GISDataType.POLYGONAL;
  soil_property: string; // slug
  // Effective values: the Dataset's when a Layer records none
  min_depth: number | null;
  max_depth: number | null;
  min_sampling_date: string | null;
  max_sampling_date: string | null;
  depth_ranges: DepthRange[];
  years: number[];
  // The slug of the matching Observations' procedure, or null for those that have none
  procedure: string | null;
}

/** A Depth Range Set as responses show it: its version, edges, and whether it is the active one. */
export interface DepthRangeSetSummary {
  id: number;
  edges: number[];
  active: boolean;
}

export interface FilteredData {
  datasets: FilteredDatasetSummary[];
  raster_filters: Record<string, number[]>;
  // The set the Datasets' depth_ranges are under: the Filter's with depth_ranges, else the active one
  depth_range_set: DepthRangeSetSummary;
}

export interface FilteredDataset {
  id: string;
  name: string;
  data_type: GISDataType;
  visibility: 'public' | 'private';
  // Whether an Access Request may name it; only a private, published Dataset takes one either way
  allow_access_requests: boolean;
  // PUBLISHED, or LOADED for a Privileged caller (listedDatasetStatuses)
  status: IngestionStatus;
}

/** A Raster Layer a Filter matches, as /layers lists it: no storage details. */
export interface RasterFilterLayer {
  id: string;
  dataset_id: string; // the Dataset's slug
  dataset_name: string;
  data_type: GISDataType.RASTER;
  soil_property: string; // slug
  procedure: string | null; // slug, or null when the layer has none
  // Effective values: the Dataset's when the layer records none
  min_depth: number | null;
  max_depth: number | null;
  min_sampling_date: string | null;
  max_sampling_date: string | null;
  is_categorical: boolean;
  resolution_m: number;
}

/** One Soil Property and procedure of a vector Dataset a Filter matches, with its facets as they match the Filter. */
export interface VectorFilterLayer {
  id: string; // vectorLayerId of the Dataset, Soil Property and procedure
  dataset_id: string; // the Dataset's slug
  dataset_name: string;
  data_type: GISDataType.POINT | GISDataType.POLYGONAL;
  soil_property: string; // slug
  // Effective values: the Dataset's when a Layer records none
  min_depth: number | null;
  max_depth: number | null;
  min_sampling_date: string | null;
  max_sampling_date: string | null;
  // The Standard Depth Range each matching Layer takes (effective depth), under the Filter's set; a Layer that
  // takes no range adds none
  depth_ranges: DepthRange[];
  // The years a matching Layer's period overlaps (effective period)
  years: number[];
  // The slug of the matching Observations' procedure, or null for those that have none
  procedure: string | null;
}

/** A Filter Layer: one vector Dataset's Soil Property and procedure, or one Raster Layer. `data_type` tells them apart. */
export type FilterLayer = VectorFilterLayer | RasterFilterLayer;

export interface FilteredRasterLayer {
  id: string;
  dataset_name: string;
  path: string;
  epsg?: number;
  wkt?: string;
  band: number; // 1-based band within "path": a file may contain several bands/layers
  nodata_value?: number | null; // raster_layers.nodata_value: an int column, so null or rounded for a Float32 sentinel
  description?: string | null; // the prose of raster_layers.description (stored wrapped, docs/adr/0019)
  is_categorical: boolean;
  min_depth: number | null;
  max_depth: number | null;
  reference_period_start: string | null;
  reference_period_stop: string | null;
  soil_property_name: string;
  standard_unit: string | null;
  laboratory_method: string | null;
  /** The soil property's classes, when it is categorical (soil_properties.classes). */
  classes?: SoilPropertyClasses | null;
}
