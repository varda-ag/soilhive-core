import { describe, it, expect, beforeAll, beforeEach, afterAll, afterEach, jest } from '@jest/globals';
import * as fs from 'fs';
import * as path from 'path';
import * as os from 'os';
import { extractZip } from '../../../src/utils/zip';
import request from 'supertest';
import { FileStorage } from '@flystorage/file-storage';
import { app } from '../../../src/app';
import {
  addDataset,
  addSyntheticData,
  syntheticDataOptions,
  addRasterData,
  addSoilProperty,
  addCategory,
  addFile,
  addAssetToRasterLayer,
  addRasterLayerAsset,
} from '../../../src/utils/mock';
import * as PgBossModule from '../../../src/services/PgBoss';
import { getPgBoss, initPgBoss, PG_BOSS_SCHEMA, stopPgBoss } from '../../../src/services/PgBoss';
import { getExportBatchSize, getExportXlsxMaxRecords, sanitizeField, sleep } from '../../../src/utils/utils';
import { RasterFileFormat, VectorFileFormat } from '../../../src/jobs/soil-export/types';
import { RasterFileWriter } from '../../../src/jobs/soil-export/RasterFileWriter';
import { StatusCodes } from 'http-status-codes';
import { SoilDataSample } from '../../../src/interfaces/SoilDataSample';
import * as exportHelpers from '../../../src/jobs/soil-export/exportHelpers';
import * as storageHelpers from '../../../src/jobs/soil-export/storageHelpers';
import * as submissionCheck from '../../../src/jobs/soil-export/submissionCheck';
import DatasetEntity from '../../../src/entities/Dataset';
import RasterLayerEntity from '../../../src/entities/RasterLayer';
import FileEntity from '../../../src/entities/File';
import { RasterFileMetadata } from '../../../src/interfaces/File';
import { getDataSource } from '../../../src/utils/data-source';
import { JsonStorage } from '../../../src/entities/JsonStorage';
import { THEME_CONFIG_ID } from '../../../src/constants/constants';
import { GdalCLI } from '../../../src/utils/GdalCLI';
import { GISDataType, IngestionStatus } from '../../../src/types/data';
import { log } from '../../../src/utils/logger';
import { addRasterFilterData, addRasterFilterMappings, getDataAdminToken } from '../../helper';
import * as RasterUtilsModule from '../../../src/utils/raster';
import { fromFile } from 'geotiff';
import * as computeRasterFootprints from '../../../src/scripts/computeRasterFootprints';
import { writableAsset, writableAssets } from '../../assets';

// addRasterData ingests through the real pipeline — at the production MIN_TILES=256 floor that's 60s+ per call even for
// these tiny fixtures.
(computeRasterFootprints as unknown as { MIN_TILES: number }).MIN_TILES = 16;

const storageRoot = process.env.LOCAL_STORAGE_ROOT_FOLDER!;

async function ensureFileWithRealCrsMetadata(filePath: string): Promise<void> {
  const info = await GdalCLI.gdalinfo(filePath);
  const epsg = GdalCLI.extractEpsgFromWkt(info.coordinateSystem?.wkt);
  const metadata: RasterFileMetadata = {
    is_raster: true,
    size: info.size ?? [0, 0],
    band_count: info.bands?.length ?? 1,
    raster_bands: [],
    ...(epsg !== undefined && { epsg }),
    ...(info.coordinateSystem?.wkt && { wkt: info.coordinateSystem.wkt }),
  };
  const dataSource = await getDataSource();
  const repo = dataSource.getRepository(FileEntity);
  const existing = await repo.findOneBy({ file_path: filePath });
  if (existing) {
    existing.metadata = metadata;
    await repo.save(existing);
    return;
  }
  await repo.save(
    repo.create({
      name: path.basename(filePath),
      file_path: filePath,
      created_by: 'tests',
      status: IngestionStatus.LOADED,
      metadata,
    }),
  );
}

async function readPixelValue(tifPath: string, lon: number, lat: number): Promise<number> {
  const tiff = await fromFile(tifPath);
  const image = await tiff.getImage(0);
  const [minX, , , maxY] = image.getBoundingBox() as [number, number, number, number];
  const width = image.getWidth();
  const height = image.getHeight();
  const pixW = (image.getBoundingBox()[2] - minX) / width;
  const pixH = (maxY - image.getBoundingBox()[1]) / height;
  const px = Math.floor((lon - minX) / pixW);
  const py = Math.floor((maxY - lat) / pixH);
  const rasters = await image.readRasters({ window: [px, py, px + 1, py + 1], samples: [0] });
  return (rasters[0] as ArrayLike<number>)[0] as number;
}

async function hasNonNodataPixel(tifPath: string, nodataValue: number): Promise<boolean> {
  const tiff = await fromFile(tifPath);
  const image = await tiff.getImage(0);
  const rasters = await image.readRasters({ samples: [0] });
  const data = rasters[0] as ArrayLike<number>;
  for (let i = 0; i < data.length; i++) {
    if (data[i] !== nodataValue) return true;
  }
  return false;
}

async function countNonNodataPixels(tifPath: string, nodataValue: number): Promise<number> {
  const tiff = await fromFile(tifPath);
  const image = await tiff.getImage(0);
  const rasters = await image.readRasters({ samples: [0] });
  const data = rasters[0] as ArrayLike<number>;
  let count = 0;
  for (let i = 0; i < data.length; i++) {
    if (data[i] !== nodataValue) count++;
  }
  return count;
}
// About 31 km²
const aoi = {
  type: 'Polygon' as const,
  coordinates: [
    [
      [0.1, 0.1],
      [0.15, 0.1],
      [0.15, 0.15],
      [0.1, 0.15],
      [0.1, 0.1],
    ],
  ],
};

const authorized = (req: request.Test, token?: string) => (token ? req.set('Authorization', `Bearer ${token}`) : req);

// Returns the job once it has completed or failed
async function submitExport(datasetIds: string[], formats: string[], token?: string, geometry: object = aoi) {
  const filterResponse = await request(app)
    .post('/data-filters')
    .send({ geometries: [geometry], parameters: {} });
  expect(filterResponse.statusCode).toBe(StatusCodes.CREATED);

  return authorized(request(app).post('/jobs'), token).send({
    type: 'export',
    filter_id: filterResponse.body.id,
    dataset_ids: datasetIds,
    formats,
  });
}

const setExportLimits = async (exportLimits: object) => {
  const dataSource = await getDataSource();
  await dataSource.getRepository(JsonStorage).save({ id: THEME_CONFIG_ID, data: { exportLimits } });
};

async function runExport(datasetIds: string[], formats: string[], token?: string, geometry: object = aoi): Promise<any> {
  const exportJobResponse = await submitExport(datasetIds, formats, token, geometry);
  expect(exportJobResponse.statusCode).toBe(StatusCodes.CREATED);

  for (let attempts = 0; attempts < 120; attempts++) {
    await sleep(500);
    const { body } = await authorized(request(app).get(`/jobs/${exportJobResponse.body.id}`), token);
    if (body.status === 'completed' || body.status === 'failed') return body;
  }
  throw new Error('Export job did not finish');
}

// `cancelDuring` places the cancel inside a step of the job. Returns the job once its worker is done with it, and what it logged
async function runCancelledExport(
  cancelDuring: (cancel: () => Promise<void>) => void,
  datasetIds: string[],
  formats: string[],
  geometry: object = aoi,
) {
  const infoSpy = jest.spyOn(log, 'info');
  const warnSpy = jest.spyOn(log, 'warn');
  const errorSpy = jest.spyOn(log, 'error');

  let setJobId!: (id: string) => void;
  const submittedJobId = new Promise<string>(resolve => (setJobId = resolve));
  cancelDuring(async () => {
    await request(app).delete(`/jobs/${await submittedJobId}`);
  });

  const exportJobResponse = await submitExport(datasetIds, formats, undefined, geometry);
  expect(exportJobResponse.statusCode).toBe(StatusCodes.CREATED);
  const jobId: string = exportJobResponse.body.id;
  setJobId(jobId);

  const messages = (spy: typeof infoSpy) =>
    spy.mock.calls
      .filter(([message, attributes]) => message.includes(jobId) || attributes?.job_id === jobId || attributes?.jobId === jobId)
      .map(([message]) => message);

  for (let attempts = 0; attempts < 60; attempts++) {
    await sleep(500);
    if (messages(infoSpy).includes('Job completed') || messages(errorSpy).includes('Job failed')) {
      const { body: job } = await request(app).get(`/jobs/${jobId}`);
      return { job, warnings: messages(warnSpy), errors: messages(errorSpy) };
    }
  }
  throw new Error('The worker did not finish the cancelled export');
}

