import type {
  StatisticsType,
  SoilIndexType,
  VariableType,
  DepthRanges,
  ValueType,
  ClassMethod,
  CorrelationMeasure,
  EmailEvent,
} from '../types/enums';
import type { EmailValues } from '../jobs/notification-email/emailEvents';
import type { AggregationUnit } from '../jobs/runs/types';
import type { SamplingRange } from '../jobs/soil-indexes/samplingRange';
import type { IngestionStatus } from '../types/data';
import type { AdminEmailEvent } from '../types/EmailSettings';
import type { CapabilityGrants } from '../types/Entitlements';

export type AnyJob =
  | BulkLoadJob
  | RasterLoadJob
  | ExportJob
  | FileToDbJob
  | LongStageJob
  | BulkDeleteJob
  | RefreshDaiStatsJob
  | DataRequestJob
  | SoilIndexJob
  | RasterFilterInstallJob
  | VersionResetJob
  | VersionDiscardJob
  | VersionPublishJob;

/** A job pg-boss has not picked up yet, as a Dataset's `queued_job` exposes it (docs/adr/0042). */
export interface QueuedJob {
  id: string;
  queue: string;
}

export interface Job {
  id: string | null;
  queue: string;
  status: string;
  created_at: Date;
  completed_at: Date | null;
  data: AnyJob;
  message: string | null;
}

export interface CommonJobData {
  type: string;
  anonymous?: boolean;
  created_by: string | null;
  progress_percentage: number;
  progress_description?: string;
  isDataAdmin: boolean | undefined;
  isSuperAdmin: boolean | undefined;
}

export interface BulkLoadJob extends CommonJobData {
  dataset_id: string;
  delete_source_files?: boolean;
  /** Set by the load itself once it finds a File to load, see markLoadsFiles. */
  loads_files?: boolean;
}

export interface RasterLoadJob extends CommonJobData {
  dataset_id: string;
  /** Delete each loaded file's original upload once a normalized copy has replaced it. */
  delete_source_files?: boolean;
  /** Set by the load itself once it finds a File to load, see markLoadsFiles. */
  loads_files?: boolean;
}

export interface RasterFilterInstallJob extends CommonJobData {
  raster_filter_id: string;
  // 1-based, as GDAL numbers bands
  band: number;
}

export interface ExportJobParameters {
  filter_id: string;
  formats: string[];
  dataset_ids: string[];
  public_homepage_url?: string;
  public_terms_url?: string;
  public_metadata_urls?: Record<string, string>; // Optional mapping of dataset_id to metadata URL for Readme.PDF
  target_crs?: number;
}

export interface ExportJob extends ExportJobParameters, CommonJobData {
  total_records_estimate: number;
  current_cursor: string | null;
  total_records_processed: number | null;
  total_layers_estimate: number;
  total_layers_processed: number | null;
  download_path: string | null;
  download_filename?: string;
  aoi_area_km2: number | null;
}

export interface ExportOutputs {
  total_records_processed: number | null;
  total_layers_processed: number | null;
}

export interface FileToDbJob extends CommonJobData {
  file_id: string;
  dataset_id?: string;
}

export interface LongStageJob extends CommonJobData {
  file_id: string;
  dataset_id?: string;
  // The geometry the user set before a mapping is saved. Read ahead of the saved mapping, as it is newer
  geom_col?: string;
  lat_col?: string;
  lon_col?: string;
}

export type LongStageGeometry = Pick<LongStageJob, 'geom_col' | 'lat_col' | 'lon_col'>;

export interface BulkDeleteJob extends CommonJobData {
  dataset_id: string;
}

/** Removes a Version's loaded data, so its Files can be loaded again. dataset_id is the Version's slug. */
export interface VersionResetJob extends CommonJobData {
  dataset_id: string;
}

/** Removes a Version, its Files and its data. dataset_id is the Version's slug. */
export interface VersionDiscardJob extends CommonJobData {
  dataset_id: string;
  // The Version's status before the discard route soft-deleted it, put back if the discard fails
  previous_status?: IngestionStatus;
}

/**
 * Publishes a Version into the Dataset it is a version of. dataset_id is that Dataset's slug, so the
 * job locks it; version_id is the Version's, which the Version's own lock checks too
 * (DatasetJobs.assertNoUnfinishedJob). The publication settings are applied to the Dataset.
 */
export interface VersionPublishJob extends CommonJobData {
  dataset_id: string;
  version_id: string;
  // Left as the Dataset has it when absent
  visibility?: 'public' | 'private';
  // Replaces the Dataset's grants when present, as PUT /datasets/{datasetId}/entitlements does
  entitlements?: CapabilityGrants;
  delete_source_files?: boolean;
}

