import { describe, it, expect, jest } from '@jest/globals';
import { signInternalRequestToken } from '../../../src/utils/utils';
import { ErrorResponse } from '../../../src/utils/error';
import { parseWriteError } from '../../../src/jobs/bulk-load/BulkLoader';
import { Job } from 'pg-boss';
import request from 'supertest';
import { validate } from 'uuid';
import { app } from '../../../src/app';
import DatasetEntity from '../../../src/entities/Dataset';
import FeatureEntity from '../../../src/entities/Feature';
import FileEntity from '../../../src/entities/File';
import { BulkLoadJob } from '../../../src/interfaces/Job';
import * as BulkLoaderModule from '../../../src/jobs/bulk-load/BulkLoader';
import * as PgBossModule from '../../../src/services/PgBoss';
import { updateDatasetMetadata } from '../../../src/jobs/bulk-load/UpdateDatasetMetadata';
import DatasetService from '../../../src/services/DatasetService';
import { translateJobError } from '../../../src/errors/jobErrorMessages';
import { IngestionStatus } from '../../../src/types/data';
import { getDataSource, getEntityManager } from '../../../src/utils/data-source';
import { createReferenceTable, insertReferenceValues } from '../../../src/data-layer/ReferenceTable';
import {
  addRasterData,
  addSyntheticData,
  addSyntheticIngestionData,
  addSyntheticIngestionFile,
  getLoadedDataCount,
  syntheticDataOptions,
  syntheticIngestionDataOptions,
} from '../../../src/utils/mock';
import { getRawTableName } from '../../../src/utils/utils';
import { StatusCodes } from 'http-status-codes';

const getJob = (dataset_id: string): Job<BulkLoadJob> => {
  return {
    id: 'mock-id',
    name: 'mock-job',
    expireInSeconds: 60,
    signal: AbortSignal.timeout(10000),
    data: {
      type: 'bulk-load',
      created_by: 'test-user',
      progress_percentage: 0,
      dataset_id,
      isDataAdmin: true,
      isSuperAdmin: false,
    },
    heartbeatSeconds: 10,
  };
};

