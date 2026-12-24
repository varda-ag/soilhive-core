import http from 'http';
import pLimit from 'p-limit';
import { Job } from 'pg-boss';
import { EntityManager, In } from 'typeorm';
import VectorDataLoad from '../../data-layer/VectorDataLoad';
import DatasetFileMappingEntity from '../../entities/DatasetFileMapping';
import FileEntity from '../../entities/File';
import { BulkLoadJob } from '../../interfaces/Job';
import { SoilRecord } from '../../interfaces/Record';
import { RequestData } from '../../interfaces/RequestData';
import DataMappingService from '../../services/DataMappingService';
import DatasetFileMappingService from '../../services/DatasetFileMappingService';
import DatasetService from '../../services/DatasetService';
import { IngestionStatus } from '../../types/data';
import { getEntityManager } from '../../utils/data-source';
import { CleaningReport } from '../../interfaces/CleaningReport';
import { ProcessingSteps } from '../../interfaces/Dataset';
import { JobError } from '../../errors/JobError';
import ErrorService from '../../services/ErrorService';
import { ErrorResponse, getErrorMessage } from '../../utils/error';
import { log } from '../../utils/logger';
import { getLongTableName, getLoopbackUrl, getRawTableName, signInternalRequestToken } from '../../utils/utils';
import { updateDatasetMetadata } from './UpdateDatasetMetadata';
import { FileStorage } from '@flystorage/file-storage';
import FileService from '../../services/FileService';
import { jobRequestData } from '../jobRequestData';
import { createCursor, encodeCursor } from '../../utils/cursor';
import { markLoadsFiles, progressReporter } from '../../services/PgBoss';
import { DataCleaningConfig } from '../../interfaces/DataMapping';
import { dropReferenceTable, unavailableReferenceSources } from '../../data-layer/ReferenceTable';
import { referenceValueNeeds } from '../../utils/referenceValues';

// Record loading owns 0..LOAD_PROGRESS_CEILING; the remainder covers dataset metadata.
const LOAD_PROGRESS_CEILING = 90;

interface StagedFile {
  file: FileEntity;
  datasetFileMapping: DatasetFileMappingEntity;
  dataMappingConfig: DataCleaningConfig;
  recordCount: number;
}

export async function processBulkLoad(job: Job<BulkLoadJob>): Promise<void> {
  const { id: jobId, data } = job;
  const datasetService = new DatasetService();
  const entityManager = await getEntityManager();
  await new ErrorService().clearDatasetErrors(data.dataset_id, entityManager);
  const requestData = await jobRequestData(entityManager, data);
  const dataset = await datasetService.getDataset(requestData, data.dataset_id);
  const reportProgress = progressReporter(jobId);
  await reportProgress(0, `Bulk load started for dataset '${dataset.name}'`);

  // Refused when the job was created (JobService.assertLoadable); this catches one queued before that check
  if (dataset.status === IngestionStatus.PUBLISHED) {
    throw new JobError('BL_DATASET_PUBLISHED', { dataset_name: dataset.name });
  }

  const mappingService = new DatasetFileMappingService();
  const datasetFileMappings = await mappingService.getMappings(requestData, dataset.slug);

  // Process all pending files associated with this mapping
  const files = await getStagedFilesWithMapping(entityManager, datasetFileMappings);

  // Resolve every mapping and count every file before writing anything, so the progress
  // denominator spans the whole job and a missing mapping aborts before a partial load.
  await reportProgress(0, `Counting records in ${files.length} file(s)...`);
  const stagedFiles = await prepareStagedFiles(requestData, files, datasetFileMappings);
  const totalRecords = stagedFiles.reduce((sum, staged) => sum + staged.recordCount, 0);
  if (stagedFiles.length > 0) {
    await markLoadsFiles(jobId);
  }

  const cleaningSteps: Record<string, CleaningReport> = {};
  let recordsProcessed = 0;
  let lastPercentage = 0;
  for (const [index, staged] of stagedFiles.entries()) {
    const { file, datasetFileMapping, dataMappingConfig } = staged;
    const loading = `Loading '${file.name}' (${index + 1} of ${stagedFiles.length})...`;
    await reportProgress(loadPercentage(recordsProcessed, totalRecords), loading);
    await processFile(file, requestData, datasetFileMapping, dataMappingConfig, data.dataset_id, async recordsLoaded => {
      recordsProcessed += recordsLoaded;
      const percentage = loadPercentage(recordsProcessed, totalRecords);
      // Only write when the rendered percentage actually moves — batches are far
      // shorter than the client poll interval, so per-batch writes are invisible.
      if (percentage !== lastPercentage) {
        lastPercentage = percentage;
        await reportProgress(percentage, loading);
      }
    });
    await reportProgress(loadPercentage(recordsProcessed, totalRecords), `Computing cleaning statistics for '${file.name}'...`);
    try {
      cleaningSteps[file.slug] = await datasetService.getSoilDataStats(requestData, datasetFileMapping.id);
    } catch (error: any) {
      throw new JobError('BL_STATS_FETCH_FAILED', {}, error?.detail ?? error?.message);
    }
    file.status = IngestionStatus.LOADED;
    await file.save();
    // Delete raw table
    const rawTableName = getRawTableName(file.id);
    await entityManager.query(`DROP TABLE IF EXISTS "${process.env.POSTGRES_SCHEMA}"."${rawTableName}"`);
    // And the table a long File was staged in before its pivot (docs/adr/0081)
    await entityManager.query(`DROP TABLE IF EXISTS "${process.env.POSTGRES_SCHEMA}"."${getLongTableName(file.id)}"`);
    // And the Reference values sampled for it (docs/adr/0093)
    await dropReferenceTable(entityManager, file.id);
    if (data.delete_source_files) {
      // Delete source files
      const storage: FileStorage = FileService.getStorageEngine();
      // Awaited so a failure cannot surface as an unhandled rejection, but only logged: the file's
      // records are already in, and a leftover source file is not worth failing the load over.
      await storage
        .deleteFile(file.file_path)
        .catch(error => log.warn('Failed to delete source file after bulk load', { file_id: file.id, error: getErrorMessage(error) }));
    }
  }

  const existingSteps = (dataset.processing_steps ?? {}) as ProcessingSteps;
  dataset.processing_steps = {
    ...existingSteps,
    cleaning_steps: { ...existingSteps.cleaning_steps, ...cleaningSteps },
  };
  await dataset.save();

  // Calculate new dataset metadata. A failed load leaves the status alone, partial rows included: the
  // Dataset is never public (see above), and a retry is idempotent
  await reportProgress(LOAD_PROGRESS_CEILING, 'Computing dataset metadata...');
  await updateDatasetMetadata(entityManager, dataset.id, IngestionStatus.LOADED);

  // The job is still active here, so this last write lands; once the processor
  // returns, updateJobState's `state = 'active'` guard makes it a no-op.
  await reportProgress(100, 'Bulk load complete');
}

