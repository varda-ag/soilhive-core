import { StatusCodes } from 'http-status-codes';
import { RequestData } from '../interfaces/RequestData';
import { ErrorResponse } from '../utils/error';
import FileEntity from '../entities/File';
import { datasetCapabilities, datasetExistsFor, getSubject, isPrivilegedCaller } from '../utils/auth';
import DatasetEntity from '../entities/Dataset';
import { CreateDatasetInput, UpdateDatasetInput } from '../types/DatasetInput';
import { getEntity } from '../utils/slugs';
import { EntityType, GISDataType, IngestionStatus } from '../types/data';
import { epsgMap } from '../assets/epsgMap';
import { JobQueues } from '../types/enums';
import VectorDataLoad from '../data-layer/VectorDataLoad';
import DataMappingService from './DataMappingService';
import DatasetFileMappingService from './DatasetFileMappingService';
import { CleaningReport } from '../interfaces/CleaningReport';
import { bumpCacheEpoch } from '../utils/cache-epoch';
import { refreshDaiStats } from '../data-layer/DaiStats';
import JobService from './JobService';
import { RefreshDaiStatsJob } from '../interfaces/Job';
import { ProcessingSteps } from '../interfaces/Dataset';
import { assertNoUnfinishedJob, getPublishingVersions, getUnfinishedJobs, VERSION_ACTIVE_QUEUES } from '../data-layer/DatasetJobs';
import { getOpenVersions } from '../data-layer/DatasetVersions';
import { In, IsNull } from 'typeorm';
import { getRasterFileBboxes } from '../data-layer/DatasetBbox';
import { GdalCLI, type Envelope } from '../utils/GdalCLI';
import * as turf from '@turf/turf';
import { substituteClassLabels } from '../utils/soilPropertyClasses';
import { isDeepStrictEqual } from 'util';
import { VERSION_READ_ONLY_FIELDS } from './DatasetVersionService';

const vdl = new VectorDataLoad();
const dmService = new DataMappingService();
const dfmService = new DatasetFileMappingService();

// Delay (seconds) before a REFRESH_DAI_STATS job becomes visible to workers,
// so the enqueuing request's transaction has committed by the time it runs
const DAI_REFRESH_START_AFTER_SECONDS = 5;
export default class DatasetService {
  /**
   * The catalog listing. Only a Privileged caller is shown Datasets that are not PUBLISHED. Versions
   * are left out: each shows on the Dataset it is a version of, as `pending_version`.
   */
  getDatasets = async (requestData: RequestData): Promise<DatasetEntity[]> => {
    const repo = requestData.entityManager.getRepository(DatasetEntity);
    const entities = await repo.find({
      where: isPrivilegedCaller(requestData.token) ? { version_of: IsNull() } : { status: IngestionStatus.PUBLISHED },
    });
    entities.map(e => {
      this.decorateWithCapabilities(e, requestData);
      this.decoratePreprocessingSteps(e);
    });
    return entities;
  };

  /**
   * Resolves a Dataset by slug for any caller. A non-privileged caller gets 404 on a non-PUBLISHED dataset.
   */
  getDataset = async (requestData: RequestData, slug: string): Promise<DatasetEntity> => {
    const entity = await getEntity(requestData, DatasetEntity, EntityType.DATASET, slug);
    if (!datasetExistsFor(requestData.token, entity.status)) {
      throw new ErrorResponse(`Resource '${slug}' not found`, StatusCodes.NOT_FOUND);
    }
    this.decorateWithCapabilities(entity, requestData);
    this.decoratePreprocessingSteps(entity);
    return entity;
  };

  createDataset = async (requestData: RequestData, data: CreateDatasetInput): Promise<DatasetEntity> => {
    const repo = requestData.entityManager.getRepository(DatasetEntity);

    this.assertSoilDepth(data.soil_depth);
    const subject = getSubject(requestData);
    const dataset = repo.create({
      ...data,
      processing_steps: data.preprocessing_steps ? this.toProcessingSteps(data.preprocessing_steps) : null,
      created_by: subject,
      updated_by: subject,
    });

    try {
      const saved = await repo.save(dataset);
      const reloaded = await repo.findOneBy({ id: saved.id });
      this.decorateWithCapabilities(reloaded!, requestData);
      this.decoratePreprocessingSteps(reloaded!);
      return reloaded!;
    } catch (error: any) {
      if (error.code === '23505') {
        // unique violation
        throw new ErrorResponse(`Dataset with name '${data.name}' already exists`, StatusCodes.CONFLICT);
      }
      throw error;
    }
  };

