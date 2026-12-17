import { GISDataType } from '../types/data';

export enum RowDeleteReason {
  MIXED_DATA_TYPE = 'mixed_data_type',
  INVALID_COORDINATES = 'invalid_coordinates',
  INVALID_DEPTH_INTERVAL = 'invalid_depth_interval',
  MINIMUM_DATA_REQUIREMENT = 'minimum_data_requirement',
  DUPLICATE_ROW = 'duplicate_row',
  USER_DELETION = 'user_deletion',
}

export enum CellDeleteReason {
  NON_NUMERIC = 'non_numeric',
  NEGATIVE_VALUE = 'negative_value',
  ZERO_VALUE = 'zero_value',
  OOB = 'out_of_bounds',
  BELOW_LOD = 'below_lod',
  UNKNOWN_CLASS = 'unknown_class',
  // The unit conversion could not be computed for this value: division by zero, a log of a value
  // ≤ 0, an input the formula needs that has no value, or a formula that cannot be read.
  NOT_CONVERTIBLE = 'not_convertible',
}

export enum CellModifyReason {
  DEPTH_ROUNDED = 'depth_rounded',
  VALUE_ROUNDED = 'value_rounded',
  UNIT_CONVERTED = 'unit_converted',
  LABEL_RESOLVED = 'label_resolved',
}

/**
 * What the pivot of a long File left out, in rows of the File (docs/adr/0081). Each row is counted
 * once, under the first reason that applies, so the values passed on to the cleaning are
 * source_rows less the rest.
 */
export interface LongFormatStats {
  source_rows: number; // Rows read from the File
  empty_value_rows: number; // Rows with no value
  empty_property_rows: number; // Rows with no property code
  unmapped_measurement_type_rows: number; // Rows of Measurement Types the user did not map
  repeated_values_removed: number; // Same location, depth, Measurement Type and value more than once
}

/**
 * How many converted values of one column took a Reference value from one source (docs/adr/0093).
 * A column whose conversion uses several Reference values has one set of counts per value, each
 * summing to the column's converted count.
 */
export interface ReferenceSourceCount {
  /** The Reference value's subproperty code, e.g. BulDfine. */
  property: string;
  /**
   * 'file': the File's own column for that property. Otherwise the map it was sampled from: its
   * Dataset's slug and name are kept as well as the layer's id, so a saved report still reads
   * correctly if the map is removed later. Both are null when the layer was already gone.
   */
  source: 'file' | { raster_layer_id: string; dataset: string | null; dataset_name: string | null };
  count: number;
}

export interface CleaningModification {
  reason: CellModifyReason;
  count: number;
  /** The column, for unit_converted: those are counted per column. */
  property?: string;
  /** For unit_converted, when the column's conversion used Reference values: where they came from. */
  references?: ReferenceSourceCount[];
  /** Set when the count is an estimate, as for a raster Band, counted from GDAL's rounded statistics. */
  estimate?: boolean;
}

export interface CleaningReport {
  summary: { values_modified: number; rows_deleted: number; cells_deleted: number };
  gis_datatype: GISDataType | null;
  modifications: CleaningModification[];
  row_deletions: Array<{ reason: RowDeleteReason; count: number }>;
  /** For a raster File, `property` names the Band (`band 2`) and every count is an estimate. */
  cell_deletions: Array<{ reason: CellDeleteReason; count: number; property?: string; estimate?: boolean }>;
  long_format?: LongFormatStats; // Only for a long File
}