const getStagedFilesWithMapping = async (entityManager: EntityManager, mappings: DatasetFileMappingEntity[]): Promise<FileEntity[]> => {
  const repo = entityManager.getRepository(FileEntity);
  const files = await repo.find({ where: { status: IngestionStatus.STAGED, id: In(mappings.map(m => m.file_id)) } });
  return files;
};

const loadPercentage = (recordsProcessed: number, totalRecords: number): number =>
  totalRecords > 0 ? Math.round((LOAD_PROGRESS_CEILING * recordsProcessed) / totalRecords) : 0;

const prepareStagedFiles = async (
  requestData: RequestData,
  files: FileEntity[],
  mappings: DatasetFileMappingEntity[],
): Promise<StagedFile[]> => {
  const vdl = new VectorDataLoad();
  const service = new DataMappingService();
  const stagedFiles: StagedFile[] = [];
  const currentMappings = DatasetFileMappingService.currentMappingsByFile(mappings);
  for (const file of files) {
    // Cannot miss: the file list was built from these mappings' file_ids. Kept as a guard so a
    // future change to how files are selected fails loudly rather than loading an unmapped file.
    const datasetFileMapping = currentMappings.get(file.id);
    if (!datasetFileMapping || !datasetFileMapping.data_mapping_id) {
      // The normal state of a file between the upload step and the mapping step: the upload step
      // creates the mapping as a placeholder carrying only the file, with no data mapping yet.
      throw new JobError('BL_MISSING_COLUMN_MAPPING', { file_name: file.name });
    }
    const dataMappingConfig = await service.parseDataMapping(requestData, datasetFileMapping.data_mapping_id);
    let recordCount: number;
    try {
      // includeUserDropped = false to match how processFile pages the same file.
      recordCount = await vdl.getDataCount(requestData.entityManager, dataMappingConfig, file.id, false);
    } catch (error: any) {
      throw parseRawTableError(error);
    }
    await assertReferenceSourcesAvailable(requestData.entityManager, file, dataMappingConfig);
    stagedFiles.push({ file, datasetFileMapping, dataMappingConfig, recordCount });
  }
  return stagedFiles;
};

/**
 * Refuses a File whose sampled Reference values came from a map that may no longer supply them: one
 * deleted, or whose Dataset was unpublished, made private or deleted after the File was staged
 * (docs/adr/0093). Run before anything is written, so a refused load writes nothing. The File goes
 * back to PENDING, so continuing from the mapping step stages it again with the maps available now.
 */