  updateDataset = async (requestData: RequestData, slug: string, data: UpdateDatasetInput): Promise<DatasetEntity> => {
    const repo = requestData.entityManager.getRepository(DatasetEntity);
    const subject = getSubject(requestData);

    const dataset: DatasetEntity = await getEntity(requestData, DatasetEntity, EntityType.DATASET, slug);
    if (dataset.version_of && data.status === IngestionStatus.PUBLISHED) {
      // The CHECK constraint refuses it too; this says what to do instead
      throw new ErrorResponse(
        `Dataset '${dataset.name}' is a version, which goes live by being published into the dataset it is a version of`,
        StatusCodes.CONFLICT,
      );
    }
    if (dataset.version_of) {
      this.assertVersionInfoUnchanged(dataset, data);
    }
    this.assertSoilDepth(data.soil_depth);

    const existingSteps = (dataset.processing_steps ?? {}) as ProcessingSteps;
    const nextProcessingSteps: ProcessingSteps | null = data.preprocessing_steps
      ? { ...existingSteps, description: data.preprocessing_steps }
      : (dataset.processing_steps ?? null);

    const now = new Date();
    // Publishing puts the Dataset's data live. That includes a re-publish: an unpublished Dataset can be
    // loaded into, so its data may have changed while it was down.
    const isPublish = data.status === IngestionStatus.PUBLISHED && dataset.status !== IngestionStatus.PUBLISHED;
    repo.merge(dataset, {
      ...data,
      processing_steps: nextProcessingSteps,
      updated_by: subject,
      updated_at: now,
      ...(isPublish ? { data_updated_at: now } : {}),
    });

    const saved = await repo.save(dataset);
    // status and gis_datatype flip a dataset in/out of the DAI aggregate, which
    // counts PUBLISHED non-raster datasets only (publish/unpublish goes through here)
    if (data.gis_datatype !== undefined || data.status !== undefined) {
      // Async DAI refresh. startAfter keeps the worker from picking the job up
      // before this request's transaction commits (the enqueue goes through
      // pg-boss's own connection): a refresh computed from pre-commit state
      // would never be retried (only an Interruption is).
      const jobService = new JobService();
      await jobService.createJob(
        requestData,
        {
          type: JobQueues.REFRESH_DAI_STATS,
          dataset_ids: [dataset.id],
        } as RefreshDaiStatsJob,
        { startAfter: DAI_REFRESH_START_AFTER_SECONDS },
      );
    }
    await bumpCacheEpoch();
    const reloaded = await repo.findOneBy({ id: saved.id });
    this.decorateWithCapabilities(reloaded!, requestData);
    this.decoratePreprocessingSteps(reloaded!);
    return reloaded!;
  };

  /**
   * A Version's general information is read-only: its name is the placeholder openVersion gives it,
   * and its descriptive metadata is v1's, which is edited on v1. Sending a field unchanged is accepted,
   * so a form that posts every field still saves.
   */
  /**
   * Refuses a soil_depth whose min isn't shallower than its max, as cleaning drops such a Layer and the Raster Load
   * such a Band. The schema checks each bound alone (whole, not negative). A sent soil_depth replaces the stored
   * one whole, so the sent value is the one to check.
   */
  private assertSoilDepth = (soilDepth: object | null | undefined): void => {
    const { min, max } = (soilDepth ?? {}) as { min?: number | null; max?: number | null };
    if (min != null && max != null && min >= max) {
      throw new ErrorResponse(`soil_depth min (${min} cm) must be shallower than its max (${max} cm)`, StatusCodes.BAD_REQUEST);
    }
  };

  private assertVersionInfoUnchanged = (version: DatasetEntity, data: UpdateDatasetInput): void => {
    const current: Record<string, unknown> = {
      name: version.name,
      preprocessing_steps: (version.processing_steps as ProcessingSteps | null)?.description ?? null,
      ...Object.fromEntries(VERSION_READ_ONLY_FIELDS.map(field => [field, version[field] ?? null])),
    };
    const changed = Object.keys(current).filter(
      field => field in data && !isDeepStrictEqual(data[field as keyof UpdateDatasetInput] ?? null, current[field]),
    );
    if (changed.length > 0) {
      throw new ErrorResponse(
        `Dataset '${version.name}' is a version, whose general information can't be changed (${changed.join(', ')}): edit it on the dataset it is a version of`,
        StatusCodes.CONFLICT,
      );
    }
  };

