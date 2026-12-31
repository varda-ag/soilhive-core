// ---- Filter Layers (GET /data-filters/{id}/layers) ----

// The fields both kinds of Filter Layer share.
interface PluginFilterLayerBase {
  id: string; // a vector id may contain ':', e.g. 'ds-a:ph:h2o'
  dataset_id: string; // the Dataset's slug
  dataset_name: string;
  soil_property: string; // slug
  procedure: string | null; // slug, or null when there is none
  min_depth: number | null;
  max_depth: number | null;
  min_sampling_date: string | null;
  max_sampling_date: string | null;
}

// One Raster Layer a Filter matches.
export interface PluginRasterFilterLayer extends PluginFilterLayerBase {
  data_type: 'raster';
  is_categorical: boolean;
  resolution_m: number;
}

// One Soil Property and procedure of a vector Dataset a Filter matches.
export interface PluginVectorFilterLayer extends PluginFilterLayerBase {
  data_type: 'point' | 'polygonal';
  depth_ranges: { min_depth: number; max_depth: number | null }[]; // Standard Depth Ranges each matched layer takes
  years: number[]; // years with a recorded sampling date; undated data adds none
}

// data_type tells the two apart.
export type PluginFilterLayer = PluginRasterFilterLayer | PluginVectorFilterLayer;

// The one source-layer of a Filter Layer's tiles.
export type PluginFilterLayerTileLayer = 'values';

// Properties of a feature in the 'values' layer. value is always present; the rest only on vector features.
// count, min and max describe the averaged observations. When the layer's Soil Property has
// classes (PluginSoilProperty), a vector value is a mean of class codes: it is a class only when min and max are equal.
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