describe('BulkLoader class', () => {
  it('Bulk loading synthetic data', async () => {
    // Clone options and remove filters
    const options = JSON.parse(JSON.stringify(syntheticIngestionDataOptions));
    delete options.columnMapping.bdfi33.max_val;
    delete options.columnMapping.bdfiod.min_val;
    delete options.columnMapping.drop_records;

    const { dataset, file } = await addSyntheticIngestionData({ ...options });

    expect(dataset.status).toBe(IngestionStatus.PENDING);
    const token = signInternalRequestToken();

    const mockMakeRequest = jest
      .spyOn(BulkLoaderModule, 'makeRequest')
      .mockImplementation(async (datasetSlug: string, datasetFileMappingId: string, payload: any) => {
        const response = await request(app)
          .post(`/datasets/${datasetSlug}/dataset-file-mapping/${datasetFileMappingId}/soil-data`)
          .set('Authorization', `Bearer ${token}`)
          .send(payload);
        expect(response.statusCode).toBe(StatusCodes.CREATED);
        return response;
      });

    await BulkLoaderModule.processBulkLoad(getJob(dataset.slug));

    const createdData = await getLoadedDataCount();
    expect(createdData.n_features).toBe(2);
    expect(createdData.n_layers).toBe(17);
    // n_dataset_layers/n_observations are 2 lower than before the below-LOD fix: rows 10085/10087
    // no longer insert a literal -999 bdfi33 observation (nor the dataset_layer that only existed for it).
    expect(createdData.n_dataset_layers).toBe(19);
    expect(createdData.n_observations).toBe(22);

    const dataSource = await getDataSource();
    const repo = dataSource.getRepository(DatasetEntity);
    const datasets = await repo.find();
    expect(datasets.length).toBe(1);
    expect(datasets[0].status).toBe(IngestionStatus.LOADED);

    const queryRunner = dataSource.createQueryRunner();
    const rawTableName = getRawTableName(file.id);
    const rawTableExists = await queryRunner.hasTable(rawTableName);
    expect(rawTableExists).toBeFalsy();

    mockMakeRequest.mockRestore();
  });

  it('stores per-file cleaning stats under processing_steps.cleaning_steps, keyed by file slug', async () => {
    const options = JSON.parse(JSON.stringify(syntheticIngestionDataOptions));
    delete options.columnMapping.bdfi33.max_val;
    delete options.columnMapping.bdfiod.min_val;
    delete options.columnMapping.drop_records;

    const { dataset, file, dataMapping } = await addSyntheticIngestionData({ ...options });
    const { file: file2 } = await addSyntheticIngestionFile(dataset, dataMapping, 'test_file_2');
    const token = signInternalRequestToken();

    const mockMakeRequest = jest
      .spyOn(BulkLoaderModule, 'makeRequest')
      .mockImplementation(async (datasetSlug: string, datasetFileMappingId: string, payload: any) => {
        const response = await request(app)
          .post(`/datasets/${datasetSlug}/dataset-file-mapping/${datasetFileMappingId}/soil-data`)
          .set('Authorization', `Bearer ${token}`)
          .send(payload);
        expect(response.statusCode).toBe(StatusCodes.CREATED);
        return response;
      });

    await BulkLoaderModule.processBulkLoad(getJob(dataset.slug));

    const dataSource = await getDataSource();
    const repo = dataSource.getRepository(DatasetEntity);
    const updatedDataset = await repo.findOneByOrFail({ id: dataset.id });
    const cleaningSteps = updatedDataset.processing_steps?.cleaning_steps;

    expect(Object.keys(cleaningSteps ?? {}).sort()).toEqual([file.slug, file2.slug].sort());
    for (const slug of [file.slug, file2.slug]) {
      expect(cleaningSteps![slug]).toMatchObject({
        summary: { values_modified: expect.any(Number), rows_deleted: expect.any(Number), cells_deleted: expect.any(Number) },
        modifications: expect.any(Array),
        row_deletions: expect.any(Array),
        cell_deletions: expect.any(Array),
      });
    }

    mockMakeRequest.mockRestore();
  });

  it('reports progress: 0 while counting, <= 90 while loading, 100 when done, never going backwards', async () => {
    // Default options keep drop_records, so the fixture has user-dropped rows: the loop
    // can only reach exactly 90 if the count excludes them the same way the load does.
    const { dataset, dataMapping } = await addSyntheticIngestionData({ ...syntheticIngestionDataOptions });
    await addSyntheticIngestionFile(dataset, dataMapping, 'test_file_2');
    const token = signInternalRequestToken();

    const mockMakeRequest = jest
      .spyOn(BulkLoaderModule, 'makeRequest')
      .mockImplementation(async (datasetSlug: string, datasetFileMappingId: string, payload: any) => {
        const response = await request(app)
          .post(`/datasets/${datasetSlug}/dataset-file-mapping/${datasetFileMappingId}/soil-data`)
          .set('Authorization', `Bearer ${token}`)
          .send(payload);
        expect(response.statusCode).toBe(StatusCodes.CREATED);
        return response;
      });
    // Intercept progressReporter rather than updateJobState: BulkLoader resolves
    // progressReporter through the module namespace, so a spy is seen, whereas
    // progressReporter's own call to updateJobState is module-local and never is.
    const updates: { progress_percentage: number; progress_description: string }[] = [];
    const mockProgressReporter = jest
      .spyOn(PgBossModule, 'progressReporter')
      .mockReturnValue(async (progress_percentage, progress_description) => {
        updates.push({ progress_percentage, progress_description });
      });

    await BulkLoaderModule.processBulkLoad(getJob(dataset.slug));

    const percentages = updates.map(u => u.progress_percentage);

    expect(percentages.every(Number.isInteger)).toBe(true);
    expect(percentages).toEqual([...percentages].sort((a, b) => a - b));

    expect(updates[0]).toMatchObject({ progress_percentage: 0, progress_description: expect.stringContaining('Bulk load started') });
    expect(updates[1]).toMatchObject({ progress_percentage: 0, progress_description: 'Counting records in 2 file(s)...' });

    // Loading spans everything up to the metadata step, and must stay under the ceiling.
    const loading = updates.slice(2, -2);
    expect(Math.max(...loading.map(u => u.progress_percentage))).toBe(90);
    // Both files hold the same number of records, so the denominator is only global if
    // the bar sits at 45 when the second file starts.
    expect(loading.find(u => u.progress_description.includes('(2 of 2)'))).toMatchObject({ progress_percentage: 45 });

    expect(updates.at(-2)).toEqual({ progress_percentage: 90, progress_description: 'Computing dataset metadata...' });
    expect(updates.at(-1)).toEqual({ progress_percentage: 100, progress_description: 'Bulk load complete' });

    mockProgressReporter.mockRestore();
    mockMakeRequest.mockRestore();
  });

  it('merges cleaning_steps alongside an existing processing_steps.description rather than clobbering it', async () => {
    const { dataset } = await addSyntheticIngestionData({ ...syntheticIngestionDataOptions });
    dataset.processing_steps = { description: 'existing description' };
    await dataset.save();

    const token = signInternalRequestToken();
    const mockMakeRequest = jest
      .spyOn(BulkLoaderModule, 'makeRequest')
      .mockImplementation(async (datasetSlug: string, datasetFileMappingId: string, payload: any) => {
        const response = await request(app)
          .post(`/datasets/${datasetSlug}/dataset-file-mapping/${datasetFileMappingId}/soil-data`)
          .set('Authorization', `Bearer ${token}`)
          .send(payload);
        expect(response.statusCode).toBe(StatusCodes.CREATED);
        return response;
      });

    await BulkLoaderModule.processBulkLoad(getJob(dataset.slug));

    const dataSource = await getDataSource();
    const repo = dataSource.getRepository(DatasetEntity);
    const updatedDataset = await repo.findOneByOrFail({ id: dataset.id });

    expect(updatedDataset.processing_steps?.description).toBe('existing description');
    expect(Object.keys(updatedDataset.processing_steps?.cleaning_steps ?? {}).length).toBe(1);

    mockMakeRequest.mockRestore();
  });

  it('E08 — BL_STATS_FETCH_FAILED when the cleaning-stats fetch fails; file stays STAGED for retry', async () => {
    const { dataset, file } = await addSyntheticIngestionData({ ...syntheticIngestionDataOptions });
    const token = signInternalRequestToken();

    const mockMakeRequest = jest
      .spyOn(BulkLoaderModule, 'makeRequest')
      .mockImplementation(async (datasetSlug: string, datasetFileMappingId: string, payload: any) => {
        const response = await request(app)
          .post(`/datasets/${datasetSlug}/dataset-file-mapping/${datasetFileMappingId}/soil-data`)
          .set('Authorization', `Bearer ${token}`)
          .send(payload);
        expect(response.statusCode).toBe(StatusCodes.CREATED);
        return response;
      });

    const mockGetSoilDataStats = jest
      .spyOn(DatasetService.prototype, 'getSoilDataStats')
      .mockRejectedValue(new Error('stats computation exploded'));

    await expect(BulkLoaderModule.processBulkLoad(getJob(dataset.slug))).rejects.toMatchObject({
      name: 'JobError',
      code: 'BL_STATS_FETCH_FAILED',
      detail: expect.any(String),
    });

    const dataSource = await getDataSource();
    const datasetRepo = dataSource.getRepository(DatasetEntity);
    const updatedDataset = await datasetRepo.findOneByOrFail({ id: dataset.id });
    expect(updatedDataset.status).toBe(IngestionStatus.PENDING);

    const fileRepo = dataSource.getRepository(FileEntity);
    const updatedFile = await fileRepo.findOneByOrFail({ id: file.id });
    expect(updatedFile.status).toBe(IngestionStatus.STAGED);

    expect(translateJobError('BL_STATS_FETCH_FAILED')).toEqual({
      message: 'An unexpected error occurred during processing.',
      actions: ['Try again. If the problem persists, contact support.'],
    });

    mockMakeRequest.mockRestore();
    mockGetSoilDataStats.mockRestore();
  });

  it('merges cleaning_steps across separate bulk-load job runs on the same dataset', async () => {
    const options = JSON.parse(JSON.stringify(syntheticIngestionDataOptions));
    delete options.columnMapping.bdfi33.max_val;
    delete options.columnMapping.bdfiod.min_val;
    delete options.columnMapping.drop_records;

    const { dataset, file: fileA, dataMapping } = await addSyntheticIngestionData({ ...options });
    const token = signInternalRequestToken();

    const mockMakeRequest = jest
      .spyOn(BulkLoaderModule, 'makeRequest')
      .mockImplementation(async (datasetSlug: string, datasetFileMappingId: string, payload: any) => {
        const response = await request(app)
          .post(`/datasets/${datasetSlug}/dataset-file-mapping/${datasetFileMappingId}/soil-data`)
          .set('Authorization', `Bearer ${token}`)
          .send(payload);
        expect(response.statusCode).toBe(StatusCodes.CREATED);
        return response;
      });

    // First run: only file A is STAGED
    await BulkLoaderModule.processBulkLoad(getJob(dataset.slug));

    const dataSource = await getDataSource();
    const repo = dataSource.getRepository(DatasetEntity);
    const afterFirstRun = await repo.findOneByOrFail({ id: dataset.id });
    expect(Object.keys(afterFirstRun.processing_steps?.cleaning_steps ?? {})).toEqual([fileA.slug]);
    const firstRunReportForA = afterFirstRun.processing_steps!.cleaning_steps![fileA.slug];

    // Stage a second file on the same dataset/mapping, then run bulk-load again
    const { file: fileB } = await addSyntheticIngestionFile(dataset, dataMapping, 'test_file_run2');
    await BulkLoaderModule.processBulkLoad(getJob(dataset.slug));

    const afterSecondRun = await repo.findOneByOrFail({ id: dataset.id });
    const cleaningSteps = afterSecondRun.processing_steps?.cleaning_steps;
    expect(Object.keys(cleaningSteps ?? {}).sort()).toEqual([fileA.slug, fileB.slug].sort());
    expect(cleaningSteps![fileA.slug]).toEqual(firstRunReportForA);

    mockMakeRequest.mockRestore();
  });

  it('never makes the dataset ONGOING while it loads', async () => {
    const options = JSON.parse(JSON.stringify(syntheticIngestionDataOptions));
    delete options.columnMapping.bdfi33.max_val;
    delete options.columnMapping.bdfiod.min_val;
    delete options.columnMapping.drop_records;
    const { dataset } = await addSyntheticIngestionData({ ...options });
    dataset.status = IngestionStatus.LOADED;
    await dataset.save();

    const dataSource = await getDataSource();
    const statusOf = async () => (await dataSource.getRepository(DatasetEntity).findOneByOrFail({ id: dataset.id })).status;
    const token = signInternalRequestToken();
    const statusesWhileLoading: IngestionStatus[] = [];
    const mockMakeRequest = jest
      .spyOn(BulkLoaderModule, 'makeRequest')
      .mockImplementation(async (datasetSlug: string, datasetFileMappingId: string, payload: any) => {
        statusesWhileLoading.push(await statusOf());
        const response = await request(app)
          .post(`/datasets/${datasetSlug}/dataset-file-mapping/${datasetFileMappingId}/soil-data`)
          .set('Authorization', `Bearer ${token}`)
          .send(payload);
        expect(response.statusCode).toBe(StatusCodes.CREATED);
        return response;
      });

    await BulkLoaderModule.processBulkLoad(getJob(dataset.slug));

    expect(statusesWhileLoading.length).toBeGreaterThan(0);
    expect(statusesWhileLoading.every(status => status === IngestionStatus.LOADED)).toBe(true);
    expect(await statusOf()).toBe(IngestionStatus.LOADED);

    mockMakeRequest.mockRestore();
  });

  it('keeps a LOADED dataset LOADED when a load fails', async () => {
    const { dataset } = await addSyntheticIngestionData({ ...syntheticIngestionDataOptions });
    dataset.status = IngestionStatus.LOADED;
    await dataset.save();
    const mockMakeRequest = jest.spyOn(BulkLoaderModule, 'makeRequest').mockRejectedValue(new Error('write failed'));

    await expect(BulkLoaderModule.processBulkLoad(getJob(dataset.slug))).rejects.toMatchObject({ code: 'BL_RECORD_WRITE_FAILED' });

    const dataSource = await getDataSource();
    expect((await dataSource.getRepository(DatasetEntity).findOneByOrFail({ id: dataset.id })).status).toBe(IngestionStatus.LOADED);

    mockMakeRequest.mockRestore();
  });

  it('BL_DATASET_PUBLISHED for a PUBLISHED dataset, loading nothing', async () => {
    const { dataset, file } = await addSyntheticIngestionData({ ...syntheticIngestionDataOptions });
    dataset.status = IngestionStatus.PUBLISHED;
    await dataset.save();
    const mockMakeRequest = jest.spyOn(BulkLoaderModule, 'makeRequest');

    await expect(BulkLoaderModule.processBulkLoad(getJob(dataset.slug))).rejects.toMatchObject({
      name: 'JobError',
      code: 'BL_DATASET_PUBLISHED',
    });

    expect(mockMakeRequest).not.toHaveBeenCalled();
    const dataSource = await getDataSource();
    expect((await dataSource.getRepository(DatasetEntity).findOneByOrFail({ id: dataset.id })).status).toBe(IngestionStatus.PUBLISHED);
    expect((await dataSource.getRepository(FileEntity).findOneByOrFail({ id: file.id })).status).toBe(IngestionStatus.STAGED);

    mockMakeRequest.mockRestore();
  });

  it('Bulk loading treats POST /soil-data error properly', async () => {
    const { dataset } = await addSyntheticIngestionData({ ...syntheticIngestionDataOptions });

    const token = 'failing-token';

    const mockMakeRequest = jest
      .spyOn(BulkLoaderModule, 'makeRequest')
      .mockImplementation(async (datasetSlug: string, datasetFileMappingId: string, payload: any) => {
        const response = await request(app)
          .post(`/datasets/${datasetSlug}/dataset-file-mapping/${datasetFileMappingId}/soil-data`)
          .set('Authorization', `Bearer ${token}`)
          .send(payload);
        if (response.statusCode !== 201) {
          throw new ErrorResponse(`Failed to load data`, response.statusCode);
        }
        return response;
      });

    await expect(BulkLoaderModule.processBulkLoad(getJob(dataset.slug))).rejects.toMatchObject({
      name: 'JobError',
      code: 'BL_RECORD_WRITE_FAILED',
      detail: expect.any(String),
    });

    const createdData = await getLoadedDataCount();
    expect(createdData.n_features).toBe(0);
    expect(createdData.n_layers).toBe(0);
    expect(createdData.n_dataset_layers).toBe(0);
    expect(createdData.n_observations).toBe(0);

    const dataSource = await getDataSource();
    const repo = dataSource.getRepository(DatasetEntity);
    const datasets = await repo.find();
    expect(datasets.length).toBe(1);
    expect(datasets[0].status).toBe(IngestionStatus.PENDING);

    mockMakeRequest.mockRestore();
  });

  it('E06 — BL_RAW_TABLE_NOT_FOUND when raw staging table does not exist', async () => {
    const { dataset } = await addSyntheticIngestionData({ ...syntheticIngestionDataOptions, createTable: false });

    await expect(BulkLoaderModule.processBulkLoad(getJob(dataset.slug))).rejects.toMatchObject({
      name: 'JobError',
      code: 'BL_RAW_TABLE_NOT_FOUND',
      detail: expect.any(String),
    });
  });

  it('BL_REFERENCE_SOURCE_UNAVAILABLE when a map the File took Reference values from was unpublished after staging', async () => {
    const { dataset, file } = await addSyntheticIngestionData({ ...syntheticIngestionDataOptions });
    const entityManager = await getEntityManager();
    // bdfi33 now converts with bulk density as a Reference value
    await entityManager.query(`UPDATE soil_properties SET property_acronym = 'BulDfine' WHERE property_name = 'Bulk Density 2'`);
    await entityManager.query(
      `UPDATE unit_conversions SET conversion_formula = 'x / {soil_properties:BulDfine}' WHERE conversion_formula = 'x*10'`,
    );
    const layer = await addRasterData(undefined, {
      dataset: 'reference-map',
      dataset_status: IngestionStatus.PUBLISHED,
      visibility: 'public',
    });
    await createReferenceTable(entityManager, file.id);
    await insertReferenceValues(entityManager, file.id, 'BulDfine', [{ recordId: 10001, value: 1.3, rasterLayerId: layer.id }]);
    await entityManager.query(`UPDATE datasets SET status = $2 WHERE id = $1`, [layer.dataset_id, IngestionStatus.LOADED]);
    const mockMakeRequest = jest.spyOn(BulkLoaderModule, 'makeRequest');

    await expect(BulkLoaderModule.processBulkLoad(getJob(dataset.slug))).rejects.toMatchObject({
      name: 'JobError',
      code: 'BL_REFERENCE_SOURCE_UNAVAILABLE',
      params: { file_name: file.name, source: `'${layer.dataset.name}'` },
    });
    // Refused before anything was written, and the File is to be staged again
    expect(mockMakeRequest).not.toHaveBeenCalled();
    expect((await getLoadedDataCount()).n_observations).toBe(0);
    expect((await entityManager.getRepository(FileEntity).findOneByOrFail({ id: file.id })).status).toBe(IngestionStatus.PENDING);
    mockMakeRequest.mockRestore();
  });

  it('E07 — BL_MISSING_COLUMN_MAPPING when data_mapping_id is null', async () => {
    const { dataset, file, datasetFileMapping } = await addSyntheticIngestionData({
      ...syntheticIngestionDataOptions,
      createTable: false,
    });
    const entityManager = await getEntityManager();
    await entityManager.query(`UPDATE dataset_file_mappings SET data_mapping_id = NULL WHERE id = $1`, [datasetFileMapping.id]);

    await expect(BulkLoaderModule.processBulkLoad(getJob(dataset.slug))).rejects.toMatchObject({
      name: 'JobError',
      code: 'BL_MISSING_COLUMN_MAPPING',
      params: { file_name: file.name },
    });
  });

  it('updateDatasetMetadata sets data correctly', async () => {
    const { dataset } = await addSyntheticData({
      ...syntheticDataOptions,
      id: 1,
      soilPropertyNames: ['a', 'b'],
      depthLayers: 10,
      featureCount: 10,
    });

    const entityManager = await getEntityManager();
    await updateDatasetMetadata(entityManager, dataset.id, IngestionStatus.PUBLISHED);

    const datasetEntity = await entityManager.getRepository(DatasetEntity).findOneBy({ id: dataset.id });
    expect(datasetEntity).toBeDefined();
    expect(datasetEntity!.status).toBe(IngestionStatus.PUBLISHED);
    expect(datasetEntity!.soil_depth!).toEqual({ min: 0, max: 100 });
    expect(datasetEntity!.licenses).toEqual(['test_license_1']);
    expect(datasetEntity!.reference_period_start).toEqual('2021-01-01');
    expect(datasetEntity!.reference_period_stop).toEqual('2021-01-01');
    expect(datasetEntity!.inferred_properties?.sort()).toEqual(
      [
        'gis_datatype',
        'licenses',
        'measured_properties',
        'n_observations',
        'reference_period_start',
        'reference_period_stop',
        'soil_depth',
        'spatial_extent',
      ].sort(),
    );
    const isValidUUID1 = validate(datasetEntity!.measured_properties![0].soil_property_id);
    const isValidUUID2 = validate(datasetEntity!.measured_properties![0].procedure_id);
    expect(isValidUUID1).toBeFalsy();
    expect(isValidUUID2).toBeFalsy();

    const features = await entityManager.getRepository(FeatureEntity).find();
    const x = features.map(f => f.geom.coordinates[0]);
    const y = features.map(f => f.geom.coordinates[1]);
    const minX = x.reduce((min, current) => (current < min ? current : min), x[0]);
    const minY = y.reduce((min, current) => (current < min ? current : min), y[0]);
    expect(datasetEntity!.spatial_extent?.coordinates[0][0][0]).toBe(minX);
    expect(datasetEntity!.spatial_extent?.coordinates[0][0][1]).toBe(minY);
  });

  it.each([
    ['one feature', [[0.1, 0.1]]],
    [
      'features on one line',
      [
        [0.1, 0.1],
        [0.2, 0.1],
      ],
    ],
  ])('updateDatasetMetadata stores a Polygon extent around %s', async (_, featureCoordinates) => {
    const { dataset } = await addSyntheticData({ ...syntheticDataOptions, featureCount: featureCoordinates.length, featureCoordinates });
    const entityManager = await getEntityManager();

    await updateDatasetMetadata(entityManager, dataset.id, IngestionStatus.LOADED);

    const reloaded = await entityManager.getRepository(DatasetEntity).findOneByOrFail({ id: dataset.id });
    expect(reloaded.spatial_extent?.type).toBe('Polygon');
    const ring = reloaded.spatial_extent!.coordinates[0]!;
    const xs = ring.map(position => position[0]!);
    const ys = ring.map(position => position[1]!);
    for (const [x, y] of featureCoordinates) {
      expect(Math.min(...xs)).toBeLessThan(x!);
      expect(Math.max(...xs)).toBeGreaterThan(x!);
      expect(Math.min(...ys)).toBeLessThan(y!);
      expect(Math.max(...ys)).toBeGreaterThan(y!);
    }
  });

  // The Dataset fallback matches on these (ADR 0058), so a load must not wipe them
  it('updateDatasetMetadata keeps the Dataset values its Layers leave empty', async () => {
    const { dataset } = await addSyntheticData({ ...syntheticDataOptions, depthLayers: 2 });
    const entityManager = await getEntityManager();
    await entityManager.query(
      `UPDATE layers SET sampling_date = NULL, license = NULL, max_depth = NULL
       WHERE id IN (SELECT layer_id FROM dataset_layers WHERE dataset_id = $1)`,
      [dataset.id],
    );
    await entityManager.query(
      `UPDATE datasets
       SET reference_period_start = '2015', reference_period_stop = '2016', licenses = ARRAY['admin_license'],
           soil_depth = '{"min": 5, "max": 200}'
       WHERE id = $1`,
      [dataset.id],
    );

    await updateDatasetMetadata(entityManager, dataset.id, IngestionStatus.LOADED);

    const reloaded = await entityManager.getRepository(DatasetEntity).findOneByOrFail({ id: dataset.id });
    expect(reloaded.reference_period_start).toBe('2015');
    expect(reloaded.reference_period_stop).toBe('2016');
    expect(reloaded.licenses).toEqual(['admin_license']);
    // Per bound: the recorded min_depth wins, the missing max_depth keeps the Dataset's
    expect(reloaded.soil_depth).toEqual({ min: 0, max: 200 });
    for (const property of ['reference_period_start', 'reference_period_stop', 'licenses', 'soil_depth']) {
      expect(reloaded.inferred_properties).not.toContain(property);
    }
  });

  // A year-only date ends after any date within that year, so it is the Dataset's stop
  it('updateDatasetMetadata stores the latest-ending Layer date as the reference period stop', async () => {
    const { dataset } = await addSyntheticData({ ...syntheticDataOptions, depthLayers: 2 });
    const entityManager = await getEntityManager();
    await entityManager.query(
      `UPDATE layers SET sampling_date = CASE WHEN min_depth = 0 THEN '2015' ELSE '2015-06-01' END
       WHERE id IN (SELECT layer_id FROM dataset_layers WHERE dataset_id = $1)`,
      [dataset.id],
    );

    await updateDatasetMetadata(entityManager, dataset.id, IngestionStatus.LOADED);

    const reloaded = await entityManager.getRepository(DatasetEntity).findOneByOrFail({ id: dataset.id });
    expect(reloaded.reference_period_start).toBe('2015');
    expect(reloaded.reference_period_stop).toBe('2015');
  });
});

