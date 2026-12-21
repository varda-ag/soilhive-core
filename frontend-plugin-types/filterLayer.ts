// ---- Filter Layers (GET /data-filters/{id}/layers) ----

// One Raster Layer a Filter matches.
export interface PluginRasterFilterLayer {
  id: string;
  dataset_id: string; // the Dataset's slug
  dataset_name: string;
  data_type: 'raster';
  soil_property: string; // slug
  procedure: string | null; // slug, or null when the layer has none
  min_depth: number | null;
  max_depth: number | null;
  min_sampling_date: string | null;
  max_sampling_date: string | null;
  is_categorical: boolean;
  resolution_m: number;
}

// One Soil Property and procedure of a vector Dataset a Filter matches.
export interface PluginVectorFilterLayer {
  id: string; // may contain ':', e.g. 'ds-a:ph:h2o'
  dataset_id: string; // the Dataset's slug
  dataset_name: string;
  data_type: 'point' | 'polygonal';
  soil_property: string; // slug
  procedure: string | null; // slug, or null for observations with none
  min_depth: number | null;
  max_depth: number | null;
  min_sampling_date: string | null;
  max_sampling_date: string | null;
  depth_ranges: { min_depth: number; max_depth: number | null }[]; // Standard Depth Ranges the layer overlaps
  years: number[]; // years the layer's period overlaps
}

// data_type tells the two apart.
export type PluginFilterLayer = PluginRasterFilterLayer | PluginVectorFilterLayer;

// The one source-layer of a Filter Layer's tiles.
export type PluginFilterLayerTileLayer = 'values';

// Properties of a feature in the 'values' layer. value is always present; the rest only on vector features.
// count, min and max describe the averaged observations.
export interface PluginFilterLayerTileFeature {
  value: number;
  min?: number;
  max?: number;
  count?: number;
  year?: number;
  min_depth?: number;
  max_depth?: number;
  licenses?: string;
  feature_id?: string;
}

// The URL scheme of filterLayerTileSource tiles; register it with maplibregl.addProtocol.
export type PluginFilterLayerTileProtocol = 'soilhive-filter-layer';