const assertReferenceSourcesAvailable = async (entityManager: EntityManager, file: FileEntity, config: DataCleaningConfig) => {
  if (referenceValueNeeds(config).codes.length === 0) return;
  const unavailable = await unavailableReferenceSources(entityManager, file.id);
  if (unavailable.length === 0) return;
  const named = [...new Set(unavailable.flatMap(source => (source.datasetName ? [source.datasetName] : [])))];
  const source =
    named.length > 0
      ? `${named.map(name => `'${name}'`).join(', ')}${named.length < unavailable.length ? ' and a map that has since been deleted' : ''}`
      : 'a map that has since been deleted';
  await entityManager.getRepository(FileEntity).update(file.id, { status: IngestionStatus.PENDING });
  throw new JobError('BL_REFERENCE_SOURCE_UNAVAILABLE', { file_name: file.name, source });
};

const parseRawTableError = (error: any): JobError => {
  if (error?.code === '42P01' || /does not exist/.test(error?.detail ?? error?.message ?? '')) {
    return new JobError('BL_RAW_TABLE_NOT_FOUND', {}, error?.detail ?? error?.message);
  }
  return new JobError('BL_RECORD_WRITE_FAILED', {}, error?.detail ?? error?.message);
};

const processFile = async (
  file: FileEntity,
  requestData: RequestData,
  datasetFileMapping: DatasetFileMappingEntity,
  dataMappingConfig: DataCleaningConfig,
  datasetSlug: string,
  onBatchLoaded: (recordsLoaded: number) => Promise<void>,
) => {
  let cursor: string | undefined = undefined;
  const vdl = new VectorDataLoad();
  const BATCH_SIZE = 100;
  const PAYLOAD_SIZE = 10;
  const PARALLELISM = 1;
  const limit = pLimit(PARALLELISM);
  while (true) {
    // Get the data from the preview
    let results;
    try {
      results = await vdl.getDataPreview(requestData.entityManager, dataMappingConfig, file.id, BATCH_SIZE, false, cursor);
    } catch (error: any) {
      throw parseRawTableError(error);
    }

    const payloads: SoilRecord[][] = [];
    for (let i = 0; i < results.length; i += PAYLOAD_SIZE) {
      payloads.push(results.slice(i, i + PAYLOAD_SIZE));
    }

    // Make parallel requests to the loopback endpoint for each record in the preview
    const promises = payloads.map(payload => limit(() => makeRequest(datasetSlug, datasetFileMapping.id, payload)));

    try {
      await Promise.all(promises);
    } catch (error: any) {
      throw parseWriteError(error);
    }

    // Reported after the writes land, so progress only ever counts persisted records.
    await onBatchLoaded(results.length);

    if (results.length < BATCH_SIZE) {
      break;
    }

    const cursorValue = results[results.length - 1]!['record_id'] as string;
    cursor = encodeCursor(createCursor(cursorValue));
  }
};

export const parseWriteError = (error: any): JobError => {
  const raw: string = error?.message ?? '';
  const jsonStart = raw.indexOf('Failed to load data: ');
  if (jsonStart !== -1) {
    try {
      const body = JSON.parse(raw.slice(jsonStart + 'Failed to load data: '.length));
      if (Array.isArray(body?.errors) && body.errors.length > 0) {
        const first = body.errors[0];
        const field = String(first.path ?? '')
          .split('/')
          .filter(Boolean)
          .filter(seg => seg !== 'body' && isNaN(Number(seg)))
          .join('.');
        const issue = String(first.message ?? '');
        if (field && issue) {
          return new JobError('BL_RECORD_VALIDATION_FAILED', { field, issue }, raw);
        }
      }
    } catch {
      // not parseable — fall through
    }
  }
  return new JobError('BL_RECORD_WRITE_FAILED', {}, error?.detail ?? raw);
};

export const makeRequest = (datasetSlug: string, datasetFileMappingId: string, payload: any) =>
  new Promise((resolve, reject) => {
    const postData = JSON.stringify(payload);
    const token = signInternalRequestToken();

    const url = new URL(`${getLoopbackUrl()}/datasets/${datasetSlug}/dataset-file-mapping/${datasetFileMappingId}/soil-data`);
    const options = {
      method: 'POST',
      payload: JSON.stringify(payload),
      headers: {
        'Content-Type': 'application/json',
        'Content-Length': Buffer.byteLength(postData),
        Authorization: `Bearer ${token}`,
      },
    };
    const clientReq = http.request(url, options, serverRes => {
      let data = '';
      serverRes.on('data', chunk => (data += chunk));
      serverRes.on('end', () => {
        if (serverRes.statusCode !== 201) {
          reject(new ErrorResponse(`Failed to load data: ${data}`, serverRes.statusCode));
        } else {
          const response = { status: serverRes.statusCode, data: data ? JSON.parse(data) : undefined };
          resolve(response);
        }
      });
    });
    clientReq.on('error', reject);
    clientReq.write(postData); // Send JSON payload
    clientReq.end();
  });