export interface RefreshDaiStatsJob extends CommonJobData {
  dataset_ids: string[];
}

/**
 * What a caller supplies to any job that is a **Run**: the spatial scope, resolved identically
 * for a Data Request and for a Soil Index. Only the product a queue computes differs.
 */
export interface RunJobParameters {
  /** Supplies the criteria; also supplies the AOI when no file_id is given. */
  filter_id: string;
  /**
   * When present, each geometry in this file becomes one Aggregation Unit and the
   * Filter's own geometries are NOT used — filter_id then contributes criteria only.
   */
  file_id?: string;
  /** Field of the source file whose value labels each Aggregation Unit. */
  label_field?: string;
  /**
   * When present, each labelled pixel value of this Raster Filter found in the Filter's AOI becomes
   * one Aggregation Unit (docs/adr/0086). Never with `file_id` or `label_field`: the Units' labels
   * come from the Raster Filter's mappings.
   */
  unit_raster_filter_id?: string;
}

/** A Run's job data: what the caller supplied, plus what resolving its Units wrote back. */
export interface RunJobData extends RunJobParameters, CommonJobData {
  /** Filter holding the Aggregation Units; null when they are filter_id's own geometries. */
  derived_filter_id: string | null;
  unit_count: number;
  units: AggregationUnit[];
}

export interface DataRequestJobParameters extends RunJobParameters {
  /**
   * Which product to compute over the Aggregation Units (required).
   */
  statistics_type: StatisticsType;
  /** Dataset slugs. Absent means every dataset the filter matches that the caller can preview. */
  dataset_ids?: string[];
  /** Required by every Statistics Type except `correlation`. */
  variable?: ClassDistributionVariable;
  /** `correlation` only (required there): a Soil Property, different from `variable_y`. */
  variable_x?: ClassDistributionVariable;
  /** `correlation` only (required there): a Soil Property, different from `variable_x`. */
  variable_y?: ClassDistributionVariable;
  /** `correlation` only (required there). */
  measure?: CorrelationMeasure;
  /** `class-distribution` only; exclusive with `class_count`. */
  classes?: ClassDefinition[];
  /** `class-distribution` only: total Classes to generate, 3-20. */
  class_count?: number;
  /** `class-distribution` only; required with `class_count`. */
  class_method?: ClassMethod;
  /** Required by every Statistics Type: Year Window in years (1-10), or `none`. */
  time_aggregation?: TimeAggregation;
  /** `descriptive` and `class-distribution`, default `none`; `correlation` requires `standard`. */
  depth_ranges?: DepthRanges;
  /** `class-distribution` only (required there). */
  value_type?: ValueType;
  /** Plugin config item this request is attached to: it gates reads and deletes (docs/adr/0041). */
  config_id?: string;
}

export type TimeAggregation = number | 'none';

export interface ClassDistributionVariable {
  type: VariableType;
  /** Soil Property slug, or Soil Index Run id. */
  id: string;
}

/** `[min, max)`; an absent bound is open. At least one is present. */
export interface ClassDefinition {
  name: string;
  min?: number;
  max?: number;
}

export interface DataRequestJob extends DataRequestJobParameters, RunJobData {}

export interface SoilIndexJobParameters extends RunJobParameters {
  /** Which Soil Index to compute. */
  soil_index_type: SoilIndexType;
  /** Plugin config item this Run is attached to: it gates reading the record and deleting (docs/adr/0044). */
  config_id?: string;
}

/** `SamplingRange`: the Filter's sampling dates as applied to the scores, written by the processor (docs/adr/0058). */
export interface SoilIndexJob extends SoilIndexJobParameters, RunJobData, SamplingRange {}

/** Enqueued by a completed Soil Index Run, never by a caller. */
export interface SoilIndexTilesJob {
  /** The Soil Index Run whose tiles to pre-render. */
  run: string;
}

/**
 * An Email Event for the Admin Recipients, enqueued by the platform when it happens. It names no address: the worker
 * makes one NotificationEmailJob, on the same queue, for each Admin Recipient that chose the event.
 */
export type AdminEmailEventJob = { [Event in AdminEmailEvent]: { event: Event; values: EmailValues[Event] } }[AdminEmailEvent];

/**
 * Enqueued by the platform when an Email Event happens, never by a caller. One job per address. It holds what happened,
 * not the finished text: the event's Email Template is filled in when the email is sent.
 */
export type NotificationEmailJob = {
  [Event in EmailEvent]: { event: Event; to: string; values: EmailValues[Event] } & (Event extends EmailEvent.INVITE_SENT
    ? { invite_id: string }
    : unknown);
}[EmailEvent];
