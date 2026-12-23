import type { PluginGISDataType } from './filter';

export interface PluginSoilProperty {
  id: string;
  property_name: string;
  property_acronym: string;
  description?: string;
  standard_unit?: string;
  property_level?: number;
  parent_property_id?: string;
  category_id: string;
  original_units_of_measurement: Record<string, string>;
  classes?: Record<string, { label: string }> | null; // keyed by integer code; null when the property is not categorical
}

export interface PluginSoilPropertyCategory {
  id: string;
  slug: string;
  category_name: string;
  category_acronym: string;
  description?: string;
}

// How a value was measured. A part with no value is left out.
export interface PluginProcedure {
  id: string; // slug, as in PluginFilterLayer.procedure
  technique: string | null;
  sample_pretreatment?: string;
  laboratory_method?: string;
  extractant_concentration?: string;
  extraction_ratio?: string;
  extraction_base?: string;
  measurement_procedure?: string;
  limit_of_detection?: string;
}

export interface PluginRasterFilterCategory {
  id: string;
  name: string;
  description: string;
  enabled: boolean;
  active: boolean;
  // Pixel value → label. Several values may share a label
  mappings: Record<string, string> | null;
  created_at: string;
  updated_at: string;
  deleted_at: string | null;
}

export interface PluginSoilDataParameters {
  selectedDatasets?: string[];
  availableDatasets: string[];
  filterId?: string;
  limit: number;
  sort?: string;
}

export interface PluginSoilDataSample {
  id: string;
  dataset: string;
  dataset_name: string;
  gis_datatype: PluginGISDataType;
  soil_property: string;
  property_acronym: string;
  standard_unit: string;
  value: number;
  // Class label of `value` when the soil property is categorical, else null
  value_label: string | null;
  geometry: unknown;
  license_name: string;
  sampling_date: string | null;
  min_depth: number | null;
  max_depth: number | null;
  // Raster rows only, null on vector rows
  resolution_m: number | null;
  reference_period_start: string | null;
  reference_period_stop: string | null;
  sample_pretreatment: string | null;
  technique: string | null;
  laboratory_method: string | null;
  extractant_concentration: string | null;
  extraction_ratio: string | null;
  extraction_base: string | null;
  measurement_procedure: string | null;
  limit_of_detection: string | null;
  cursor: string;
}

export interface PluginSoilDataResult {
  data: PluginSoilDataSample[];
  isLoading: boolean;
  hasMore: boolean;
  loadMore: () => void;
  reset: () => void;
}
