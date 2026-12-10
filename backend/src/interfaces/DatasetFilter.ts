import { Polygon, MultiPolygon } from 'geojson';
import { GISDataType, IngestionStatus } from '../types/data';
import { SoilPropertyClasses } from './SoilProperty';
import type { MeasuredProperty } from './Dataset';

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
}

export interface DataFilterDTO {
  geometries: (Polygon | MultiPolygon)[];
  parameters: FilterCriteria;
}

export interface DataFilter {
  geometryIds: string[];
  parameters: FilterCriteria;
  area: number; // Total area covered by the geometries in m2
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

/** The Standard Depth Ranges and years a vector Dataset's matching Layers overlap. */
export interface VectorDatasetBuckets {
  id: string; // the Dataset's slug
  depth_ranges: DepthRange[];
  years: number[];
  // The Dataset's (soil property, procedure) slug pairs, over all its data
  measured_properties: MeasuredProperty[];
}

/** One Soil Property of a vector Dataset, over the Layers a Filter matches: a vector Filter Layer before it gets its id. */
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
  // The Dataset's (soil property, procedure) slug pairs, over all its data
  measured_properties: MeasuredProperty[];
}

export interface FilteredData {
  datasets: FilteredDatasetSummary[];
  raster_filters: Record<string, number[]>;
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
  soil_properties: [string]; // the slug of the layer's one soil property, as a list like a vector record's
  procedures: string[]; // the slug of the layer's procedure, or none
  // Effective values: the Dataset's when the layer records none
  min_depth: number | null;
  max_depth: number | null;
  min_sampling_date: string | null;
  max_sampling_date: string | null;
  is_categorical: boolean;
  resolution_m: number;
}

/** A vector Dataset a Filter matches, with its facets as they match the Filter (as /coverage gives them). */
export interface VectorFilterLayer {
  dataset_id: string; // the Dataset's slug
  dataset_name: string;
  data_type: GISDataType.POINT | GISDataType.POLYGONAL;
  soil_properties: string[]; // slugs
  // Effective values: the Dataset's when a Layer records none
  min_depth: number | null;
  max_depth: number | null;
  min_sampling_date: string | null;
  max_sampling_date: string | null;
  // The Standard Depth Ranges a matching Layer overlaps (effective depth)
  depth_ranges: DepthRange[];
  // The years a matching Layer's period overlaps (effective period)
  years: number[];
  // Slugs of the procedures the Dataset measures `soil_properties` with: from its measured
  // properties, so over all its data, not narrowed by AOI, depth or date
  procedures: string[];
}

/** A layer matching a Filter: a vector Dataset, or one Raster Layer. `data_type` tells them apart. */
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