  deleteDataset = async (requestData: RequestData, slug: string, syncDaiRefresh = false): Promise<void> => {
    const dataset = await getEntity(requestData, DatasetEntity, EntityType.DATASET, slug);
    const subject = getSubject(requestData);

    dataset.status = IngestionStatus.ARCHIVED;
    dataset.updated_by = subject;
    await dataset.save();
    await requestData.entityManager.getRepository(DatasetEntity).softRemove(dataset);
    if (syncDaiRefresh) {
      // The bulk-delete job hard-deletes the dataset_layers rows right after this
      // call, and the scoped refresh resolves affected features through them — so
      // it must run inline, before returning (see refreshDaiStats)
      await refreshDaiStats(requestData.entityManager, [dataset.id]);
    } else {
      // Async DAI refresh, delayed past the request transaction commit (see updateDataset)
      const jobService = new JobService();
      await jobService.createJob(
        requestData,
        {
          type: JobQueues.REFRESH_DAI_STATS,
          dataset_ids: [dataset.id],
        } as RefreshDaiStatsJob,
        { startAfter: DAI_REFRESH_START_AFTER_SECONDS },
      );
    }
    await bumpCacheEpoch();
  };

  getEpsgCodes = (): { code: number; name: string }[] => {
    return Object.entries(epsgMap).map(([code, name]) => ({ code: Number(code), name }));
  };

  decorateWithCapabilities = (dataset: DatasetEntity, requestData: RequestData) => {
    dataset.capabilities = datasetCapabilities(requestData, dataset);
  };

  /**
   * Sets `queued_job` and `active_job` for a Privileged caller, the only one shown a Dataset's
   * pending work. Called by the read endpoints rather than getDataset, which the job processors also use.
   */
  decorateWithJobs = async (requestData: RequestData, datasets: DatasetEntity[]): Promise<void> => {
    if (!isPrivilegedCaller(requestData.token) || datasets.length === 0) {
      return;
    }
    const slugs = datasets.map(d => d.slug);
    const { queued, active } = await getUnfinishedJobs(requestData.entityManager, slugs);
    for (const dataset of datasets) {
      dataset.queued_job = queued.get(dataset.slug) ?? null;
      dataset.active_job = active.get(dataset.slug) ?? null;
    }
  };

  /**
   * Leaves out `created_by` and `updated_by` for a caller that is not Privileged. They hold the
   * Subject of whoever created and last edited the Dataset, usually an email, and the read endpoints
   * are open to anonymous callers; the Admin Portal shows them to admins. Called by the read endpoints
   * only, like decorateWithJobs: the entity must not be saved after.
   */
  hideEditors = (requestData: RequestData, datasets: DatasetEntity[]): void => {
    if (isPrivilegedCaller(requestData.token)) {
      return;
    }
    for (const dataset of datasets) {
      const editors: Partial<Pick<DatasetEntity, 'created_by' | 'updated_by'>> = dataset;
      delete editors.created_by;
      delete editors.updated_by;
    }
  };

  /**
   * For a Privileged caller, the only one shown a Version:
   * - sets `pending_version` on each Dataset: its open Version, with that Version's Queued and
   *   running job, or null;
   * - on a Version, replaces `version_of` with that Dataset's slug, since responses never expose a
   *   Dataset's primary key.
   * Called by the read endpoints only: it rewrites `version_of`, so the entity must not be saved after.
   */
  decorateWithVersions = async (requestData: RequestData, datasets: DatasetEntity[]): Promise<void> => {
    if (!isPrivilegedCaller(requestData.token) || datasets.length === 0) {
      return;
    }
    const em = requestData.entityManager;
    const versions = await getOpenVersions(
      em,
      datasets.filter(d => !d.version_of).map(d => d.id),
    );
    const slugs = [...versions.values()].map(v => v.slug);
    const { queued, active } = await getUnfinishedJobs(em, slugs, VERSION_ACTIVE_QUEUES);
    // A publish locks v1 by dataset_id, so it's none of the Version's jobs above: it names the Version by version_id
    const publishing = await getPublishingVersions(em, slugs);
    const parentIds = datasets.map(d => d.version_of).filter((id): id is string => !!id);
    const parents =
      parentIds.length > 0 ? await em.getRepository(DatasetEntity).find({ where: { id: In(parentIds) }, withDeleted: true }) : [];
    const parentSlugs = new Map(parents.map(p => [p.id, p.slug]));
    for (const dataset of datasets) {
      if (dataset.version_of) {
        dataset.version_of = parentSlugs.get(dataset.version_of) ?? null;
        dataset.pending_version = null;
        continue;
      }
      const version = versions.get(dataset.id);
      dataset.pending_version = version
        ? {
            slug: version.slug,
            name: version.name,
            number: version.version_number,
            status: version.status,
            updated_at: version.updated_at,
            queued_job: queued.get(version.slug) ?? null,
            active_job: active.get(version.slug) ?? null,
            publishing: publishing.has(version.slug),
          }
        : null;
    }
  };