describe('parseWriteError', () => {
  it('returns BL_RECORD_VALIDATION_FAILED with field and issue when response contains OpenAPI validation errors', () => {
    const body = JSON.stringify({
      title: 'Bad Request',
      status: 400,
      detail: 'request/body/8/geometry must be object',
      errors: [{ path: '/body/8/geometry', message: 'must be object', errorCode: 'type.openapi.validation' }],
    });
    const error = new ErrorResponse(`Failed to load data: ${body}`, 400);

    expect(parseWriteError(error)).toMatchObject({
      name: 'JobError',
      code: 'BL_RECORD_VALIDATION_FAILED',
      params: { field: 'geometry', issue: 'must be object' },
    });
  });

  it('returns BL_RECORD_VALIDATION_FAILED with dotted path for nested fields', () => {
    const body = JSON.stringify({
      errors: [{ path: '/body/3/properties/ph', message: 'must be number' }],
    });
    const error = new ErrorResponse(`Failed to load data: ${body}`, 400);

    expect(parseWriteError(error)).toMatchObject({
      code: 'BL_RECORD_VALIDATION_FAILED',
      params: { field: 'properties.ph', issue: 'must be number' },
    });
  });

  it('returns BL_RECORD_WRITE_FAILED for a non-validation error', () => {
    const error = new ErrorResponse('Failed to load data: Internal Server Error', 500);

    expect(parseWriteError(error)).toMatchObject({
      name: 'JobError',
      code: 'BL_RECORD_WRITE_FAILED',
    });
  });
});