async function downloadAndExtract(downloadPath: string): Promise<string> {
  const escapedDownloadPath = downloadPath.replace(/\//g, '%2F');
  const downloadResponse = await request(app)
    .get(`/downloads/${escapedDownloadPath}`)
    .buffer()
    .parse((res, callback) => {
      res.setEncoding('binary');
      let data = '';
      res.on('data', chunk => {
        data += chunk;
      });
      res.on('end', () => {
        callback(null, Buffer.from(data, 'binary'));
      });
    });
  expect(downloadResponse.statusCode).toBe(StatusCodes.OK);

  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'export-test-'));
  const zipPath = path.join(tempDir, 'export.zip');
  fs.writeFileSync(zipPath, downloadResponse.body);

  const extractDir = path.join(tempDir, 'extracted');
  fs.mkdirSync(extractDir, { recursive: true });
  await extractZip(zipPath, { dir: extractDir });
  return extractDir;
}

describe('Soil Export Job Integration Test', () => {
  beforeAll(async () => {
    const rasterAssetsDir = writableAssets('raster');
    fs.cpSync(rasterAssetsDir, storageRoot, { recursive: true });
    await initPgBoss();
    await sleep(2000); // Wait for pg-boss table to be ready
  });

  afterAll(async () => {
    await stopPgBoss();
    for (const entry of fs.readdirSync(storageRoot)) {
      fs.rmSync(path.join(storageRoot, entry), { recursive: true, force: true });
    }
  });

  describe('Raster and vector datasets', () => {
    const filterPolygon = {
      type: 'Polygon' as const,
      coordinates: [
        [
          [-80.817984705196, -33.783002865481436],
          [-80.76723043805315, -33.783002865481436],
          [-80.76723043805315, -33.74798702332339],
          [-80.817984705196, -33.74798702332339],
          [-80.817984705196, -33.783002865481436],
        ],
      ],
    };
    let dataset: DatasetEntity | null = null;
    let raster_layer: RasterLayerEntity | null = null;
    let laboratoryMethod: string | null = null;

    beforeEach(async () => {
      // Add soil property prior to raster ingestion to ensure standard unit is set
      const spCategory = await addCategory('Chemical');
      await addSoilProperty('Aluminium', spCategory.id, 'mg/kg');
      laboratoryMethod = 'ammonium chloride [NH4Cl]';
      raster_layer = await addRasterData(undefined, {
        visibility: 'public',
        dataset_status: IngestionStatus.PUBLISHED,
        soilProperty: 'Aluminium',
        layerFields: {
          laboratoryMethod,
        },
      });
      ({ dataset } = await addSyntheticData({
        ...syntheticDataOptions,
        id: 200,
        depthLayers: 1,
        featureCount: 2,
        observationsPerLayer: 2,
        soilPropertyNames: ['C/N ratio'],
        featureCoordinates: [
          [-80.8013337, -33.759169],
          [-80.7786728, -33.772006],
        ],
        spatial_extent: [-81, -34, -79, -32],
      }));
    });

    it('vector dataset - should create observations, queue export job, wait for completion, download and verify file', async () => {
      const filterResponse = await request(app)
        .post('/data-filters')
        .send({
          geometries: [filterPolygon],
          parameters: {},
        });

      expect(filterResponse.statusCode).toBe(201);
      const filterId = filterResponse.body.id;
      expect(filterId).toBeDefined();

      // 3. Queue an export job via API
      const exportJobResponse = await request(app)
        .post('/jobs')
        .send({
          type: 'export',
          filter_id: filterId,
          dataset_ids: [dataset!.slug],
          formats: [VectorFileFormat.CSV],
        });

      expect(exportJobResponse.statusCode).toBe(201);
      const jobId = exportJobResponse.body.id;
      expect(jobId).toBeDefined();

      // 4. Poll for job completion
      let jobStatus = 'created';
      let attempts = 0;
      const maxAttempts = 60; // Wait up to 60 seconds
      let completedJob: any;

      while (jobStatus !== 'completed' && attempts < maxAttempts) {
        await sleep(1000); // Wait 1 second between polls
        attempts++;

        const statusResponse = await request(app).get(`/jobs/${jobId}`);
        expect(statusResponse.statusCode).toBe(200);

        completedJob = statusResponse.body;
        jobStatus = completedJob.status;

        // If job failed, throw error
        if (jobStatus === 'failed') {
          throw new Error(`Job failed: ${JSON.stringify(completedJob)}`);
        }
      }

      expect(jobStatus).toBe('completed');
      expect(completedJob.data.download_path).toBeDefined();
      expect(completedJob.data.progress_percentage).toBe(100);

      // 5. Download the file
      const downloadPath = completedJob.data.download_path;
      // The API expects path separators to be encoded as %2F
      const escapedDownloadPath = downloadPath.replace(/\//g, '%2F');

      const downloadResponse = await request(app)
        .get(`/downloads/${escapedDownloadPath}`)
        .buffer()
        // Explicitly tell SuperTest NOT to parse this as JSON/Object
        .parse((res, callback) => {
          res.setEncoding('binary');
          let data = '';
          res.on('data', chunk => {
            data += chunk;
          });
          res.on('end', () => {
            callback(null, Buffer.from(data, 'binary'));
          });
        });

      expect(downloadResponse.statusCode).toBe(StatusCodes.OK);

      // 6. Save and verify the zip file
      const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'export-test-'));
      const zipPath = path.join(tempDir, 'export.zip');

      fs.writeFileSync(zipPath, downloadResponse.body);

      // Verify zip file exists and is not empty
      expect(fs.existsSync(zipPath)).toBe(true);
      const stats = fs.statSync(zipPath);
      expect(stats.size).toBeGreaterThan(0);

      // Extract and verify contents
      const extractDir = path.join(tempDir, 'extracted');
      fs.mkdirSync(extractDir, { recursive: true });
      await extractZip(zipPath, { dir: extractDir });

      // List extracted files (zip should contain files at root level)
      const extractedFiles = fs.readdirSync(extractDir);
      expect(extractedFiles.length).toBeGreaterThan(0);

      // Should contain at least a README file
      const readmeFile = extractedFiles.find((file: string) => file.toLowerCase().includes('readme'));
      expect(readmeFile).toBeDefined();

      // Find CSV files (should have files for each property)
      const csvFiles = extractedFiles.filter((file: string) => file.toLowerCase().endsWith('.csv'));
      expect(csvFiles.length).toBeGreaterThan(0);

      // Verify CSV content contains expected data
      for (const csvFile of csvFiles) {
        const csvPath = path.join(extractDir, csvFile as string);
        const csvContent = fs.readFileSync(csvPath, 'utf-8');
        expect(csvContent).toBeTruthy();
        expect(csvContent.length).toBeGreaterThan(0);

        // Check for expected headers/columns
        const lines = csvContent.split('\n').filter(line => line.trim().length > 0);
        expect(lines.length).toBeGreaterThan(1); // Header + at least one data row

        // Verify it contains dataset name
        expect(csvContent.toLowerCase()).toContain(dataset!.slug.toLowerCase());
      }

      // Cleanup
      fs.rmSync(tempDir, { recursive: true, force: true });
    });

    it('should create one output file with one raster band and one vector layer when format requested is GPKG', async () => {
      const filterResponse = await request(app)
        .post('/data-filters')
        .send({
          geometries: [filterPolygon],
          parameters: {},
        });

      expect(filterResponse.statusCode).toBe(201);
      const filterId = filterResponse.body.id;
      expect(filterId).toBeDefined();

      // 3. Queue an export job via API
      const exportJobResponse = await request(app)
        .post('/jobs')
        .send({
          type: 'export',
          filter_id: filterId,
          dataset_ids: [dataset?.slug, raster_layer?.dataset.slug],
          formats: [VectorFileFormat.GPKG],
        });
      expect(exportJobResponse.statusCode).toBe(201);
      const jobId = exportJobResponse.body.id;
      expect(jobId).toBeDefined();

      // 4. Poll for job completion
      let jobStatus = 'created';
      let attempts = 0;
      const maxAttempts = 60; // Wait up to 60 seconds
      let completedJob: any;

      while (jobStatus !== 'completed' && attempts < maxAttempts) {
        await sleep(1000); // Wait 1 second between polls
        attempts++;

        const statusResponse = await request(app).get(`/jobs/${jobId}`);
        expect(statusResponse.statusCode).toBe(200);

        completedJob = statusResponse.body;
        jobStatus = completedJob.status;

        // If job failed, throw error
        if (jobStatus === 'failed') {
          throw new Error(`Job failed: ${JSON.stringify(completedJob)}`);
        }
      }

      expect(jobStatus).toBe('completed');
      expect(completedJob.data.download_path).toBeDefined();
      expect(completedJob.data.progress_percentage).toBe(100);

      // 5. Download the file
      const downloadPath = completedJob.data.download_path;
      // The API expects path separators to be encoded as %2F
      const escapedDownloadPath = downloadPath.replace(/\//g, '%2F');

      const downloadResponse = await request(app)
        .get(`/downloads/${escapedDownloadPath}`)
        .buffer()
        // Explicitly tell SuperTest NOT to parse this as JSON/Object
        .parse((res, callback) => {
          res.setEncoding('binary');
          let data = '';
          res.on('data', chunk => {
            data += chunk;
          });
          res.on('end', () => {
            callback(null, Buffer.from(data, 'binary'));
          });
        });

      expect(downloadResponse.statusCode).toBe(StatusCodes.OK);

      // 6. Save and verify the zip file
      const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'export-test-'));
      const zipPath = path.join(tempDir, 'export.zip');

      fs.writeFileSync(zipPath, downloadResponse.body);

      // Verify zip file exists and is not empty
      expect(fs.existsSync(zipPath)).toBe(true);
      const stats = fs.statSync(zipPath);
      expect(stats.size).toBeGreaterThan(0);

      // Extract and verify contents
      const extractDir = path.join(tempDir, 'extracted');
      fs.mkdirSync(extractDir, { recursive: true });
      await extractZip(zipPath, { dir: extractDir });

      // List extracted files (zip should contain files at root level)
      const extractedFiles = fs.readdirSync(extractDir);
      expect(extractedFiles.length).toBeGreaterThan(0);

      // Should contain at least a README file
      const readmeFile = extractedFiles.find((file: string) => file.toLowerCase().includes('readme'));
      expect(readmeFile).toBeDefined();

      // Find GPKG file
      const gpkgFiles = extractedFiles.filter((file: string) => file.toLowerCase().endsWith('.gpkg'));
      expect(gpkgFiles.length).toBe(1);

      // Verify GPKG content contains expected data
      const rasterInfo = await GdalCLI.gdalinfo(path.join(extractDir, gpkgFiles[0]));
      expect(rasterInfo.bands?.length).toBeGreaterThan(0);
      expect(rasterInfo.metadata!['']!.IDENTIFIER).toContain(sanitizeField(raster_layer!.dataset.name));
      expect(rasterInfo.metadata!['']!.IDENTIFIER).toContain(sanitizeField(raster_layer!.soil_property.property_name));
      expect(rasterInfo.metadata!['']!.IDENTIFIER).toContain(sanitizeField(raster_layer!.soil_property.standard_unit!));
      expect(rasterInfo.metadata!['']!.IDENTIFIER).toContain(sanitizeField(laboratoryMethod ?? ''));

      const vectorInfo = await GdalCLI.ogrinfo(path.join(extractDir, gpkgFiles[0]));
      expect(vectorInfo.layers.length).toBeGreaterThan(0);

      // Cleanup
      fs.rmSync(tempDir, { recursive: true, force: true });
    });

    it('should create several output files with the corresponding formats when several are requested', async () => {
      const filterResponse = await request(app)
        .post('/data-filters')
        .send({
          geometries: [filterPolygon],
          parameters: {},
        });

      expect(filterResponse.statusCode).toBe(201);
      const filterId = filterResponse.body.id;
      expect(filterId).toBeDefined();

      // 3. Queue an export job via API
      const exportJobResponse = await request(app)
        .post('/jobs')
        .send({
          type: 'export',
          filter_id: filterId,
          dataset_ids: [dataset?.slug, raster_layer?.dataset.slug],
          formats: [VectorFileFormat.CSV, RasterFileFormat.TIFF],
        });

      expect(exportJobResponse.statusCode).toBe(201);
      const jobId = exportJobResponse.body.id;
      expect(jobId).toBeDefined();

      // 4. Poll for job completion
      let jobStatus = 'created';
      let attempts = 0;
      const maxAttempts = 60; // Wait up to 60 seconds
      let completedJob: any;

      while (jobStatus !== 'completed' && attempts < maxAttempts) {
        await sleep(1000); // Wait 1 second between polls
        attempts++;

        const statusResponse = await request(app).get(`/jobs/${jobId}`);
        expect(statusResponse.statusCode).toBe(200);

        completedJob = statusResponse.body;
        jobStatus = completedJob.status;

        // If job failed, throw error
        if (jobStatus === 'failed') {
          throw new Error(`Job failed: ${JSON.stringify(completedJob)}`);
        }
      }

      expect(jobStatus).toBe('completed');
      expect(completedJob.data.download_path).toBeDefined();
      expect(completedJob.data.progress_percentage).toBe(100);

      // 5. Download the file
      const downloadPath = completedJob.data.download_path;
      // The API expects path separators to be encoded as %2F
      const escapedDownloadPath = downloadPath.replace(/\//g, '%2F');

      const downloadResponse = await request(app)
        .get(`/downloads/${escapedDownloadPath}`)
        .buffer()
        // Explicitly tell SuperTest NOT to parse this as JSON/Object
        .parse((res, callback) => {
          res.setEncoding('binary');
          let data = '';
          res.on('data', chunk => {
            data += chunk;
          });
          res.on('end', () => {
            callback(null, Buffer.from(data, 'binary'));
          });
        });

      expect(downloadResponse.statusCode).toBe(StatusCodes.OK);

      // 6. Save and verify the zip file
      const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'export-test-'));
      const zipPath = path.join(tempDir, 'export.zip');

      fs.writeFileSync(zipPath, downloadResponse.body);

      // Verify zip file exists and is not empty
      expect(fs.existsSync(zipPath)).toBe(true);
      const stats = fs.statSync(zipPath);
      expect(stats.size).toBeGreaterThan(0);

      // Extract and verify contents
      const extractDir = path.join(tempDir, 'extracted');
      fs.mkdirSync(extractDir, { recursive: true });
      await extractZip(zipPath, { dir: extractDir });

      // List extracted files (zip should contain files at root level)
      const extractedFiles = fs.readdirSync(extractDir);
      expect(extractedFiles.length).toBeGreaterThan(0);

      // Should contain at least a README file
      const readmeFile = extractedFiles.find((file: string) => file.toLowerCase().includes('readme'));
      expect(readmeFile).toBeDefined();

      // Find CSV files (should have files for each property)
      const csvFiles = extractedFiles.filter((file: string) => file.toLowerCase().endsWith('.csv'));
      expect(csvFiles.length).toBeGreaterThan(0);

      // Find TIFF files
      const tiffFiles = extractedFiles.filter((file: string) => file.toLowerCase().endsWith('.tif'));
      expect(tiffFiles.length).toBeGreaterThan(0);

      // Verify TIFF file name
      expect(tiffFiles[0]).toContain(sanitizeField(raster_layer!.dataset.name));
      expect(tiffFiles[0]).toContain(sanitizeField(raster_layer!.soil_property.property_name));
      expect(tiffFiles[0]).toContain(sanitizeField(raster_layer!.soil_property.standard_unit!));
      expect(tiffFiles[0]).toContain(sanitizeField(laboratoryMethod ?? ''));

      // Verify output content contains expected data
      const rasterInfo = await GdalCLI.gdalinfo(path.join(extractDir, tiffFiles[0]));
      expect(rasterInfo.bands?.length).toBeGreaterThan(0);

      const csvPath = path.join(extractDir, csvFiles[0]);
      const csvContent = fs.readFileSync(csvPath, 'utf-8');
      expect(csvContent).toBeTruthy();
      expect(csvContent.length).toBeGreaterThan(0);

      // Check for expected headers/columns
      const lines = csvContent.split('\n').filter(line => line.trim().length > 0);
      expect(lines.length).toBeGreaterThan(1); // Header + at least one data row

      // Verify it contains dataset name
      expect(csvContent.toLowerCase()).toContain(dataset!.slug.toLowerCase());

      // Cleanup
      fs.rmSync(tempDir, { recursive: true, force: true });
    });

    it('keeps every requested dataset in the job data while a raster and vector export runs', async () => {
      // The Downloads panel counts job.data.dataset_ids, so every progress write must leave the whole list in place
      const datasetIds = [dataset!.slug, raster_layer!.dataset.slug].sort();
      const storedDatasetIds: string[][] = [];
      const realUpdateJobState = PgBossModule.updateJobState;
      jest.spyOn(PgBossModule, 'updateJobState').mockImplementation(async (jobId, update) => {
        await realUpdateJobState(jobId, update);
        const { rows } = await getPgBoss()
          .getDb()
          .executeSql(`SELECT data->'dataset_ids' AS dataset_ids FROM ${PG_BOSS_SCHEMA}.job WHERE id = $1`, [jobId]);
        storedDatasetIds.push(rows[0].dataset_ids);
      });

      try {
        const job = await runExport(datasetIds, [VectorFileFormat.CSV, RasterFileFormat.TIFF], undefined, filterPolygon);
        expect(job.status).toBe('completed');
      } finally {
        jest.restoreAllMocks();
      }

      // The first write, one per vector batch, one per raster layer and the last write
      expect(storedDatasetIds.length).toBeGreaterThanOrEqual(4);
      for (const ids of storedDatasetIds) {
        expect([...ids].sort()).toEqual(datasetIds);
      }
    });

    it('stops without an error when cancelled while a raster layer is written', async () => {
      const secondLayer = await addRasterData(writableAsset('raster/bdod_5-15cm_mean.tif'), {
        dataset: 'cancelled-second-ds',
        soilProperty: 'Second Property',
        dataset_status: IngestionStatus.PUBLISHED,
        visibility: 'public',
      });
      const realWriteLayer = RasterFileWriter.prototype.writeLayer;
      const writeLayerSpy = jest.spyOn(RasterFileWriter.prototype, 'writeLayer');

      try {
        const { job, warnings, errors } = await runCancelledExport(
          cancel =>
            writeLayerSpy.mockImplementation(async function (this: RasterFileWriter, ...args) {
              const wrote = await realWriteLayer.apply(this, args);
              await cancel();
              return wrote;
            }),
          [raster_layer!.dataset.slug, secondLayer.dataset.slug],
          [RasterFileFormat.TIFF],
          filterPolygon,
        );

        expect(errors).toEqual([]);
        expect(warnings).toEqual([]);
        expect(job.status).toBe('cancelled');
        expect(job.data.download_path).toBeUndefined();
        // The second layer is never started
        expect(writeLayerSpy).toHaveBeenCalledTimes(1);
      } finally {
        jest.restoreAllMocks();
      }
    });

    it('stops without an error when cancelled while a vector batch is written', async () => {
      const realFetchBatch = exportHelpers.fetchBatch;
      const fetchBatchSpy = jest.spyOn(exportHelpers, 'fetchBatch');

      try {
        const { job, warnings, errors } = await runCancelledExport(
          cancel =>
            fetchBatchSpy.mockImplementation(async (...args) => {
              const batch = await realFetchBatch(...args);
              await cancel();
              return batch;
            }),
          [dataset!.slug],
          [VectorFileFormat.CSV],
          filterPolygon,
        );

        expect(fetchBatchSpy).toHaveBeenCalledTimes(1);
        expect(errors).toEqual([]);
        expect(warnings).toEqual([]);
        expect(job.status).toBe('cancelled');
        expect(job.data.download_path).toBeUndefined();
      } finally {
        jest.restoreAllMocks();
      }
    });

    it('deletes the Bundle when cancelled while it is uploaded', async () => {
      const realMove = storageHelpers.moveToDownloadFolder;
      const moveSpy = jest.spyOn(storageHelpers, 'moveToDownloadFolder');

      try {
        const { job, errors } = await runCancelledExport(
          cancel =>
            moveSpy.mockImplementation(async (...args) => {
              const storedAt = await realMove(...args);
              await cancel();
              return storedAt;
            }),
          [dataset!.slug],
          [VectorFileFormat.CSV],
          filterPolygon,
        );

        expect(errors).toEqual([]);
        expect(job.status).toBe('cancelled');
        expect(job.data.download_path).toBeUndefined();
        const [, bundle] = moveSpy.mock.calls[0]!;
        expect(fs.existsSync(path.join(process.env.LOCAL_STORAGE_ROOT_FOLDER!, bundle))).toBe(false);
      } finally {
        jest.restoreAllMocks();
      }
    });

    it('should create one output file with several bands when several raster datasets requested with format GPKG', async () => {
      const extra_raster_layer = await addRasterData(writableAsset('raster/bdod_5-15cm_mean.tif'), {
        dataset: 'test-raster-ds-2',
        visibility: 'public',
        dataset_status: IngestionStatus.PUBLISHED,
      });
      const filterResponse = await request(app)
        .post('/data-filters')
        .send({
          geometries: [filterPolygon],
          parameters: {},
        });

      expect(filterResponse.statusCode).toBe(201);
      const filterId = filterResponse.body.id;
      expect(filterId).toBeDefined();

      // 3. Queue an export job via API
      const exportJobResponse = await request(app)
        .post('/jobs')
        .send({
          type: 'export',
          filter_id: filterId,
          dataset_ids: [raster_layer?.dataset.slug, extra_raster_layer.dataset.slug],
          formats: [RasterFileFormat.GPKG],
        });

      expect(exportJobResponse.statusCode).toBe(201);
      const jobId = exportJobResponse.body.id;
      expect(jobId).toBeDefined();

      // 4. Poll for job completion
      let jobStatus = 'created';
      let attempts = 0;
      const maxAttempts = 60; // Wait up to 60 seconds
      let completedJob: any;

      while (jobStatus !== 'completed' && attempts < maxAttempts) {
        await sleep(1000); // Wait 1 second between polls
        attempts++;

        const statusResponse = await request(app).get(`/jobs/${jobId}`);
        expect(statusResponse.statusCode).toBe(200);

        completedJob = statusResponse.body;
        jobStatus = completedJob.status;

        // If job failed, throw error
        if (jobStatus === 'failed') {
          throw new Error(`Job failed: ${JSON.stringify(completedJob)}`);
        }
      }

      expect(jobStatus).toBe('completed');
      expect(completedJob.data.download_path).toBeDefined();
      expect(completedJob.data.progress_percentage).toBe(100);

      // 5. Download the file
      const downloadPath = completedJob.data.download_path;
      // The API expects path separators to be encoded as %2F
      const escapedDownloadPath = downloadPath.replace(/\//g, '%2F');

      const downloadResponse = await request(app)
        .get(`/downloads/${escapedDownloadPath}`)
        .buffer()
        // Explicitly tell SuperTest NOT to parse this as JSON/Object
        .parse((res, callback) => {
          res.setEncoding('binary');
          let data = '';
          res.on('data', chunk => {
            data += chunk;
          });
          res.on('end', () => {
            callback(null, Buffer.from(data, 'binary'));
          });
        });

      expect(downloadResponse.statusCode).toBe(StatusCodes.OK);

      // 6. Save and verify the zip file
      const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'export-test-'));
      const zipPath = path.join(tempDir, 'export.zip');

      fs.writeFileSync(zipPath, downloadResponse.body);

      // Verify zip file exists and is not empty
      expect(fs.existsSync(zipPath)).toBe(true);
      const stats = fs.statSync(zipPath);
      expect(stats.size).toBeGreaterThan(0);

      // Extract and verify contents
      const extractDir = path.join(tempDir, 'extracted');
      fs.mkdirSync(extractDir, { recursive: true });
      await extractZip(zipPath, { dir: extractDir });

      // List extracted files (zip should contain files at root level)
      const extractedFiles = fs.readdirSync(extractDir);
      expect(extractedFiles.length).toBeGreaterThan(0);

      // Should contain at least a README file
      const readmeFile = extractedFiles.find((file: string) => file.toLowerCase().includes('readme'));
      expect(readmeFile).toBeDefined();

      // Find GPKG files
      const gpkgFiles = extractedFiles.filter((file: string) => file.toLowerCase().endsWith('.gpkg'));
      expect(gpkgFiles.length).toBe(1);

      // Verify GPKG content contains expected data
      const rasterInfo = await GdalCLI.gdalinfo(path.join(extractDir, gpkgFiles[0]));
      expect(rasterInfo.metadata?.SUBDATASETS).toHaveProperty('SUBDATASET_1_NAME');
      expect(rasterInfo.metadata?.SUBDATASETS).toHaveProperty('SUBDATASET_2_NAME');
      expect(Object.values(rasterInfo.metadata?.SUBDATASETS ?? {})).toEqual(
        expect.arrayContaining([
          expect.stringContaining(sanitizeField(raster_layer!.dataset.name)),
          expect.stringContaining(sanitizeField(extra_raster_layer.dataset.name)),
          expect.stringContaining(sanitizeField(raster_layer!.soil_property.standard_unit!)),
          expect.stringContaining(sanitizeField(laboratoryMethod ?? '')),
        ]),
      );

      // Cleanup
      fs.rmSync(tempDir, { recursive: true, force: true });
    });

    it('should create properly filtered raster output when raster filters are applied', async () => {
      await addRasterFilterData();
      await addRasterFilterMappings();
      // Do not reference any overview (they don't exist in test dump)
      const mockSelectOverview = jest.spyOn(RasterUtilsModule, 'selectOverviewTable').mockImplementation((table: string) => {
        return table;
      });
      const spy = jest.spyOn(GdalCLI, 'translate');
      const filterResponse = await request(app)
        .post('/data-filters')
        .send({
          geometries: [filterPolygon],
          parameters: {
            raster_filters: {
              land_cover: [30, 60],
            },
          },
        });

      expect(filterResponse.statusCode).toBe(201);
      const filterId = filterResponse.body.id;
      expect(filterId).toBeDefined();

      // 3. Queue an export job via API
      const exportJobResponse = await request(app)
        .post('/jobs')
        .send({
          type: 'export',
          filter_id: filterId,
          dataset_ids: [raster_layer?.dataset.slug],
          formats: [RasterFileFormat.TIFF],
        });

      expect(exportJobResponse.statusCode).toBe(201);
      const jobId = exportJobResponse.body.id;
      expect(jobId).toBeDefined();

      // 4. Poll for job completion
      let jobStatus = 'created';
      let attempts = 0;
      const maxAttempts = 60; // Wait up to 60 seconds
      let completedJob: any;

      while (jobStatus !== 'completed' && attempts < maxAttempts) {
        await sleep(1000); // Wait 1 second between polls
        attempts++;

        const statusResponse = await request(app).get(`/jobs/${jobId}`);
        expect(statusResponse.statusCode).toBe(200);

        completedJob = statusResponse.body;
        jobStatus = completedJob.status;

        // If job failed, throw error
        if (jobStatus === 'failed') {
          throw new Error(`Job failed: ${JSON.stringify(completedJob)}`);
        }
      }

      expect(jobStatus).toBe('completed');
      expect(completedJob.data.download_path).toBeDefined();
      expect(completedJob.data.progress_percentage).toBe(100);

      // 5. Download the file
      const downloadPath = completedJob.data.download_path;
      // The API expects path separators to be encoded as %2F
      const escapedDownloadPath = downloadPath.replace(/\//g, '%2F');

      const downloadResponse = await request(app)
        .get(`/downloads/${escapedDownloadPath}`)
        .buffer()
        // Explicitly tell SuperTest NOT to parse this as JSON/Object
        .parse((res, callback) => {
          res.setEncoding('binary');
          let data = '';
          res.on('data', chunk => {
            data += chunk;
          });
          res.on('end', () => {
            callback(null, Buffer.from(data, 'binary'));
          });
        });

      expect(downloadResponse.statusCode).toBe(StatusCodes.OK);

      // 6. Save and verify the zip file
      const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'export-test-'));
      const zipPath = path.join(tempDir, 'export.zip');

      fs.writeFileSync(zipPath, downloadResponse.body);

      // Verify zip file exists and is not empty
      expect(fs.existsSync(zipPath)).toBe(true);
      const stats = fs.statSync(zipPath);
      expect(stats.size).toBeGreaterThan(0);

      // Extract and verify contents
      const extractDir = path.join(tempDir, 'extracted');
      fs.mkdirSync(extractDir, { recursive: true });
      await extractZip(zipPath, { dir: extractDir });

      // List extracted files (zip should contain files at root level)
      const extractedFiles = fs.readdirSync(extractDir);
      expect(extractedFiles.length).toBeGreaterThan(0);

      // Should contain at least a README file
      const readmeFile = extractedFiles.find((file: string) => file.toLowerCase().includes('readme'));
      expect(readmeFile).toBeDefined();

      // Find TIFF files
      const tiffFiles = extractedFiles.filter((file: string) => file.toLowerCase().endsWith('.tif'));
      expect(tiffFiles.length).toBe(1);
      expect(tiffFiles[0]).toContain(sanitizeField(raster_layer!.dataset.name));
      expect(tiffFiles[0]).toContain(sanitizeField(raster_layer!.soil_property.property_name));

      // The raster filter classes make the AOI a non-rectangle: written tile by tile, through a VRT
      expect(spy.mock.calls.some(([src]) => src.endsWith('.vrt'))).toBe(true);
      spy.mockRestore();
      // Cleanup
      fs.rmSync(tempDir, { recursive: true, force: true });

      mockSelectOverview.mockRestore();
    });

    it('should crop natively via srcwin for an axis-aligned bbox AOI over an EPSG:4326 layer', async () => {
      const spy = jest.spyOn(GdalCLI, 'translate');
      const filterResponse = await request(app)
        .post('/data-filters')
        .send({
          geometries: [filterPolygon],
          parameters: {},
        });

      expect(filterResponse.statusCode).toBe(201);
      const filterId = filterResponse.body.id;
      expect(filterId).toBeDefined();

      const exportJobResponse = await request(app)
        .post('/jobs')
        .send({
          type: 'export',
          filter_id: filterId,
          dataset_ids: [raster_layer?.dataset.slug],
          formats: [RasterFileFormat.TIFF],
        });

      expect(exportJobResponse.statusCode).toBe(201);
      const jobId = exportJobResponse.body.id;
      expect(jobId).toBeDefined();

      let jobStatus = 'created';
      let attempts = 0;
      const maxAttempts = 60;
      let completedJob: any;

      while (jobStatus !== 'completed' && attempts < maxAttempts) {
        await sleep(1000);
        attempts++;

        const statusResponse = await request(app).get(`/jobs/${jobId}`);
        expect(statusResponse.statusCode).toBe(200);

        completedJob = statusResponse.body;
        jobStatus = completedJob.status;

        if (jobStatus === 'failed') {
          throw new Error(`Job failed: ${JSON.stringify(completedJob)}`);
        }
      }

      expect(jobStatus).toBe('completed');
      expect(completedJob.data.download_path).toBeDefined();

      const downloadPath = completedJob.data.download_path;
      const escapedDownloadPath = downloadPath.replace(/\//g, '%2F');

      const downloadResponse = await request(app)
        .get(`/downloads/${escapedDownloadPath}`)
        .buffer()
        .parse((res, callback) => {
          res.setEncoding('binary');
          let data = '';
          res.on('data', chunk => {
            data += chunk;
          });
          res.on('end', () => {
            callback(null, Buffer.from(data, 'binary'));
          });
        });

      expect(downloadResponse.statusCode).toBe(StatusCodes.OK);

      const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'export-test-'));
      const zipPath = path.join(tempDir, 'export.zip');
      fs.writeFileSync(zipPath, downloadResponse.body);

      const extractDir = path.join(tempDir, 'extracted');
      fs.mkdirSync(extractDir, { recursive: true });
      await extractZip(zipPath, { dir: extractDir });

      const extractedFiles = fs.readdirSync(extractDir);
      const tiffFiles = extractedFiles.filter((file: string) => file.toLowerCase().endsWith('.tif'));
      expect(tiffFiles.length).toBe(1);

      const outputTif = path.join(extractDir, tiffFiles[0]!);
      const rasterInfo = await GdalCLI.gdalinfo(outputTif);
      const gt = rasterInfo.geoTransform!;
      const rasterSizeX = rasterInfo.size![0];
      const rasterSizeY = rasterInfo.size![1];
      const minX = gt[0]!;
      const maxY = gt[3]!;
      const maxX = minX + gt[1]! * rasterSizeX!;
      const minY = maxY + gt[5]! * rasterSizeY!;

      const tolerance = 0.01;
      const [bboxMinX, bboxMinY, bboxMaxX, bboxMaxY] = [
        filterPolygon.coordinates[0]![0]![0]!,
        filterPolygon.coordinates[0]![0]![1]!,
        filterPolygon.coordinates[0]![1]![0]!,
        filterPolygon.coordinates[0]![2]![1]!,
      ];
      expect(minX).toBeGreaterThanOrEqual(bboxMinX - tolerance);
      expect(minX).toBeLessThanOrEqual(bboxMinX + tolerance);
      expect(maxX).toBeGreaterThanOrEqual(bboxMaxX - tolerance);
      expect(maxX).toBeLessThanOrEqual(bboxMaxX + tolerance);
      expect(minY).toBeGreaterThanOrEqual(bboxMinY - tolerance);
      expect(minY).toBeLessThanOrEqual(bboxMinY + tolerance);
      expect(maxY).toBeGreaterThanOrEqual(bboxMaxY - tolerance);
      expect(maxY).toBeLessThanOrEqual(bboxMaxY + tolerance);

      // Every pixel of a rectangle's window touches it: cropped by GDAL, no tiles, no VRT
      expect(spy.mock.calls.some(([, , args]) => args.includes('-srcwin'))).toBe(true);
      expect(spy.mock.calls.some(([src]) => src.endsWith('.vrt'))).toBe(false);
      spy.mockRestore();
      fs.rmSync(tempDir, { recursive: true, force: true });
    });

    it('should build a raster mask for an irregular (non-rectangular) polygon AOI and clip to its shape', async () => {
      const trianglePolygon = {
        type: 'Polygon' as const,
        coordinates: [
          [
            [-80.817984705196, -33.783002865481436], // bottom-left
            [-80.76723043805315, -33.783002865481436], // bottom-right
            [-80.817984705196, -33.74798702332339], // top-left
            [-80.817984705196, -33.783002865481436], // close
          ],
        ],
      };
      const spy = jest.spyOn(GdalCLI, 'translate');
      const filterResponse = await request(app)
        .post('/data-filters')
        .send({
          geometries: [trianglePolygon],
          parameters: {},
        });

      expect(filterResponse.statusCode).toBe(201);
      const filterId = filterResponse.body.id;
      expect(filterId).toBeDefined();

      const exportJobResponse = await request(app)
        .post('/jobs')
        .send({
          type: 'export',
          filter_id: filterId,
          dataset_ids: [raster_layer?.dataset.slug],
          formats: [RasterFileFormat.TIFF],
        });

      expect(exportJobResponse.statusCode).toBe(201);
      const jobId = exportJobResponse.body.id;
      expect(jobId).toBeDefined();

      let jobStatus = 'created';
      let attempts = 0;
      const maxAttempts = 60;
      let completedJob: any;

      while (jobStatus !== 'completed' && attempts < maxAttempts) {
        await sleep(1000);
        attempts++;

        const statusResponse = await request(app).get(`/jobs/${jobId}`);
        expect(statusResponse.statusCode).toBe(200);

        completedJob = statusResponse.body;
        jobStatus = completedJob.status;

        if (jobStatus === 'failed') {
          throw new Error(`Job failed: ${JSON.stringify(completedJob)}`);
        }
      }

      expect(jobStatus).toBe('completed');
      expect(completedJob.data.download_path).toBeDefined();

      const downloadPath = completedJob.data.download_path;
      const escapedDownloadPath = downloadPath.replace(/\//g, '%2F');

      const downloadResponse = await request(app)
        .get(`/downloads/${escapedDownloadPath}`)
        .buffer()
        .parse((res, callback) => {
          res.setEncoding('binary');
          let data = '';
          res.on('data', chunk => {
            data += chunk;
          });
          res.on('end', () => {
            callback(null, Buffer.from(data, 'binary'));
          });
        });

      expect(downloadResponse.statusCode).toBe(StatusCodes.OK);

      const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'export-test-'));
      const zipPath = path.join(tempDir, 'export.zip');
      fs.writeFileSync(zipPath, downloadResponse.body);

      const extractDir = path.join(tempDir, 'extracted');
      fs.mkdirSync(extractDir, { recursive: true });
      await extractZip(zipPath, { dir: extractDir });

      const extractedFiles = fs.readdirSync(extractDir);
      const tiffFiles = extractedFiles.filter((file: string) => file.toLowerCase().endsWith('.tif'));
      expect(tiffFiles.length).toBe(1);

      const outputTif = path.join(extractDir, tiffFiles[0]!);
      // Inside the triangle (near the right-angle corner) — must retain source data.
      const insideValue = await readPixelValue(outputTif, -80.81, -33.78);
      // Within the AOI's bbox but outside the triangle (the excluded corner) — must be clipped to nodata.
      const outsideValue = await readPixelValue(outputTif, -80.775, -33.752);

      expect(insideValue).not.toBe(255);
      expect(outsideValue).toBe(255);

      expect(spy.mock.calls.some(([src]) => src.endsWith('.vrt'))).toBe(true);
      spy.mockRestore();
      fs.rmSync(tempDir, { recursive: true, force: true });
    });

    it('should export a raster with a custom, unregistered CRS via the mask path, with no target_crs', async () => {
      // epsg8807_1b_250m.tif's CRS is a Lambert Azimuthal Equal Area with no EPSG code
      const customCrsPath = writableAsset('raster/epsg8807_1b_250m.tif');
      await ensureFileWithRealCrsMetadata(customCrsPath);
      const customCrsLayer = await addRasterData(customCrsPath, {
        dataset: 'custom-crs-lambert-azimuthal',
        visibility: 'public',
        dataset_status: IngestionStatus.PUBLISHED,
      });

      const irregularPolygon = {
        type: 'Polygon' as const,
        coordinates: [
          [
            [-16.465478, 16.139242],
            [-16.523365, 16.088731],
            [-16.524428, 15.994562],
            [-16.420336, 15.992265],
            [-16.407856, 16.065001],
            [-16.461495, 16.081332],
            [-16.465478, 16.139242],
          ],
        ],
      };

      const filterResponse = await request(app)
        .post('/data-filters')
        .send({ geometries: [irregularPolygon], parameters: {} });
      expect(filterResponse.statusCode).toBe(201);
      const filterId = filterResponse.body.id;
      expect(filterId).toBeDefined();

      const exportJobResponse = await request(app)
        .post('/jobs')
        .send({
          type: 'export',
          filter_id: filterId,
          dataset_ids: [customCrsLayer.dataset.slug],
          formats: [RasterFileFormat.TIFF],
        });
      expect(exportJobResponse.statusCode).toBe(201);
      const jobId = exportJobResponse.body.id;
      expect(jobId).toBeDefined();

      let jobStatus = 'created';
      let attempts = 0;
      const maxAttempts = 60;
      let completedJob: any;

      while (jobStatus !== 'completed' && attempts < maxAttempts) {
        await sleep(1000);
        attempts++;

        const statusResponse = await request(app).get(`/jobs/${jobId}`);
        expect(statusResponse.statusCode).toBe(200);

        completedJob = statusResponse.body;
        jobStatus = completedJob.status;

        if (jobStatus === 'failed') {
          throw new Error(`Job failed: ${JSON.stringify(completedJob)}`);
        }
      }

      expect(jobStatus).toBe('completed');
      expect(completedJob.data.download_path).toBeDefined();

      const downloadPath = completedJob.data.download_path;
      const escapedDownloadPath = downloadPath.replace(/\//g, '%2F');

      const downloadResponse = await request(app)
        .get(`/downloads/${escapedDownloadPath}`)
        .buffer()
        .parse((res, callback) => {
          res.setEncoding('binary');
          let data = '';
          res.on('data', chunk => {
            data += chunk;
          });
          res.on('end', () => {
            callback(null, Buffer.from(data, 'binary'));
          });
        });

      expect(downloadResponse.statusCode).toBe(StatusCodes.OK);

      const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'export-test-'));
      const zipPath = path.join(tempDir, 'export.zip');
      fs.writeFileSync(zipPath, downloadResponse.body);

      const extractDir = path.join(tempDir, 'extracted');
      fs.mkdirSync(extractDir, { recursive: true });
      await extractZip(zipPath, { dir: extractDir });

      const extractedFiles = fs.readdirSync(extractDir);
      const tiffFiles = extractedFiles.filter((file: string) => file.toLowerCase().endsWith('.tif'));
      expect(tiffFiles.length).toBe(1);
      const outputTif = path.join(extractDir, tiffFiles[0]!);

      expect(tiffFiles[0]).toContain('_custom.tif');

      // Must retain real data somewhere inside the AOI
      expect(await hasNonNodataPixel(outputTif, 255)).toBe(true);

      // The output must still be tagged with the raster's own custom projection
      const outputInfo = await GdalCLI.gdalinfo(outputTif);
      expect(outputInfo.coordinateSystem?.wkt).toContain('Lambert_Azimuthal_Equal_Area');
      const gt = outputInfo.geoTransform!;
      expect(Math.abs(gt[0]!)).toBeGreaterThan(100_000);

      fs.rmSync(tempDir, { recursive: true, force: true });
    });

    describe('raster layer assets', () => {
      async function runRasterExportJob(datasetSlugs: string | string[]): Promise<any> {
        const filterResponse = await request(app)
          .post('/data-filters')
          .send({ geometries: [filterPolygon], parameters: {} });
        expect(filterResponse.statusCode).toBe(201);
        const filterId = filterResponse.body.id;

        const exportJobResponse = await request(app)
          .post('/jobs')
          .send({
            type: 'export',
            filter_id: filterId,
            dataset_ids: Array.isArray(datasetSlugs) ? datasetSlugs : [datasetSlugs],
            formats: [RasterFileFormat.TIFF],
          });
        expect(exportJobResponse.statusCode).toBe(201);
        const jobId = exportJobResponse.body.id;

        let jobStatus = 'created';
        let attempts = 0;
        const maxAttempts = 60;
        let completedJob: any;

        while (jobStatus !== 'completed' && attempts < maxAttempts) {
          await sleep(1000);
          attempts++;

          const statusResponse = await request(app).get(`/jobs/${jobId}`);
          expect(statusResponse.statusCode).toBe(200);

          completedJob = statusResponse.body;
          jobStatus = completedJob.status;

          if (jobStatus === 'failed') {
            throw new Error(`Job failed: ${JSON.stringify(completedJob)}`);
          }
        }

        expect(jobStatus).toBe('completed');
        expect(completedJob.data.download_path).toBeDefined();
        return completedJob;
      }

      it('includes a raster layer asset in the zip under assets/{layerName}/, alongside its raster output', async () => {
        const assetFile = await addRasterLayerAsset(raster_layer!.id, 'manual.pdf', 'technical manual content');

        const completedJob = await runRasterExportJob(raster_layer!.dataset.slug);
        const extractDir = await downloadAndExtract(completedJob.data.download_path);

        const extractedFiles = fs.readdirSync(extractDir);
        const tiffFiles = extractedFiles.filter(f => f.toLowerCase().endsWith('.tif'));
        expect(tiffFiles.length).toBe(1);
        const layerName = path.basename(tiffFiles[0]!, '.tif');

        const assetPath = path.join(extractDir, 'assets', layerName, assetFile.name);
        expect(fs.existsSync(assetPath)).toBe(true);
        expect(fs.readFileSync(assetPath, 'utf-8')).toBe('technical manual content');

        fs.rmSync(path.dirname(extractDir), { recursive: true, force: true });
      });

      it('skips an unreadable asset with a warning, and still ships the layer output and completes the job', async () => {
        const warnSpy = jest.spyOn(log, 'warn');
        // addFile only creates the DB row — file_path never gets written to storage, reproducing
        // the missing/unreadable asset case without touching disk.
        const unreadableFile = await addFile('missing-manual.pdf');
        await addAssetToRasterLayer(raster_layer!.id, unreadableFile.id);

        const completedJob = await runRasterExportJob(raster_layer!.dataset.slug);
        const extractDir = await downloadAndExtract(completedJob.data.download_path);

        const extractedFiles = fs.readdirSync(extractDir);
        const tiffFiles = extractedFiles.filter(f => f.toLowerCase().endsWith('.tif'));
        expect(tiffFiles.length).toBe(1);
        const layerName = path.basename(tiffFiles[0]!, '.tif');

        expect(fs.existsSync(path.join(extractDir, 'assets', layerName, unreadableFile.name))).toBe(false);

        expect(warnSpy).toHaveBeenCalledWith(
          expect.any(String),
          expect.objectContaining({ layerId: raster_layer!.id, fileId: unreadableFile.id }),
        );

        warnSpy.mockRestore();
        fs.rmSync(path.dirname(extractDir), { recursive: true, force: true });
      });

      it('reads a Raster Layer Asset from storage only once, even when two exported layers share it', async () => {
        // A distinct source file: raster_layers upserts on (file_id, band), so reusing the
        // default source tif here would update raster_layer's own row instead of creating a
        // second, independent layer.
        const secondLayer = await addRasterData(writableAsset('raster/bdod_5-15cm_mean.tif'), {
          dataset: 'shared-asset-second-ds',
          soilProperty: 'Second Property',
          dataset_status: IngestionStatus.PUBLISHED,
          visibility: 'public',
        });

        const sharedFile = await addRasterLayerAsset(raster_layer!.id, 'shared-manual.pdf', 'shared manual content');
        await addAssetToRasterLayer(secondLayer.id, sharedFile.id);

        const readSpy = jest.spyOn(FileStorage.prototype, 'read');

        const completedJob = await runRasterExportJob([raster_layer!.dataset.slug, secondLayer.dataset.slug]);
        const extractDir = await downloadAndExtract(completedJob.data.download_path);

        const extractedFiles = fs.readdirSync(extractDir);
        const tiffFiles = extractedFiles.filter(f => f.toLowerCase().endsWith('.tif'));
        expect(tiffFiles.length).toBe(2);

        // The dedup trade-off: read once, but written into both layers' own subfolders — the ZIP
        // is not smaller, each layer's folder just stays self-contained.
        for (const tiffFile of tiffFiles) {
          const layerName = path.basename(tiffFile, '.tif');
          const assetPath = path.join(extractDir, 'assets', layerName, sharedFile.name);
          expect(fs.existsSync(assetPath)).toBe(true);
          expect(fs.readFileSync(assetPath, 'utf-8')).toBe('shared manual content');
        }

        const readsOfSharedFile = readSpy.mock.calls.filter(call => call[0] === sharedFile.file_path);
        expect(readsOfSharedFile).toHaveLength(1);

        readSpy.mockRestore();
        fs.rmSync(path.dirname(extractDir), { recursive: true, force: true });
      });
    });
  });

  it('should stop processing and not produce a download_path when job is cancelled mid-run', async () => {
    const fakeRecord: SoilDataSample = {
      id: 'fake-id',
      dataset_id: 'fake-dataset-id',
      dataset_name: 'fake-dataset',
      gis_datatype: GISDataType.POINT,
      soil_property: 'aluminum',
      property_acronym: 'AL',
      property_name: 'aluminum',
      standard_unit: null,
      value: 1.0,
      value_label: null,
      geometry: { type: 'Point', coordinates: [0, 0] },
      license_name: null,
      sampling_date: null,
      min_depth: null,
      max_depth: null,
      resolution_m: null,
      reference_period_start: null,
      reference_period_stop: null,
      sample_pretreatment: null,
      technique: null,
      laboratory_method: null,
      extractant_concentration: null,
      extraction_ratio: null,
      extraction_base: null,
      measurement_procedure: null,
      limit_of_detection: null,
      cursor: 'fake-cursor',
    };

    await addDataset('fake-dataset', [0, 0, 1, 1]);

    const fetchBatchSpy = jest.spyOn(exportHelpers, 'fetchBatch').mockResolvedValue(Array(getExportBatchSize()).fill(fakeRecord));
    const getTotalRecordsCountSpy = jest.spyOn(exportHelpers, 'getTotalRecordsCount').mockResolvedValue(1000);
    const createReadmeFileSpy = jest.spyOn(exportHelpers, 'createReadmeFile').mockResolvedValue(undefined);

    // 2. Queue export job (no real data needed)
    const exportJobResponse = await request(app)
      .post('/jobs')
      .send({
        type: 'export',
        filter_id: '3b0fab67-f73c-4cc7-b97f-2c688212f7b0',
        dataset_ids: ['fake-dataset'],
        formats: [VectorFileFormat.CSV],
      });

    expect(exportJobResponse.statusCode).toBe(StatusCodes.CREATED);
    const jobId = exportJobResponse.body.id;

    // 3. Poll until job has processed at least one batch before cancelling
    let started = false;
    for (let i = 0; i < 30; i++) {
      await sleep(200);
      const s = await request(app).get(`/jobs/${jobId}`);
      if ((s.body.data?.total_records_processed ?? 0) > 0) {
        started = true;
        break;
      }
    }
    expect(started).toBe(true); // job must have processed something before we cancel

    // 4. Cancel the job via API
    const cancelResponse = await request(app).delete(`/jobs/${jobId}`);
    expect(cancelResponse.statusCode).toBe(StatusCodes.NO_CONTENT);

    // 5. Wait briefly for the cancellation to be detected in the next loop iteration
    await sleep(2000);

    // 6. Verify job has no download_path
    const statusResponse = await request(app).get(`/jobs/${jobId}`);
    expect(statusResponse.statusCode).toBe(StatusCodes.OK);
    const recordsProcessedAtCancel = statusResponse.body.data.total_records_processed;
    expect(recordsProcessedAtCancel).toBeGreaterThan(0); // job did some work

    // 7. Wait a bit more and verify total_records_processed has not increased
    await sleep(1000);

    const statusFinal = await request(app).get(`/jobs/${jobId}`);
    expect(statusFinal.statusCode).toBe(StatusCodes.OK);
    expect(statusFinal.body.data.total_records_processed).toBe(recordsProcessedAtCancel);
    expect(statusFinal.body.data.download_path).toBeUndefined();

    fetchBatchSpy.mockRestore();
    getTotalRecordsCountSpy.mockRestore();
    createReadmeFileSpy.mockRestore();
  });

  describe('Export Limits', () => {
    // The job alone judges them, as when submission runs out of time to count (docs/adr/0070)
    beforeEach(() => {
      jest.spyOn(submissionCheck, 'checkExportLimitsAtSubmission').mockResolvedValue();
    });

    afterEach(() => {
      jest.restoreAllMocks();
    });

    it('fails an Export over the area limit before counting its Observations', async () => {
      await addDataset('limits-vector', [0, 0, 1, 1]);
      await setExportLimits({ maxAreaM2: 1_000_000 });
      const getTotalRecordsCountSpy = jest.spyOn(exportHelpers, 'getTotalRecordsCount');

      const job = await runExport(['limits-vector'], [VectorFileFormat.CSV]);

      expect(job.status).toBe('failed');
      expect(job.data.errors[0].code).toBe('EX_AREA_LIMIT_EXCEEDED');
      expect(job.message).toContain('more than the 1 km² allowed per export');
      expect(getTotalRecordsCountSpy).not.toHaveBeenCalled();
    });

    it('fails an Export over the raster layer limit', async () => {
      await addDataset('limits-raster', [0, 0, 1, 1], GISDataType.RASTER);
      await setExportLimits({ maxRasterLayers: 2 });
      jest.spyOn(exportHelpers, 'getTotalLayersCount').mockResolvedValue(3);

      const job = await runExport(['limits-raster'], [RasterFileFormat.TIFF]);

      expect(job.status).toBe('failed');
      expect(job.data.errors[0].code).toBe('EX_RASTER_LAYER_LIMIT_EXCEEDED');
    });

    it('fails an Export over the Observation limit', async () => {
      await addDataset('limits-vector', [0, 0, 1, 1]);
      await setExportLimits({ maxObservations: 500 });
      jest.spyOn(exportHelpers, 'getTotalRecordsCount').mockResolvedValue(1000);

      const job = await runExport(['limits-vector'], [VectorFileFormat.CSV]);

      expect(job.status).toBe('failed');
      expect(job.data.errors[0].code).toBe('EX_OBSERVATION_LIMIT_EXCEEDED');
      expect(job.message).toContain('Your selection contains 1,000 records, more than the 500 allowed per export.');
    });

    it('logs no error when cancelled while counting an Export that is over a limit', async () => {
      await addDataset('limits-vector', [0, 0, 1, 1]);
      await setExportLimits({ maxObservations: 500 });

      const { job, warnings, errors } = await runCancelledExport(
        cancel =>
          jest.spyOn(exportHelpers, 'getTotalRecordsCount').mockImplementation(async () => {
            await cancel();
            return 1000;
          }),
        ['limits-vector'],
        [VectorFileFormat.CSV],
      );

      expect(errors).toEqual([]);
      expect(warnings).toEqual(['Export stopped after it was cancelled']);
      expect(job.status).toBe('cancelled');
      expect(job.data.errors).toBeUndefined();
    });

    it('exempts an administrator when exemptAdmins is set', async () => {
      // Add some data to avoid getting EX_NO_DATA error
      const { dataset } = await addSyntheticData({
        ...syntheticDataOptions,
        id: 200,
        depthLayers: 1,
        featureCount: 2,
        observationsPerLayer: 2,
        soilPropertyNames: ['C/N ratio'],
        spatial_extent: [0.1, 0.1, 0.15, 0.15],
      });
      await setExportLimits({ maxAreaM2: 1, exemptAdmins: true });

      const job = await runExport([dataset.slug], [VectorFileFormat.CSV], await getDataAdminToken());
      expect(job.status).toBe('completed');
    });

    it('records the area of interest of a raster Export within the area limit', async () => {
      await addDataset('limits-raster', [0, 0, 1, 1], GISDataType.RASTER);
      await setExportLimits({ maxAreaM2: 1e9 });

      const job = await runExport(['limits-raster'], [RasterFileFormat.TIFF]);

      const dataSource = await getDataSource();
      const [{ km2 }] = await dataSource.query('SELECT ST_Area(ST_GeomFromGeoJSON($1)::geography) / 1e6 AS km2', [JSON.stringify(aoi)]);
      expect(job.data.aoi_area_km2).toBeCloseTo(km2);
    });
  });

  describe('Export Limits at submission (docs/adr/0070)', () => {
    afterEach(() => {
      jest.restoreAllMocks();
      delete process.env.EXPORT_LIMITS_CHECK_TIMEOUT_MS;
    });

    it('refuses an Export over the area limit without counting or queueing it', async () => {
      await addDataset('limits-vector', [0, 0, 1, 1]);
      await setExportLimits({ maxAreaM2: 1_000_000, maxObservations: 500 });
      const getTotalRecordsCountSpy = jest.spyOn(exportHelpers, 'getTotalRecordsCount');
      const sendSpy = jest.spyOn(getPgBoss(), 'send');

      const response = await submitExport(['limits-vector'], [VectorFileFormat.CSV]);

      expect(response.statusCode).toBe(StatusCodes.BAD_REQUEST);
      expect(response.body.detail).toContain('more than the 1 km² allowed per export. Draw a smaller area of interest.');
      expect(getTotalRecordsCountSpy).not.toHaveBeenCalled();
      expect(sendSpy).not.toHaveBeenCalled();
    });

    it('refuses an Export over the Observation limit with the message its job would fail with', async () => {
      await addDataset('limits-vector', [0, 0, 1, 1]);
      await setExportLimits({ maxObservations: 500 });
      jest.spyOn(exportHelpers, 'getTotalRecordsCount').mockResolvedValue(1000);

      const response = await submitExport(['limits-vector'], [VectorFileFormat.CSV]);

      expect(response.statusCode).toBe(StatusCodes.BAD_REQUEST);
      expect(response.body.detail).toBe(
        'Your selection contains 1,000 records, more than the 500 allowed per export. Narrow the area of interest or the selected datasets.',
      );
    });

    it('refuses an Export over the raster layer limit', async () => {
      await addDataset('limits-raster', [0, 0, 1, 1], GISDataType.RASTER);
      await setExportLimits({ maxRasterLayers: 2 });
      jest.spyOn(exportHelpers, 'getTotalLayersCount').mockResolvedValue(3);

      const response = await submitExport(['limits-raster'], [RasterFileFormat.TIFF]);

      expect(response.statusCode).toBe(StatusCodes.BAD_REQUEST);
      expect(response.body.detail).toContain('Your selection contains 3 raster layers, more than the 2 allowed per export.');
    });

    it('refuses an XLSX Export over the record cap with no Export Limits set', async () => {
      await addDataset('limits-vector', [0, 0, 1, 1]);
      jest.spyOn(exportHelpers, 'getTotalRecordsCount').mockResolvedValue(getExportXlsxMaxRecords() + 1);

      const response = await submitExport(['limits-vector'], [VectorFileFormat.XLSX]);

      expect(response.statusCode).toBe(StatusCodes.BAD_REQUEST);
      expect(response.body.detail).toContain('Excel limit');
    });

    it('queues the Export when the counts run out of time, and leaves it to the job', async () => {
      await addDataset('limits-vector', [0, 0, 1, 1]);
      await setExportLimits({ maxObservations: 500 });
      process.env.EXPORT_LIMITS_CHECK_TIMEOUT_MS = '50';
      jest.spyOn(exportHelpers, 'getTotalRecordsCount').mockImplementation(async () => {
        await sleep(500);
        return 1000;
      });
      const warnSpy = jest.spyOn(log, 'warn');

      const job = await runExport(['limits-vector'], [VectorFileFormat.CSV]);

      expect(warnSpy).toHaveBeenCalledWith('Export Limits not judged at submission in time; the job will judge them', expect.anything());
      expect(job.status).toBe('failed');
      expect(job.data.errors[0].code).toBe('EX_OBSERVATION_LIMIT_EXCEEDED');
    });

    it('counts nothing at submission when no count-based limit applies', async () => {
      await addDataset('limits-vector', [0, 0, 1, 1]);
      await setExportLimits({ maxAreaM2: 1e12 });
      const getTotalRecordsCountSpy = jest.spyOn(exportHelpers, 'getTotalRecordsCount');

      await runExport(['limits-vector'], [VectorFileFormat.CSV]);

      // Once, by the job
      expect(getTotalRecordsCountSpy).toHaveBeenCalledTimes(1);
    });

    it('lets an administrator through when exemptAdmins is set', async () => {
      await addDataset('limits-vector', [0, 0, 1, 1]);
      await setExportLimits({ maxAreaM2: 1, exemptAdmins: true });

      const job = await runExport(['limits-vector'], [VectorFileFormat.CSV], await getDataAdminToken());

      // Not refused for its area: the job ran and found nothing to export
      expect(job.data.errors[0].code).toBe('EX_NO_DATA');
    });
  });

  describe('Empty Export', () => {
    afterEach(() => {
      jest.restoreAllMocks();
    });

    it('fails with EX_NO_DATA before writing the README when both estimates are 0', async () => {
      await addDataset('empty-vector', [0, 0, 1, 1]);
      const createReadmeFileSpy = jest.spyOn(exportHelpers, 'createReadmeFile');

      const job = await runExport(['empty-vector'], [VectorFileFormat.CSV]);

      expect(job.status).toBe('failed');
      expect(job.data.errors[0].code).toBe('EX_NO_DATA');
      expect(job.message).toContain('There is no data to export for your selection.');
      expect(job.data.download_path).toBeUndefined();
      expect(createReadmeFileSpy).not.toHaveBeenCalled();
    });

    it('fails with EX_NO_DATA instead of shipping a README-only ZIP when nothing was written', async () => {
      await addDataset('empty-vector', [0, 0, 1, 1]);
      jest.spyOn(exportHelpers, 'getTotalRecordsCount').mockResolvedValue(5);
      const fetchBatchSpy = jest.spyOn(exportHelpers, 'fetchBatch').mockResolvedValue([]);

      const job = await runExport(['empty-vector'], [VectorFileFormat.CSV]);

      expect(fetchBatchSpy).toHaveBeenCalled();
      expect(job.status).toBe('failed');
      expect(job.data.errors[0].code).toBe('EX_NO_DATA');
      expect(job.data.download_path).toBeUndefined();
    });
  });

  describe('Thin area of interest', () => {
    // A sliver about 10 m wide running diagonally across ph_0-10cm_4326.tif (~230 m pixels). It
    // contains no pixel centre, but touches 12 valid pixels, which GET /soil-data returns (ADR 0045).
    const thinPolygon = {
      type: 'Polygon' as const,
      coordinates: [
        [
          [38.37476, 3.3068652],
          [38.374778, 3.3069536],
          [38.3659168, 3.320767],
          [38.3659117, 3.3207113],
          [38.37476, 3.3068652],
        ],
      ],
    };

    it('exports the pixels a thin AOI touches, though it contains no pixel centre', async () => {
      const layer = await addRasterData(writableAsset('raster/ph_0-10cm_4326.tif'), {
        dataset: 'thin-aoi-ph',
        visibility: 'public',
        dataset_status: IngestionStatus.PUBLISHED,
      });

      const job = await runExport([layer.dataset.slug], [RasterFileFormat.TIFF], undefined, thinPolygon);

      expect(job.status).toBe('completed');
      expect(job.data.total_layers_processed).toBe(1);

      const extractDir = await downloadAndExtract(job.data.download_path);
      const tiffFiles = fs.readdirSync(extractDir).filter(file => file.toLowerCase().endsWith('.tif'));
      expect(tiffFiles).toHaveLength(1);
      expect(await hasNonNodataPixel(path.join(extractDir, tiffFiles[0]!), 255)).toBe(true);
      // Exactly the touched pixels, as `gdal_rasterize -at` burns them on the source grid
      expect(await countNonNodataPixels(path.join(extractDir, tiffFiles[0]!), 255)).toBe(12);
      fs.rmSync(path.dirname(extractDir), { recursive: true, force: true });
    });
  });
});