  /**
   * Sets `bbox`, the Dataset's Bounding box: for a raster Dataset the narrowest one around its
   * Raster Layers' Files, for any other its spatial_extent's own. Null exactly when spatial_extent is.
   */
  decorateWithBbox = async (requestData: RequestData, datasets: DatasetEntity[]): Promise<void> => {
    const rasterIds = datasets.filter(d => d.spatial_extent && d.gis_datatype === GISDataType.RASTER).map(d => d.id);
    const fileBboxes =
      rasterIds.length > 0 ? await getRasterFileBboxes(requestData.entityManager, rasterIds) : new Map<string, Envelope[]>();
    for (const dataset of datasets) {
      const files = fileBboxes.get(dataset.id);
      if (!dataset.spatial_extent) dataset.bbox = null;
      else dataset.bbox = files ? GdalCLI.envelopeUnion(files) : (turf.bbox(dataset.spatial_extent) as Envelope);
    }
  };

  /**
   * Refuses an edit with 409 while the Dataset has a Bulk Load, Raster Load or Purge Queued or
   * running (docs/adr/0042). Called by the edit endpoints only: the jobs write through the same
   * service methods and must not lock themselves out.
   */
  assertEditable = async (requestData: RequestData, slug: string): Promise<void> => {
    const dataset = await getEntity(requestData, DatasetEntity, EntityType.DATASET, slug);
    await assertNoUnfinishedJob(requestData.entityManager, dataset);
  };

  decoratePreprocessingSteps = (dataset: DatasetEntity) => {
    const ps = dataset.processing_steps as ProcessingSteps | null | undefined;
    dataset.preprocessing_steps = ps?.description ?? null;
  };

  private toProcessingSteps = (value: string | null): ProcessingSteps | null => {
    return value ? { description: value } : null;
  };

  /**
   * Refuses with 409 previewing a File that isn't STAGED. Only a STAGED File has the raw table the
   * preview reads: file-to-db creates it, and a bulk load drops it once the File is LOADED. Without
   * this, the preview fails on the missing table with Postgres's "relation … does not exist".
   *
   * Checked by the preview routes only: the bulk load reads a File's stats while it is still STAGED.
   */
  async assertFileStaged(requestData: RequestData, datasetFileMappingId: string): Promise<void> {
    const datasetFileMapping = await dfmService.getDatasetFileMapping(requestData, datasetFileMappingId);
    const file = datasetFileMapping.file_id
      ? await requestData.entityManager.getRepository(FileEntity).findOneBy({ id: datasetFileMapping.file_id })
      : null;
    if (file && file.status !== IngestionStatus.STAGED) {
      const reason = file.status === IngestionStatus.LOADED ? 'it is already loaded' : "it hasn't been processed yet";
      throw new ErrorResponse(`File '${file.slug}' has no staged data to preview: ${reason}`, StatusCodes.CONFLICT);
    }
  }

  async getSoilData(requestData: RequestData, datasetFileMappingId: string, limit: number, cursor?: string, sort?: string) {
    const datasetFileMapping = await dfmService.getDatasetFileMapping(requestData, datasetFileMappingId);
    const dataMappingConfig = await dmService.parseDataMapping(requestData, datasetFileMapping.data_mapping_id!);
    const results = await vdl.getDataPreview(
      requestData.entityManager,
      dataMappingConfig,
      datasetFileMapping.file_id!,
      limit,
      true,
      cursor,
      sort,
    );
    return substituteClassLabels(results, dataMappingConfig.property_cols);
  }

  async getSoilDataCount(requestData: RequestData, datasetFileMappingId: string): Promise<number> {
    const datasetFileMapping = await dfmService.getDatasetFileMapping(requestData, datasetFileMappingId);
    const dataMappingConfig = await dmService.parseDataMapping(requestData, datasetFileMapping.data_mapping_id!);
    return vdl.getDataCount(requestData.entityManager, dataMappingConfig, datasetFileMapping.file_id!);
  }

  async getSoilDataStats(requestData: RequestData, datasetFileMappingId: string): Promise<CleaningReport> {
    const datasetFileMapping = await dfmService.getDatasetFileMapping(requestData, datasetFileMappingId);
    const dataMappingConfig = await dmService.parseDataMapping(requestData, datasetFileMapping.data_mapping_id!);
    return vdl.getDataPreviewStats(requestData.entityManager, dataMappingConfig, datasetFileMapping.file_id!);
  }
}
