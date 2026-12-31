import { describe, it, expect, beforeEach, afterEach, jest } from '@jest/globals';
import { execFileSync } from 'child_process';
import { randomUUID } from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { fromFile } from 'geotiff';
import { Job } from 'pg-boss';
import DatasetEntity from '../../../src/entities/Dataset';
import DatasetFileMappingEntity from '../../../src/entities/DatasetFileMapping';
import FileEntity from '../../../src/entities/File';
import RasterLayerEntity from '../../../src/entities/RasterLayer';
import RasterLayerAssetEntity from '../../../src/entities/RasterLayerAsset';
import { RasterLoadJob } from '../../../src/interfaces/Job';
import { RasterFileMetadata } from '../../../src/interfaces/File';
import { processRasterLoad } from '../../../src/jobs/raster-load/RasterLoader';
import * as PgBossModule from '../../../src/services/PgBoss';
import * as RasterIngestModule from '../../../src/services/RasterIngestService';
import * as LoadLayerAssetsModule from '../../../src/jobs/raster-load/LoadLayerAssets';
import * as UpdateDatasetMetadataModule from '../../../src/jobs/raster-load/UpdateDatasetMetadata';
import * as RasterModule from '../../../src/utils/raster';
import { GISDataType, IngestionStatus, UnitConversionType } from '../../../src/types/data';
import { getDataSource } from '../../../src/utils/data-source';
import { GdalCLI } from '../../../src/utils/GdalCLI';
import { log } from '../../../src/utils/logger';
import {
  addCategory,
  addDataMapping,
  addDataset,
  addFile,
  addRasterData,
  addSoilProperty,
  addUnitConversion,
} from '../../../src/utils/mock';
import { CellDeleteReason } from '../../../src/interfaces/CleaningReport';
import type { CleaningReport } from '../../../src/interfaces/CleaningReport';
import * as computeRasterFootprints from '../../../src/scripts/computeRasterFootprints';
import { writableAssets } from '../../assets';

// ingestRaster runs the real pipeline — at the production MIN_TILES=256 floor that's 60s+ per call even for these tiny fixtures.
(computeRasterFootprints as unknown as { MIN_TILES: number }).MIN_TILES = 1;

const rasterAssetsPath = writableAssets('raster');
// Two bands whose valid data occupies opposite halves of the raster: band 1 the west
// (values 10..77), band 2 the east (172..240). Reading the wrong band is therefore visible
// in where the footprints land, not just in the pixel values.
const MULTIBAND_FILE = 'multiband_2b_250m.tif';
// Striped, no overviews, no COG layout — a raster uploaded without being converted.
const NON_COG_FILE = 'not_a_cog_250m.tif';
// A valid COG that is simply in the wrong CRS, isolating the reprojection path.
const EPSG3857_FILE = 'epsg3857_2b_250m.tif';
// Alaska Albers (EPSG:3338), not a COG: from 157°E across the antimeridian to 117°W.
const ALASKA_FILE = 'alaska_albers_1b.tif';

// Dataset names double as slugs, so keep them unique within the file.
let datasetCounter = 0;
const uniqueName = (suffix: string): string => `test-raster-load-${(datasetCounter += 1)}-${suffix}`;

// A uuid with no job row
const JOB_ID = randomUUID();

const getJob = (dataset_id: string, options?: Pick<RasterLoadJob, 'delete_source_files'>): Job<RasterLoadJob> =>
  ({
    id: JOB_ID,
    name: 'mock-job',
    expireInSeconds: 600,
    signal: AbortSignal.timeout(600000),
    data: {
      type: 'raster-load',
      created_by: 'test-user',
      dataset_id,
      isDataAdmin: true,
      isSuperAdmin: false,
      ...options,
    },
    heartbeatSeconds: 10,
  }) as Job<RasterLoadJob>;

const rasterMetadata = (bandCount: number): RasterFileMetadata => ({
  is_raster: true,
  size: [335, 281],
  band_count: bandCount,
  raster_bands: Array.from({ length: bandCount }, (_, i) => ({
    band_number: i + 1,
    data_type: 'Byte',
    no_data_value: 255,
  })),
});

const bandEntry = (propertySlug: string, minDepth: number, maxDepth: number, conversion_id: string | null = null) => ({
  property_id: propertySlug,
  conversion_id,
  min_depth: minDepth,
  max_depth: maxDepth,
});

/** One unit conversion for setUpRasterLoad to create against its own internal property. */
interface UnitConversionSpec {
  originalUnit: string;
  formula?: string;
  type?: UnitConversionType;
}

/**
 * Builds what a Raster Load consumes: a raster dataset, a pending raster file carrying the band
 * metadata probed at upload, and a band mapping linked to both. `buildMapping` receives the soil
 * property slug the mapping should reference, the slug of the unit conversion created from
 * `options.unitConversion` (undefined unless that option is given), and the slugs of the
 * conversions created from `options.unitConversions` for per-band conversions (undefined unless that
 * option is given) — returning null links the file with no mapping.
 */
const setUpRasterLoad = async (
  name: string,
  buildMapping: (propertySlug: string, conversionSlug?: string, conversionSlugs?: string[]) => Record<string, unknown> | null,
  options?: {
    bandCount?: number;
    fileName?: string;
    unitConversion?: UnitConversionSpec;
    unitConversions?: UnitConversionSpec[];
    status?: IngestionStatus;
  },
) => {
  const dataSource = await getDataSource();
  const dataset = await addDataset(name, [-180, -90, 180, 90], GISDataType.RASTER);
  // addDataset publishes, but a dataset reaching its first load has not been yet.
  dataset.status = options?.status ?? IngestionStatus.PENDING;
  await dataSource.getRepository(DatasetEntity).update({ id: dataset.id }, { status: dataset.status });
  const category = await addCategory(`category-${name}`);
  const property = await addSoilProperty(`property-${name}`, category.id);
  const conversion = options?.unitConversion
    ? await addUnitConversion(property.id, options.unitConversion.originalUnit, options.unitConversion.formula, options.unitConversion.type)
    : null;
  const conversions = options?.unitConversions
    ? await Promise.all(options.unitConversions.map(c => addUnitConversion(property.id, c.originalUnit, c.formula, c.type)))
    : undefined;

  const fileName = options?.fileName ?? MULTIBAND_FILE;
  const fileRepo = dataSource.getRepository(FileEntity);
  await fileRepo.save(
    fileRepo.create({
      name: fileName,
      file_path: fileName,
      created_by: 'tests',
      status: IngestionStatus.PENDING,
      metadata: rasterMetadata(options?.bandCount ?? 2),
    }),
  );
  const file = await fileRepo.findOneByOrFail({ file_path: fileName });

  const mapping = buildMapping(
    property.slug,
    conversion?.slug,
    conversions?.map(c => c.slug),
  );
  const dataMapping = mapping ? await addDataMapping(mapping) : null;

  const mappingRepo = dataSource.getRepository(DatasetFileMappingEntity);
  await mappingRepo.save(
    mappingRepo.create({
      dataset_id: dataset.id,
      file_id: file.id,
      ...(dataMapping ? { data_mapping_id: dataMapping.id } : {}),
    }),
  );

  return { dataset, file, property, conversion, conversions };
};

/** Adds a second pending raster file to a dataset, mapped with `mapping`. */
const addRasterFile = async (datasetId: string, fileName: string, mapping: Record<string, unknown>): Promise<FileEntity> => {
  const dataSource = await getDataSource();
  const fileRepo = dataSource.getRepository(FileEntity);
  const file = await fileRepo.save(
    fileRepo.create({
      name: uniqueName('extra-file'),
      file_path: fileName,
      created_by: 'tests',
      status: IngestionStatus.PENDING,
      metadata: rasterMetadata(2),
    }),
  );
  const dataMapping = await addDataMapping(mapping);
  const mappingRepo = dataSource.getRepository(DatasetFileMappingEntity);
  await mappingRepo.save(mappingRepo.create({ dataset_id: datasetId, file_id: file.id, data_mapping_id: dataMapping.id }));
  return file;
};

const getLayers = async (fileId: string): Promise<RasterLayerEntity[]> => {
  const dataSource = await getDataSource();
  return dataSource.getRepository(RasterLayerEntity).find({ where: { file_id: fileId }, order: { band: 'ASC' } });
};

const footprintCentroidX = async (rasterLayerId: string): Promise<number> => {
  const dataSource = await getDataSource();
  const [row] = await dataSource.query(
    `SELECT ST_X(ST_Centroid(ST_Collect(rf.geom))) AS x
     FROM raster_layer_footprints rlf JOIN raster_footprints rf ON rf.id = rlf.raster_footprint_id
     WHERE rlf.raster_layer_id = $1`,
    [rasterLayerId],
  );
  return Number(row.x);
};

/**
 * Points local storage at a scratch copy of the given fixtures.
 *
 * Normalization writes the converted raster back into storage, so tests that trigger it must not
 * run against tests/assets/raster — the output would land in the repo beside the fixtures.
 */
const tempStorageDirs: string[] = [];
const useScratchStorage = (...fixtures: string[]): string => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'raster-load-storage-'));
  for (const fixture of fixtures) {
    fs.copyFileSync(path.join(rasterAssetsPath, fixture), path.join(dir, fixture));
  }
  process.env.LOCAL_STORAGE_ROOT_FOLDER = dir;
  tempStorageDirs.push(dir);
  return dir;
};

describe('RasterLoader', () => {
  beforeEach(() => {
    process.env.STORAGE_MODE = 'local';
    process.env.LOCAL_STORAGE_ROOT_FOLDER = rasterAssetsPath;
  });

  afterEach(() => {
    while (tempStorageDirs.length > 0) {
      fs.rmSync(tempStorageDirs.pop()!, { recursive: true, force: true });
    }
  });

  it('ingests every mapped band as its own raster layer and rolls the dataset up', async () => {
    const { dataset, file } = await setUpRasterLoad(uniqueName('multiband'), slug => ({
      '1': bandEntry(slug, 0, 5),
      '2': bandEntry(slug, 5, 15),
    }));

    await processRasterLoad(getJob(dataset.slug));

    const layers = await getLayers(file.id);
    expect(layers.map(l => l.band)).toEqual([1, 2]);
    expect(layers.map(l => [l.min_depth, l.max_depth])).toEqual([
      [0, 5],
      [5, 15],
    ]);
    expect(layers.every(l => l.resolution_m > 0)).toBe(true);

    const dataSource = await getDataSource();
    const reloaded = await dataSource.getRepository(DatasetEntity).findOneByOrFail({ id: dataset.id });
    expect(reloaded.status).toBe(IngestionStatus.LOADED);
    expect(reloaded.n_raster_layers).toBe(2);
    expect(reloaded.soil_depth).toEqual({ min: 0, max: 15 });

    const reloadedFile = await dataSource.getRepository(FileEntity).findOneByOrFail({ id: file.id });
    expect(reloadedFile.status).toBe(IngestionStatus.LOADED);
  });

  // The Dataset fallback matches on it (ADR 0058), so a load must not wipe a period no Band Mapping gives
  it('keeps the Dataset reference period when no Band Mapping gives one', async () => {
    const { dataset } = await setUpRasterLoad(uniqueName('kept-period'), slug => ({ '1': bandEntry(slug, 0, 5) }));
    const dataSource = await getDataSource();
    await dataSource
      .getRepository(DatasetEntity)
      .update({ id: dataset.id }, { reference_period_start: '2010', reference_period_stop: '2015' });

    await processRasterLoad(getJob(dataset.slug));

    const reloaded = await dataSource.getRepository(DatasetEntity).findOneByOrFail({ id: dataset.id });
    expect(reloaded.reference_period_start).toBe('2010');
    expect(reloaded.reference_period_stop).toBe('2015');
    expect(reloaded.inferred_properties).not.toContain('reference_period_start');
  });

  it('derives footprints per band rather than reusing band 1 for every layer', async () => {
    const { dataset, file } = await setUpRasterLoad(uniqueName('footprints'), slug => ({
      '1': bandEntry(slug, 0, 5),
      '2': bandEntry(slug, 5, 15),
    }));

    await processRasterLoad(getJob(dataset.slug));

    const [band1, band2] = await getLayers(file.id);
    // Band 1's valid pixels are the western half, band 2's the eastern half. Reading the wrong
    // band would put both sets of footprints in the same place.
    expect(await footprintCentroidX(band1!.id)).toBeLessThan(await footprintCentroidX(band2!.id));
  });

  it('ingests only the bands the mapping names, leaving unmapped bands alone', async () => {
    const { dataset, file } = await setUpRasterLoad(uniqueName('subset'), slug => ({
      '2': bandEntry(slug, 5, 15),
    }));

    await processRasterLoad(getJob(dataset.slug));

    const layers = await getLayers(file.id);
    expect(layers).toHaveLength(1);
    expect(layers[0]!.band).toBe(2);
  });

  it('keeps an unconverted file even with delete_source_files — after a raster load the file is the layer data', async () => {
    const storageDir = useScratchStorage(MULTIBAND_FILE);
    const { dataset } = await setUpRasterLoad(uniqueName('keeps-source'), slug => ({ '1': bandEntry(slug, 0, 5) }));

    await processRasterLoad(getJob(dataset.slug, { delete_source_files: true }));

    expect(fs.existsSync(path.join(storageDir, MULTIBAND_FILE))).toBe(true);
  });

  it('is safe to re-run: a second load updates the same layers instead of duplicating them', async () => {
    const { dataset, file } = await setUpRasterLoad(uniqueName('rerun'), slug => ({
      '1': bandEntry(slug, 0, 5),
      '2': bandEntry(slug, 5, 15),
    }));

    await processRasterLoad(getJob(dataset.slug));
    const firstIds = (await getLayers(file.id)).map(l => l.id);

    // A re-run only picks the file up again if it is pending, as it would be after a failure.
    const dataSource = await getDataSource();
    await dataSource.getRepository(FileEntity).update({ id: file.id }, { status: IngestionStatus.PENDING });
    await processRasterLoad(getJob(dataset.slug));

    expect((await getLayers(file.id)).map(l => l.id)).toEqual(firstIds);
    const reloaded = await dataSource.getRepository(DatasetEntity).findOneByOrFail({ id: dataset.id });
    expect(reloaded.n_raster_layers).toBe(2);
  });

  it('reports progress per band, monotonically, finishing at 100', async () => {
    const reported: [number, string][] = [];
    const spy = jest.spyOn(PgBossModule, 'progressReporter').mockImplementation(() => async (percentage, description) => {
      reported.push([percentage, description]);
    });

    try {
      const { dataset } = await setUpRasterLoad(uniqueName('progress'), slug => ({
        '1': bandEntry(slug, 0, 5),
        '2': bandEntry(slug, 5, 15),
      }));

      await processRasterLoad(getJob(dataset.slug));

      expect(reported[0]![0]).toBe(0);
      expect(reported[reported.length - 1]).toEqual([100, 'Raster load complete']);
      expect(reported.some(([, description]) => description.includes('Ingesting band 1'))).toBe(true);
      expect(reported.some(([, description]) => description.includes('Ingesting band 2'))).toBe(true);

      const percentages = reported.map(([percentage]) => percentage);
      expect(percentages).toEqual([...percentages].sort((a, b) => a - b));
    } finally {
      spy.mockRestore();
    }
  });

  describe('layer description', () => {
    it("stores the mapping's layer_description wrapped under a description key", async () => {
      const { dataset, file } = await setUpRasterLoad(uniqueName('description'), slug => ({
        '1': { ...bandEntry(slug, 0, 5), layer_description: 'Topsoil prediction, 2019 epoch.' },
        '2': bandEntry(slug, 5, 15),
      }));

      await processRasterLoad(getJob(dataset.slug));

      const [band1, band2] = await getLayers(file.id);
      // Wrapped rather than stored as a bare string, so the jsonb column keeps saying what is in
      // it and a second descriptive facet is an added key (docs/adr/0019).
      expect(band1!.description).toEqual({ description: 'Topsoil prediction, 2019 epoch.' });
      // A band that declares none gets none, rather than inheriting a sibling's.
      expect(band2!.description).toBeNull();
    });

    it('refreshes the description on re-run, clearing it when the mapping drops it', async () => {
      const { dataset, file, property } = await setUpRasterLoad(uniqueName('description-rerun'), slug => ({
        '1': { ...bandEntry(slug, 0, 5), layer_description: 'First wording.' },
      }));

      await processRasterLoad(getJob(dataset.slug));
      expect((await getLayers(file.id))[0]!.description).toEqual({ description: 'First wording.' });

      // The band mapping is authoritative for the description, as it is for every other layer
      // field: dropping layer_description clears what the previous load wrote.
      const dataSource = await getDataSource();
      const dataMapping = await addDataMapping({ '1': bandEntry(property.slug, 0, 5) });
      await dataSource
        .getRepository(DatasetFileMappingEntity)
        .update({ dataset_id: dataset.id, file_id: file.id }, { data_mapping_id: dataMapping.id });
      await dataSource.getRepository(FileEntity).update({ id: file.id }, { status: IngestionStatus.PENDING });

      await processRasterLoad(getJob(dataset.slug));

      const layers = await getLayers(file.id);
      expect(layers).toHaveLength(1);
      expect(layers[0]!.description).toBeNull();
    });
  });

  describe('layer assets', () => {
    const getAssets = async (rasterLayerId: string): Promise<RasterLayerAssetEntity[]> => {
      const dataSource = await getDataSource();
      return dataSource.getRepository(RasterLayerAssetEntity).find({ where: { raster_layer_id: rasterLayerId } });
    };

    it('attaches one asset per declared resource to that band’s layer', async () => {
      const manual = await addFile(uniqueName('manual'));
      const companion = await addFile(uniqueName('companion'));
      const { dataset, file } = await setUpRasterLoad(uniqueName('assets'), slug => ({
        '1': { ...bandEntry(slug, 0, 5), additional_resources: [{ file_id: manual.slug }, { file_id: companion.slug }] },
        '2': bandEntry(slug, 5, 15),
      }));

      await processRasterLoad(getJob(dataset.slug));

      const [band1, band2] = await getLayers(file.id);
      // Declared by slug, stored as the File's uuid.
      expect((await getAssets(band1!.id)).map(asset => asset.file_id).sort()).toEqual([manual.id, companion.id].sort());
      // Resources are declared per band, so a band that names none gets none.
      expect(await getAssets(band2!.id)).toHaveLength(0);
    });

    it('gives each band its own asset row when two bands name the same file', async () => {
      const manual = await addFile(uniqueName('shared-manual'));
      const { dataset, file } = await setUpRasterLoad(uniqueName('assets-shared'), slug => ({
        '1': { ...bandEntry(slug, 0, 5), additional_resources: [{ file_id: manual.slug }] },
        '2': { ...bandEntry(slug, 5, 15), additional_resources: [{ file_id: manual.slug }] },
      }));

      await processRasterLoad(getJob(dataset.slug));

      const [band1, band2] = await getLayers(file.id);
      expect((await getAssets(band1!.id)).map(asset => asset.file_id)).toEqual([manual.id]);
      expect((await getAssets(band2!.id)).map(asset => asset.file_id)).toEqual([manual.id]);
    });

    it('uses the file_id and skips the url when an entry carries both', async () => {
      const manual = await addFile(uniqueName('both-keys'));
      const { dataset, file } = await setUpRasterLoad(uniqueName('assets-both'), slug => ({
        '1': {
          ...bandEntry(slug, 0, 5),
          additional_resources: [{ file_id: manual.slug, url: 'https://example.invalid/manual.pdf' }],
        },
      }));

      // The url is documentation of where the file came from; nothing fetches it, so a host that
      // does not resolve is harmless.
      await processRasterLoad(getJob(dataset.slug));

      const [band1] = await getLayers(file.id);
      expect((await getAssets(band1!.id)).map(asset => asset.file_id)).toEqual([manual.id]);
    });

    it('is safe to re-run: a second load adds no duplicate assets', async () => {
      const manual = await addFile(uniqueName('rerun-manual'));
      const { dataset, file } = await setUpRasterLoad(uniqueName('assets-rerun'), slug => ({
        '1': { ...bandEntry(slug, 0, 5), additional_resources: [{ file_id: manual.slug }] },
      }));

      await processRasterLoad(getJob(dataset.slug));
      const firstIds = (await getAssets((await getLayers(file.id))[0]!.id)).map(asset => asset.id);
      expect(firstIds).toHaveLength(1);

      const dataSource = await getDataSource();
      await dataSource.getRepository(FileEntity).update({ id: file.id }, { status: IngestionStatus.PENDING });
      await processRasterLoad(getJob(dataset.slug));

      // Identity is the pair (raster layer, file), so the same declaration re-attaches nothing.
      expect((await getAssets((await getLayers(file.id))[0]!.id)).map(asset => asset.id)).toEqual(firstIds);
    });

    it('deduplicates a resource the same band names twice', async () => {
      const manual = await addFile(uniqueName('twice-manual'));
      const { dataset, file } = await setUpRasterLoad(uniqueName('assets-twice'), slug => ({
        '1': { ...bandEntry(slug, 0, 5), additional_resources: [{ file_id: manual.slug }, { file_id: manual.slug }] },
      }));

      await processRasterLoad(getJob(dataset.slug));

      expect(await getAssets((await getLayers(file.id))[0]!.id)).toHaveLength(1);
    });

    it('RL_ASSET_URL_UNSUPPORTED when a resource is declared by url alone', async () => {
      const { dataset, file } = await setUpRasterLoad(uniqueName('assets-url'), slug => ({
        '1': { ...bandEntry(slug, 0, 5), additional_resources: [{ url: 'https://example.org/manual.pdf' }] },
      }));

      await expect(processRasterLoad(getJob(dataset.slug))).rejects.toMatchObject({
        name: 'JobError',
        code: 'RL_ASSET_URL_UNSUPPORTED',
      });

      // Resources are validated with the bands, before the first ingest writes anything.
      expect(await getLayers(file.id)).toHaveLength(0);
    });

    it('RL_MISSING_ASSET_REFERENCE when a resource names neither key', async () => {
      const { dataset, file } = await setUpRasterLoad(uniqueName('assets-empty'), slug => ({
        '1': { ...bandEntry(slug, 0, 5), additional_resources: [{}] },
      }));

      await expect(processRasterLoad(getJob(dataset.slug))).rejects.toMatchObject({
        name: 'JobError',
        code: 'RL_MISSING_ASSET_REFERENCE',
      });

      expect(await getLayers(file.id)).toHaveLength(0);
    });

    it('RL_ASSET_FILE_NOT_FOUND when no file has that slug', async () => {
      const { dataset, file } = await setUpRasterLoad(uniqueName('assets-missing'), slug => ({
        '1': { ...bandEntry(slug, 0, 5), additional_resources: [{ file_id: 'no-such-manual' }] },
      }));

      await expect(processRasterLoad(getJob(dataset.slug))).rejects.toMatchObject({
        name: 'JobError',
        code: 'RL_ASSET_FILE_NOT_FOUND',
      });

      expect(await getLayers(file.id)).toHaveLength(0);
    });

    it('RL_ASSET_FILE_NOT_FOUND when the referenced file was deleted', async () => {
      const manual = await addFile(uniqueName('deleted-manual'));
      const { dataset, file } = await setUpRasterLoad(uniqueName('assets-deleted'), slug => ({
        '1': { ...bandEntry(slug, 0, 5), additional_resources: [{ file_id: manual.slug }] },
      }));
      const dataSource = await getDataSource();
      await dataSource.getRepository(FileEntity).softDelete({ id: manual.id });

      await expect(processRasterLoad(getJob(dataset.slug))).rejects.toMatchObject({
        name: 'JobError',
        code: 'RL_ASSET_FILE_NOT_FOUND',
      });

      expect(await getLayers(file.id)).toHaveLength(0);
    });

    it('resolves a file by a slug it used to have, so a rename does not break the mapping', async () => {
      const manual = await addFile(uniqueName('renamed-manual'));
      const originalSlug = manual.slug;
      const { dataset, file } = await setUpRasterLoad(uniqueName('assets-renamed'), slug => ({
        '1': { ...bandEntry(slug, 0, 5), additional_resources: [{ file_id: originalSlug }] },
      }));

      // Renaming regenerates the slug and keeps the old one in slug_history, which is what
      // resolving through getEntity buys over a lookup on the current slug alone.
      const dataSource = await getDataSource();
      await dataSource.getRepository(FileEntity).update({ id: manual.id }, { name: uniqueName('manual-new-name') });
      const renamed = await dataSource.getRepository(FileEntity).findOneByOrFail({ id: manual.id });
      expect(renamed.slug).not.toBe(originalSlug);

      await processRasterLoad(getJob(dataset.slug));

      expect((await getAssets((await getLayers(file.id))[0]!.id)).map(asset => asset.file_id)).toEqual([manual.id]);
    });
  });

  describe('format normalization', () => {
    const filePathOf = async (fileId: string): Promise<string> => {
      const dataSource = await getDataSource();
      return (await dataSource.getRepository(FileEntity).findOneByOrFail({ id: fileId })).file_path;
    };

    it('converts a non-COG raster instead of refusing it, and repoints the file at the result', async () => {
      const storageDir = useScratchStorage(NON_COG_FILE);
      const { dataset, file } = await setUpRasterLoad(uniqueName('convert-cog'), slug => ({ '1': bandEntry(slug, 0, 5) }), {
        bandCount: 1,
        fileName: NON_COG_FILE,
      });

      await processRasterLoad(getJob(dataset.slug));

      const layers = await getLayers(file.id);
      expect(layers).toHaveLength(1);

      const converted = await filePathOf(file.id);
      expect(converted).toBe('not_a_cog_250m_cog.tif');
      expect(fs.existsSync(path.join(storageDir, converted))).toBe(true);
      // The unnormalized original is the only copy of the source data and is left in place.
      expect(fs.existsSync(path.join(storageDir, NON_COG_FILE))).toBe(true);

      // The output really is a COG, so a re-run finds nothing left to convert.
      const info = await GdalCLI.gdalinfo(path.join(storageDir, converted));
      expect(info.metadata?.IMAGE_STRUCTURE?.LAYOUT).toBe('COG');
    });

    it('deletes the original once converted when delete_source_files is set', async () => {
      const storageDir = useScratchStorage(NON_COG_FILE);
      const { dataset, file } = await setUpRasterLoad(uniqueName('delete-source'), slug => ({ '1': bandEntry(slug, 0, 5) }), {
        bandCount: 1,
        fileName: NON_COG_FILE,
      });

      await processRasterLoad(getJob(dataset.slug, { delete_source_files: true }));

      const converted = await filePathOf(file.id);
      expect(converted).toBe('not_a_cog_250m_cog.tif');
      expect(fs.existsSync(path.join(storageDir, converted))).toBe(true);
      expect(fs.existsSync(path.join(storageDir, NON_COG_FILE))).toBe(false);
      expect(await getLayers(file.id)).toHaveLength(1);
    });

    it('keeps the original of a converted file when the load fails', async () => {
      const storageDir = useScratchStorage(NON_COG_FILE);
      const { dataset } = await setUpRasterLoad(uniqueName('delete-source-failed'), slug => ({ '1': bandEntry(slug, 0, 5) }), {
        bandCount: 1,
        fileName: NON_COG_FILE,
      });
      const rollup = jest.spyOn(UpdateDatasetMetadataModule, 'updateRasterDatasetMetadata').mockRejectedValue(new Error('rollup failed'));

      try {
        await expect(processRasterLoad(getJob(dataset.slug, { delete_source_files: true }))).rejects.toThrow('rollup failed');
      } finally {
        rollup.mockRestore();
      }

      expect(fs.existsSync(path.join(storageDir, NON_COG_FILE))).toBe(true);
    });

    it('scales each band by its own conversion factor, averaging resampled overviews', async () => {
      const storageDir = useScratchStorage(MULTIBAND_FILE);
      const { dataset, file } = await setUpRasterLoad(
        uniqueName('per-band-scaling'),
        (slug, _conversionSlug, conversionSlugs) => ({
          '1': { property_id: slug, conversion_id: conversionSlugs![0], min_depth: 0, max_depth: 5 },
          '2': { property_id: slug, conversion_id: conversionSlugs![1], min_depth: 5, max_depth: 15 },
        }),
        {
          fileName: MULTIBAND_FILE,
          unitConversions: [
            { originalUnit: 'g/kg', formula: 'x*1000' },
            { originalUnit: 'cg/kg', formula: 'x*10' },
          ],
        },
      );
      const dataSource = await getDataSource();
      const fileRepo = dataSource.getRepository(FileEntity);

      const translate = jest.spyOn(GdalCLI, 'translate');
      try {
        await processRasterLoad(getJob(dataset.slug));
        const cogArgs = translate.mock.calls.find(([, dst]) => dst.endsWith('_cog.tif'))?.[2] ?? [];
        expect(cogArgs).toContain('OVERVIEW_RESAMPLING=AVERAGE');
      } finally {
        translate.mockRestore();
      }

      expect((await getLayers(file.id)).map(l => l.band)).toEqual([1, 2]);

      const converted = (await fileRepo.findOneByOrFail({ id: file.id })).file_path;
      const tiff = await fromFile(path.join(storageDir, converted));
      const image = await tiff.getImage(0);
      const [band1, band2] = (await image.readRasters({ samples: [0, 1] })) as unknown as ArrayLike<number>[];
      const maxOf = (data: ArrayLike<number>): number => {
        let max = -Infinity;
        for (let i = 0; i < data.length; i++) max = Math.max(max, data[i] as number);
        return max;
      };

      // Source maxima are 77 (band 1) and 240 (band 2). Different factors must land on different
      // multiples — a single broadcast factor would scale both by the same amount.
      expect(maxOf(band1!)).toBeCloseTo(77 * 1000, 0);
      expect(maxOf(band2!)).toBeCloseTo(240 * 10, 0);
    });

    it('does not re-apply the unit-conversion factor or rename the file again on a retry', async () => {
      const storageDir = useScratchStorage(MULTIBAND_FILE);
      const { dataset, file } = await setUpRasterLoad(
        uniqueName('retry-scaling'),
        (slug, conversionSlug) => ({ '1': { property_id: slug, conversion_id: conversionSlug, min_depth: 0, max_depth: 5 } }),
        { bandCount: 1, fileName: MULTIBAND_FILE, unitConversion: { originalUnit: 'cg/kg', formula: 'x*10' } },
      );

      const dataSource = await getDataSource();
      const fileRepo = dataSource.getRepository(FileEntity);

      const maxOfBand1 = async (filePath: string): Promise<number> => {
        const tiff = await fromFile(path.join(storageDir, filePath));
        const image = await tiff.getImage(0);
        const [band1] = (await image.readRasters({ samples: [0] })) as unknown as ArrayLike<number>[];
        let max = -Infinity;
        for (let i = 0; i < band1!.length; i++) max = Math.max(max, band1![i] as number);
        return max;
      };

      await processRasterLoad(getJob(dataset.slug));
      const afterFirst = await fileRepo.findOneByOrFail({ id: file.id });
      // Source max is 77; a single x10 application lands here.
      expect(await maxOfBand1(afterFirst.file_path)).toBeCloseTo(77 * 10, 0);

      // Simulates a retried job: re-running against the same file and (unchanged) mapping must not
      // re-derive "needs scaling" from the mapping's still-x10 conversion_id and apply it again.
      await processRasterLoad(getJob(dataset.slug));
      const afterRetry = await fileRepo.findOneByOrFail({ id: file.id });

      expect(afterRetry.file_path).toBe(afterFirst.file_path);
      expect(await maxOfBand1(afterRetry.file_path)).toBeCloseTo(77 * 10, 0);
    });

    it('converts one band by formula and another by factor in the same file, undefined results becoming no data', async () => {
      const storageDir = useScratchStorage(MULTIBAND_FILE);
      const { dataset, file } = await setUpRasterLoad(
        uniqueName('per-band-formula'),
        (slug, _conversionSlug, conversionSlugs) => ({
          '1': { property_id: slug, conversion_id: conversionSlugs![0], min_depth: 0, max_depth: 5 },
          '2': { property_id: slug, conversion_id: conversionSlugs![1], min_depth: 5, max_depth: 15 },
        }),
        {
          fileName: MULTIBAND_FILE,
          unitConversions: [
            { originalUnit: 'log10(cg/kg)', formula: 'log10(x) * 2' },
            { originalUnit: 'cg/kg', formula: 'x*10' },
          ],
        },
      );
      const dataSource = await getDataSource();

      const calc = jest.spyOn(GdalCLI, 'calc');
      try {
        await processRasterLoad(getJob(dataset.slug));
        // Both converted bands go through gdal_calc once a file needs a formula
        expect(calc.mock.calls.map(([, , options]) => options.band).sort()).toEqual([1, 2]);
      } finally {
        calc.mockRestore();
      }

      const converted = (await dataSource.getRepository(FileEntity).findOneByOrFail({ id: file.id })).file_path;
      const info = await GdalCLI.gdalinfo(path.join(storageDir, converted));
      const tiff = await fromFile(path.join(storageDir, converted));
      const image = await tiff.getImage(0);
      const [band1, band2] = (await image.readRasters({ samples: [0, 1] })) as unknown as ArrayLike<number>[];
      const noData1 = info.bands![0]!.noDataValue!;
      const values = (data: ArrayLike<number>, noData: number): number[] => Array.from(data).filter(v => v !== noData);

      expect(noData1).toBeDefined();
      // Source maxima are 77 (band 1) and 240 (band 2)
      expect(Math.max(...values(band1!, noData1))).toBeCloseTo(Math.log10(77) * 2, 4);
      expect(Math.max(...values(band2!, info.bands![1]!.noDataValue ?? NaN))).toBeCloseTo(240 * 10, 0);
      // log10 of a value ≤ 0 is undefined: written as no data, never as NaN or -Inf
      expect(Array.from(band1!).some(v => !Number.isFinite(v))).toBe(false);
    });

    describe('Reference values', () => {
      // Band 1 of MULTIBAND_FILE has values (10..77) in the west half only; 255 is no data
      const MAP_COLUMNS = 100;

      /**
       * A published, public map of BulDfine at 0–5 cm: the first MAP_COLUMNS columns of band 1 of
       * MULTIBAND_FILE, on the same grid, so where it has a value that value is the band's own.
       */
      const addBulkDensityMap = async (depth: [number, number] = [0, 5]): Promise<RasterLayerEntity> => {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'reference-map-'));
        tempStorageDirs.push(dir);
        const mapPath = path.join(dir, 'bulk_density.tif');
        execFileSync('gdal_translate', [
          '-q',
          '-b',
          '1',
          '-srcwin',
          '0',
          '0',
          String(MAP_COLUMNS),
          '281',
          '-of',
          'COG',
          path.join(rasterAssetsPath, MULTIBAND_FILE),
          mapPath,
        ]);
        return addRasterData(mapPath, {
          dataset: uniqueName('bulk-density-map'),
          soilProperty: 'BulDfine',
          dataset_status: IngestionStatus.PUBLISHED,
          visibility: 'public',
          layerFields: { min_depth: depth[0], max_depth: depth[1] },
        });
      };

      const setUpBand = (name: string) =>
        setUpRasterLoad(
          uniqueName(name),
          (slug, conversionSlug) => ({ '1': { property_id: slug, conversion_id: conversionSlug, min_depth: 0, max_depth: 5 } }),
          { bandCount: 1, fileName: MULTIBAND_FILE, unitConversion: { originalUnit: 'mg/dm3', formula: 'x * {soil_properties:BulDfine}' } },
        );

      /** Band 1 of a stored raster, with its no-data value. */
      const readBand1 = async (storageDir: string, filePath: string): Promise<{ values: number[]; noData: number | null }> => {
        const tiff = await fromFile(path.isAbsolute(filePath) ? filePath : path.join(storageDir, filePath));
        const image = await tiff.getImage(0);
        const [band] = (await image.readRasters({ samples: [0] })) as unknown as ArrayLike<number>[];
        return { values: Array.from(band!), noData: image.getGDALNoData() };
      };

      it('converts with values read from the map, and pixels the map has none for get none', async () => {
        const storageDir = useScratchStorage(MULTIBAND_FILE);
        const map = await addBulkDensityMap();
        const { dataset, file } = await setUpBand('reference-map');
        const source = await readBand1(storageDir, MULTIBAND_FILE);

        const calc = jest.spyOn(GdalCLI, 'calc');
        try {
          await processRasterLoad(getJob(dataset.slug));
          // The conversion reads the band as A and the map as B
          const conversion = calc.mock.calls.find(([, out]) => /_band1\.tif$/.test(out));
          expect(conversion?.[2].inputs).toHaveLength(1);
        } finally {
          calc.mockRestore();
        }
        expect(await getLayers(file.id)).toHaveLength(1);

        const converted = await readBand1(storageDir, await filePathOf(file.id));
        const width = 335;
        source.values.forEach((value, i) => {
          const out = converted.values[i]!;
          if (value === 255 || i % width >= MAP_COLUMNS) {
            expect(out).toBe(converted.noData);
          } else {
            // x * x: the map's value is the band's own
            expect(out).toBeCloseTo(value * value, 3);
          }
        });

        const dataSource = await getDataSource();
        const saved = await dataSource.getRepository(DatasetEntity).findOneByOrFail({ id: dataset.id });
        const report = saved.processing_steps?.cleaning_steps?.[file.slug] as CleaningReport;

        const validBefore = source.values.filter(v => v !== 255).length;
        const validAfter = converted.values.filter(v => v !== converted.noData).length;
        // Estimates from GDAL's rounded statistics: within 1% of the pixels
        const tolerance = 0.01 * width * 281;

        expect(report.gis_datatype).toBe(GISDataType.RASTER);
        expect(report.modifications).toHaveLength(1);
        expect(report.modifications[0]).toMatchObject({
          property: 'band 1',
          estimate: true,
          references: [
            { property: 'BulDfine', source: { raster_layer_id: map.id, dataset: map.dataset.slug, dataset_name: map.dataset.name } },
          ],
        });
        expect(Math.abs(report.modifications[0]!.count - validAfter)).toBeLessThanOrEqual(tolerance);
        expect(report.cell_deletions).toHaveLength(1);
        expect(report.cell_deletions[0]).toMatchObject({ reason: CellDeleteReason.NOT_CONVERTIBLE, property: 'band 1', estimate: true });
        expect(validBefore - validAfter).toBeGreaterThan(tolerance);
        expect(Math.abs(report.cell_deletions[0]!.count - (validBefore - validAfter))).toBeLessThanOrEqual(tolerance);
      });

      it('converts from the original pixels again when a failed load is retried', async () => {
        const storageDir = useScratchStorage(MULTIBAND_FILE);
        await addBulkDensityMap();
        const { dataset, file } = await setUpBand('reference-retry');
        const source = await readBand1(storageDir, MULTIBAND_FILE);

        const rollup = jest
          .spyOn(UpdateDatasetMetadataModule, 'updateRasterDatasetMetadata')
          .mockRejectedValueOnce(new Error('rollup failed'));
        try {
          await expect(processRasterLoad(getJob(dataset.slug))).rejects.toThrow('rollup failed');
        } finally {
          rollup.mockRestore();
        }
        await processRasterLoad(getJob(dataset.slug));

        const converted = await readBand1(storageDir, await filePathOf(file.id));
        const first = source.values.findIndex((v, i) => v !== 255 && i % 335 < MAP_COLUMNS);
        // x * x, not x * x * x
        expect(converted.values[first]).toBeCloseTo(source.values[first]! ** 2, 3);
      });

      it.each([
        ['there is no map of the property', null],
        ["the only map is at another depth than the band's", [5, 15] as [number, number]],
      ])('RL_UNIT_NOT_CONVERTIBLE with reason no_reference_layer when %s, before any conversion', async (_, mapDepth) => {
        useScratchStorage(MULTIBAND_FILE);
        if (mapDepth) await addBulkDensityMap(mapDepth);
        const { dataset, file } = await setUpBand(`no-reference-${mapDepth ? 'depth' : 'map'}`);

        const calc = jest.spyOn(GdalCLI, 'calc');
        try {
          await expect(processRasterLoad(getJob(dataset.slug))).rejects.toMatchObject({
            name: 'JobError',
            code: 'RL_UNIT_NOT_CONVERTIBLE',
            params: expect.objectContaining({ reason: 'no_reference_layer', reference_property: 'BulDfine' }),
          });
          expect(calc).not.toHaveBeenCalled();
        } finally {
          calc.mockRestore();
        }
        expect(await getLayers(file.id)).toHaveLength(0);
      });
    });

    it("puts the band's thickness into a depth formula and keeps the scale-factor path", async () => {
      const storageDir = useScratchStorage(MULTIBAND_FILE);
      const { dataset, file } = await setUpRasterLoad(
        uniqueName('formula-depth'),
        (slug, conversionSlug) => ({ '1': { property_id: slug, conversion_id: conversionSlug, min_depth: 0, max_depth: 5 } }),
        // Carorgstock from kg/m3: x * depth * 0.1, so 0.5 for a 0-5 cm band
        { bandCount: 1, fileName: MULTIBAND_FILE, unitConversion: { originalUnit: 'kg/m3', formula: 'x * {metadata:depth} * 0.1' } },
      );

      const calc = jest.spyOn(GdalCLI, 'calc');
      try {
        await processRasterLoad(getJob(dataset.slug));
        expect(calc).not.toHaveBeenCalled();
      } finally {
        calc.mockRestore();
      }

      const dataSource = await getDataSource();
      const converted = (await dataSource.getRepository(FileEntity).findOneByOrFail({ id: file.id })).file_path;
      const tiff = await fromFile(path.join(storageDir, converted));
      const image = await tiff.getImage(0);
      const [band1] = (await image.readRasters({ samples: [0] })) as unknown as ArrayLike<number>[];
      // geotiff.js returns nodata pixels as they are stored. The scale path leaves the declared nodata
      // value as it was, so it would outrank the converted values (max 38.5) unless left out.
      const noData = image.getGDALNoData();
      expect(noData).not.toBeNull();
      const valid = Array.from(band1!).filter(v => v !== noData);
      // Source max is 77
      expect(Math.max(...valid)).toBeCloseTo(77 * 0.5, 3);
    });

    it.each([
      ['a procedure field the band has no Procedure for', 'x * {procedure:extraction_ratio}', 'extraction_ratio', 0, 5],
      ['a depth the band does not have', 'x / {metadata:depth}', 'depth', null, null],
      ['an area, which a raster band never has', 'x / {metadata:area}', 'area', 0, 5],
    ])('RL_UNIT_NOT_CONVERTIBLE for %s, before any conversion', async (_, formula, reason, minDepth, maxDepth) => {
      useScratchStorage(MULTIBAND_FILE);
      const { dataset, file } = await setUpRasterLoad(
        uniqueName(`formula-${reason}`),
        (slug, conversionSlug) => ({ '1': { property_id: slug, conversion_id: conversionSlug, min_depth: minDepth, max_depth: maxDepth } }),
        { bandCount: 1, fileName: MULTIBAND_FILE, unitConversion: { originalUnit: 'mg/L', formula } },
      );

      const calc = jest.spyOn(GdalCLI, 'calc');
      try {
        await expect(processRasterLoad(getJob(dataset.slug))).rejects.toMatchObject({
          name: 'JobError',
          code: 'RL_UNIT_NOT_CONVERTIBLE',
          params: expect.objectContaining({ reason }),
        });
        expect(calc).not.toHaveBeenCalled();
      } finally {
        calc.mockRestore();
      }
      expect(await getLayers(file.id)).toHaveLength(0);
    });

    it('leaves a conforming raster untouched', async () => {
      const { dataset, file } = await setUpRasterLoad(uniqueName('no-convert'), slug => ({ '1': bandEntry(slug, 0, 5) }));

      await processRasterLoad(getJob(dataset.slug));

      expect(await filePathOf(file.id)).toBe(MULTIBAND_FILE);
    });

    it('leaves a non-4326 raster untouched but stores its bbox and footprints reprojected to EPSG:4326', async () => {
      const { dataset, file } = await setUpRasterLoad(uniqueName('non-4326'), slug => ({ '1': bandEntry(slug, 0, 5) }), {
        fileName: EPSG3857_FILE,
      });

      await processRasterLoad(getJob(dataset.slug));

      // Already a COG, and CRS is no longer a conversion trigger — the file passes through as-is.
      expect(await filePathOf(file.id)).toBe(EPSG3857_FILE);

      const [layer] = await getLayers(file.id);
      expect(layer).toBeDefined();

      // Native extent is Web Mercator metres (~-9.03M..-8.96M, ~-4.03M..-3.95M) around 81°W, 34°S.
      // Unreprojected metres would fail every one of these bounds, by sign or by magnitude.
      const dataSource = await getDataSource();
      const [bboxRow] = await dataSource.query(
        `SELECT ST_XMin(bbox) AS xmin, ST_XMax(bbox) AS xmax, ST_YMin(bbox) AS ymin, ST_YMax(bbox) AS ymax
         FROM raster_layers WHERE id = $1`,
        [layer!.id],
      );
      expect(Number(bboxRow.xmin)).toBeGreaterThanOrEqual(-82);
      expect(Number(bboxRow.xmax)).toBeLessThanOrEqual(-80);
      expect(Number(bboxRow.ymin)).toBeGreaterThanOrEqual(-35);
      expect(Number(bboxRow.ymax)).toBeLessThanOrEqual(-33);

      const [footprintRow] = await dataSource.query(
        `SELECT ST_XMin(ST_Collect(rf.geom)) AS xmin, ST_XMax(ST_Collect(rf.geom)) AS xmax
         FROM raster_layer_footprints rlf JOIN raster_footprints rf ON rf.id = rlf.raster_footprint_id
         WHERE rlf.raster_layer_id = $1`,
        [layer!.id],
      );
      expect(Number(footprintRow.xmin)).toBeGreaterThanOrEqual(-82);
      expect(Number(footprintRow.xmax)).toBeLessThanOrEqual(-80);
    });

    it('gives conversion the first 40% of progress, and starts band ingestion there', async () => {
      useScratchStorage(NON_COG_FILE);
      const reported: [number, string][] = [];
      const spy = jest.spyOn(PgBossModule, 'progressReporter').mockImplementation(() => async (percentage, description) => {
        reported.push([percentage, description]);
      });

      try {
        const { dataset } = await setUpRasterLoad(uniqueName('convert-progress'), slug => ({ '1': bandEntry(slug, 0, 5) }), {
          bandCount: 1,
          fileName: NON_COG_FILE,
        });

        await processRasterLoad(getJob(dataset.slug));

        const normalizing = reported.filter(([, description]) => /Normalizing|Converting|Storing/.test(description));
        expect(normalizing.length).toBeGreaterThan(0);
        expect(normalizing.every(([percentage]) => percentage <= 40)).toBe(true);

        // convertRaster forwards gdal_translate's own progress bar for the final COG encode
        // (stepProgress in RasterIngestService.ts), not just the 0/20/85/100 checkpoints — those
        // live updates land inside checkFileFormat's [20, 85] sub-range, which this single-file,
        // no-reprojection load then rescales into [8, 34] of the overall 0..40 conversion window.
        const cogProgress = reported.filter(([, description]) => description === 'Converting to Cloud Optimized GeoTIFF...');
        expect(cogProgress.length).toBeGreaterThan(0);
        expect(cogProgress.every(([percentage]) => percentage >= 8 && percentage <= 34)).toBe(true);

        const ingesting = reported.filter(([, description]) => description.includes('Ingesting band'));
        expect(ingesting.length).toBeGreaterThan(0);
        expect(ingesting.every(([percentage]) => percentage >= 40)).toBe(true);

        const percentages = reported.map(([percentage]) => percentage);
        expect(percentages).toEqual([...percentages].sort((a, b) => a - b));
      } finally {
        spy.mockRestore();
      }
    });
  });

  describe('bbox_wgs84', () => {
    const bboxOf = async (fileId: string) => {
      const dataSource = await getDataSource();
      const file = await dataSource.getRepository(FileEntity).findOneByOrFail({ id: fileId });
      return (file.metadata as RasterFileMetadata).bbox_wgs84;
    };

    // Normalization converts it into storage, so each caller points storage at a scratch copy first
    const loadAlaska = async () => {
      const loaded = await setUpRasterLoad(uniqueName('alaska'), slug => ({ '1': bandEntry(slug, 0, 5) }), {
        fileName: ALASKA_FILE,
        bandCount: 1,
      });
      await processRasterLoad(getJob(loaded.dataset.slug));
      return loaded;
    };

    beforeEach(() => {
      (computeRasterFootprints as unknown as { MIN_TILES: number }).MIN_TILES = 16;
    });

    it("records a raster's true edges when its layers are stored as the whole band of longitude", async () => {
      useScratchStorage(ALASKA_FILE);
      const { file } = await loadAlaska();

      // Its top edge bulges north of its top corners, to ~71.46°N
      const bbox = await bboxOf(file.id);
      [157.3677834, 49.0545982, -117.2863728, 71.4556065].forEach((edge, i) => expect(bbox![i]).toBeCloseTo(edge, 5));
    });

    it('records nothing for a raster whose stored extent is already exact', async () => {
      const { dataset, file } = await setUpRasterLoad(uniqueName('exact-bbox'), slug => ({ '1': bandEntry(slug, 0, 5) }));

      await processRasterLoad(getJob(dataset.slug));

      expect(await bboxOf(file.id)).toBeUndefined();
    });

    it('fills it in for a File loaded before it existed when the Dataset is loaded again, with nothing pending', async () => {
      useScratchStorage(ALASKA_FILE);
      const { dataset, file } = await loadAlaska();
      const dataSource = await getDataSource();
      await dataSource.query(`UPDATE files SET metadata = metadata - 'bbox_wgs84' WHERE id = $1`, [file.id]);

      const ingest = jest.spyOn(RasterIngestModule, 'ingestRaster');
      try {
        await processRasterLoad(getJob(dataset.slug));
        expect(ingest).not.toHaveBeenCalled();
      } finally {
        ingest.mockRestore();
      }

      expect((await bboxOf(file.id))![0]).toBeCloseTo(157.3677834, 5);
    });

    describe('a layer an older load stored as its corners’ min/max', () => {
      // The wrong way round the globe: every longitude but the raster's own
      const storeCornersBox = async (fileId: string) => {
        const dataSource = await getDataSource();
        await dataSource.query(
          `UPDATE raster_layers SET bbox = ST_MakeEnvelope(-132.2706, 49.0546, 175.4991, 67.6023, 4326) WHERE file_id = $1`,
          [fileId],
        );
        await dataSource.query(`UPDATE files SET metadata = metadata - 'bbox_wgs84' WHERE id = $1`, [fileId]);
      };
      const layerBox = async (fileId: string) => {
        const dataSource = await getDataSource();
        const [row] = await dataSource.query(
          `SELECT ST_XMin(bbox) AS west, ST_XMax(bbox) AS east, ST_YMax(bbox) AS north FROM raster_layers WHERE file_id = $1`,
          [fileId],
        );
        return { west: Number(row.west), east: Number(row.east), north: Number(row.north) };
      };

      it('is reset to the band of longitude, and the Dataset with it, when the Dataset is loaded again', async () => {
        useScratchStorage(ALASKA_FILE);
        const { dataset, file } = await loadAlaska();
        await storeCornersBox(file.id);

        await processRasterLoad(getJob(dataset.slug));

        const layer = await layerBox(file.id);
        expect([layer.west, layer.east]).toEqual([-180, 180]);
        // Its top edge as measured, rather than its top corners
        expect(layer.north).toBeCloseTo(71.4556065, 5);
        const dataSource = await getDataSource();
        const [extent] = await dataSource.query(
          `SELECT ST_XMin(spatial_extent) AS west, ST_XMax(spatial_extent) AS east FROM datasets WHERE id = $1`,
          [dataset.id],
        );
        expect([Number(extent.west), Number(extent.east)]).toEqual([-180, 180]);
      });

      it('is left alone when the raster turns out to be wide without crossing the antimeridian', async () => {
        useScratchStorage(ALASKA_FILE);
        const { dataset, file } = await loadAlaska();
        await storeCornersBox(file.id);

        const measure = jest.spyOn(RasterModule, 'rasterWgs84Envelope').mockResolvedValue([-170, 49, 170, 71]);
        try {
          await processRasterLoad(getJob(dataset.slug));
        } finally {
          measure.mockRestore();
        }

        const layer = await layerBox(file.id);
        expect(layer.west).toBeCloseTo(-132.2706, 4);
        expect(layer.east).toBeCloseTo(175.4991, 4);
        expect(await bboxOf(file.id)).toEqual([-170, 49, 170, 71]);
      });
    });

    it('measures a File once, rather than again on every load', async () => {
      useScratchStorage(ALASKA_FILE);
      const { dataset } = await loadAlaska();

      const measure = jest.spyOn(RasterModule, 'rasterWgs84Envelope');
      try {
        await processRasterLoad(getJob(dataset.slug));
        expect(measure).not.toHaveBeenCalled();
      } finally {
        measure.mockRestore();
      }
    });

    it('completes the load when the raster cannot be measured', async () => {
      useScratchStorage(ALASKA_FILE);
      const { dataset, file } = await setUpRasterLoad(uniqueName('alaska-unmeasured'), slug => ({ '1': bandEntry(slug, 0, 5) }), {
        fileName: ALASKA_FILE,
        bandCount: 1,
      });
      const measure = jest.spyOn(RasterModule, 'rasterWgs84Envelope').mockRejectedValue(new Error('gdalinfo failed'));
      try {
        await processRasterLoad(getJob(dataset.slug));
      } finally {
        measure.mockRestore();
      }

      expect(await getLayers(file.id)).toHaveLength(1);
      expect(await bboxOf(file.id)).toBeUndefined();
    });
  });

  describe('is_categorical', () => {
    it('persists is_categorical=true when the property has classes', async () => {
      const name = uniqueName('categorical');
      const category = await addCategory(`category-classed-${name}`);
      const classed = await addSoilProperty(`property-classed-${name}`, category.id, 'code 1-12', { '1': { label: 'Clay' } });
      const { dataset, file } = await setUpRasterLoad(name, () => ({ '1': bandEntry(classed.slug, 0, 5) }));

      await processRasterLoad(getJob(dataset.slug));

      const [layer] = await getLayers(file.id);
      expect(layer!.is_categorical).toBe(true);
    });

    it('persists is_categorical=false for a CATEGORY_MAPPING conversion without classes', async () => {
      const { dataset, file } = await setUpRasterLoad(uniqueName('mapping-only'), slug => ({ '1': bandEntry(slug, 0, 5) }), {
        unitConversion: { originalUnit: 'code 1-12', formula: 'x', type: UnitConversionType.CATEGORY_MAPPING },
      });

      await processRasterLoad(getJob(dataset.slug));

      const [layer] = await getLayers(file.id);
      expect(layer!.is_categorical).toBe(false);
    });

    it('persists is_categorical=false for a plain numeric mapping', async () => {
      const { dataset, file } = await setUpRasterLoad(uniqueName('continuous'), slug => ({ '1': bandEntry(slug, 0, 5) }));

      await processRasterLoad(getJob(dataset.slug));

      const [layer] = await getLayers(file.id);
      expect(layer!.is_categorical).toBe(false);
    });
  });

  it('ingests the current mapping of a file and ignores superseded ones', async () => {
    // A file can carry several dataset_file_mappings (the table is unique on the triple including
    // data_mapping_id), which direct API use can produce. Only the most recently touched governs
    // the load — see ADR 0020.
    const { dataset, file, property } = await setUpRasterLoad(uniqueName('superseded'), slug => ({
      '1': bandEntry(slug, 0, 5),
      '2': bandEntry(slug, 5, 15),
    }));

    const dataSource = await getDataSource();
    const currentDataMapping = await addDataMapping({ '2': bandEntry(property.slug, 20, 40) });
    const mappingRepo = dataSource.getRepository(DatasetFileMappingEntity);
    await mappingRepo.save(mappingRepo.create({ dataset_id: dataset.id, file_id: file.id, data_mapping_id: currentDataMapping.id }));
    // now() is transaction-wide, so both rows may share a timestamp to the microsecond — make the
    // ordering explicit rather than relying on insertion happening in separate transactions.
    await dataSource.query(`UPDATE dataset_file_mappings SET updated_at = updated_at + interval '1 hour' WHERE data_mapping_id = $1`, [
      currentDataMapping.id,
    ]);

    await processRasterLoad(getJob(dataset.slug));

    // Band 1 came only from the superseded mapping, so it must not have been ingested, and band 2
    // must carry the current mapping's depths rather than the superseded ones.
    const layers = await getLayers(file.id);
    expect(layers.map(l => l.band)).toEqual([2]);
    expect(layers.map(l => [l.min_depth, l.max_depth])).toEqual([[20, 40]]);
  });

  describe('empty mapping', () => {
    it('skips a file whose mapping declares no bands, without failing the job', async () => {
      const { dataset, file } = await setUpRasterLoad(uniqueName('empty-mapping'), () => ({}));
      const spy = jest.spyOn(log, 'warn');

      try {
        await processRasterLoad(getJob(dataset.slug));

        expect(await getLayers(file.id)).toHaveLength(0);
        expect(spy).toHaveBeenCalledWith('Skipping file with an empty data mapping', expect.objectContaining({ file_id: file.id }));

        const dataSource = await getDataSource();
        const reloadedFile = await dataSource.getRepository(FileEntity).findOneByOrFail({ id: file.id });
        expect(reloadedFile.status).toBe(IngestionStatus.PENDING);
      } finally {
        spy.mockRestore();
      }
    });

    it('still loads a sibling file when another file in the dataset has an empty mapping', async () => {
      const {
        dataset,
        file: emptyFile,
        property,
      } = await setUpRasterLoad(uniqueName('empty-plus-valid'), () => ({}), { fileName: NON_COG_FILE });

      const dataSource = await getDataSource();
      const fileRepo = dataSource.getRepository(FileEntity);
      const validFile = await fileRepo.save(
        fileRepo.create({
          name: uniqueName('valid-file'),
          file_path: MULTIBAND_FILE,
          created_by: 'tests',
          status: IngestionStatus.PENDING,
          metadata: rasterMetadata(2),
        }),
      );
      const dataMapping = await addDataMapping({ '1': bandEntry(property.slug, 0, 5) });
      const mappingRepo = dataSource.getRepository(DatasetFileMappingEntity);
      await mappingRepo.save(mappingRepo.create({ dataset_id: dataset.id, file_id: validFile.id, data_mapping_id: dataMapping.id }));

      await processRasterLoad(getJob(dataset.slug));

      expect(await getLayers(emptyFile.id)).toHaveLength(0);
      const validLayers = await getLayers(validFile.id);
      expect(validLayers.map(l => l.band)).toEqual([1]);

      const reloadedEmptyFile = await fileRepo.findOneByOrFail({ id: emptyFile.id });
      expect(reloadedEmptyFile.status).toBe(IngestionStatus.PENDING);
      const reloadedValidFile = await fileRepo.findOneByOrFail({ id: validFile.id });
      expect(reloadedValidFile.status).toBe(IngestionStatus.LOADED);
    });
  });

  describe('failures', () => {
    it('RL_MAPPING_NOT_CONFIGURED when the file has no data mapping linked', async () => {
      const { dataset, file } = await setUpRasterLoad(uniqueName('no-mapping'), () => null);

      await expect(processRasterLoad(getJob(dataset.slug))).rejects.toMatchObject({
        name: 'JobError',
        code: 'RL_MAPPING_NOT_CONFIGURED',
        params: { file_name: file.name },
      });
    });

    it('RL_INVALID_BAND when the mapping names a band the file does not have', async () => {
      const { dataset, file } = await setUpRasterLoad(uniqueName('bad-band'), slug => ({
        '1': bandEntry(slug, 0, 5),
        '5': bandEntry(slug, 5, 15),
      }));

      await expect(processRasterLoad(getJob(dataset.slug))).rejects.toMatchObject({
        name: 'JobError',
        code: 'RL_INVALID_BAND',
      });

      // Bands are validated for every file before the first ingest writes anything, so the
      // valid band 1 must not have been loaded either.
      expect(await getLayers(file.id)).toHaveLength(0);
    });

    it('RL_INVALID_REFERENCE_PERIOD when a band declares a year outside four digits', async () => {
      const { dataset, file } = await setUpRasterLoad(uniqueName('bad-period'), slug => ({
        '1': { ...bandEntry(slug, 0, 5), reference_period_start: '20255' },
        '2': bandEntry(slug, 5, 15),
      }));

      await expect(processRasterLoad(getJob(dataset.slug))).rejects.toMatchObject({
        name: 'JobError',
        code: 'RL_INVALID_REFERENCE_PERIOD',
        params: { band: '1', field: 'reference period start', value: '20255' },
      });

      // Checked with the band numbers, before the first ingest writes anything — the value used to
      // reach every layer intact and fail only when it was rolled up into the dataset.
      expect(await getLayers(file.id)).toHaveLength(0);
    });

    it('accepts a year, a year and month, or a full date as a reference period', async () => {
      const { dataset, file } = await setUpRasterLoad(uniqueName('good-period'), slug => ({
        '1': { ...bandEntry(slug, 0, 5), reference_period_start: '1977', reference_period_stop: '2015-06' },
        '2': { ...bandEntry(slug, 5, 15), reference_period_start: '2016-01-31' },
      }));

      await processRasterLoad(getJob(dataset.slug));

      expect((await getLayers(file.id)).map(layer => layer.reference_period_start)).toEqual(['1977', '2016-01-31']);
      const dataSource = await getDataSource();
      const reloaded = await dataSource.getRepository(DatasetEntity).findOneByOrFail({ id: dataset.id });
      expect(reloaded.status).toBe(IngestionStatus.LOADED);
      expect(reloaded.reference_period_start).toBe('1977');
    });

    // Depths land in `int` columns, so a fraction was rounded on the way in and the layer then
    // described an interval nobody chose. The mapping step refuses these at entry; this is the
    // same rule for a Band Mapping written straight through the API.
    it.each([
      ['a fractional depth', { min_depth: 0, max_depth: 5.5 }, 'max depth', '5.5'],
      ['a negative depth', { min_depth: -10, max_depth: 5 }, 'min depth', '-10'],
      ['a depth past the 5000cm ceiling', { min_depth: 0, max_depth: 50000 }, 'max depth', '50000'],
    ])('RL_INVALID_DEPTH when a band declares %s', async (_label, depths, field, value) => {
      const { dataset, file } = await setUpRasterLoad(uniqueName('bad-depth'), slug => ({
        '1': { ...bandEntry(slug, 0, 5), ...depths },
        '2': bandEntry(slug, 5, 15),
      }));

      await expect(processRasterLoad(getJob(dataset.slug))).rejects.toMatchObject({
        name: 'JobError',
        code: 'RL_INVALID_DEPTH',
        params: { band: '1', field, value, limit: '5000' },
      });

      // Checked with the band numbers, before the first ingest writes anything — so the valid
      // band 2 must not have been loaded either.
      expect(await getLayers(file.id)).toHaveLength(0);
    });

    it('RL_INVALID_DEPTH_RANGE when a band declares a min depth that is not below its max', async () => {
      const { dataset, file } = await setUpRasterLoad(uniqueName('bad-depth-range'), slug => ({
        '1': { ...bandEntry(slug, 30, 10) },
      }));

      await expect(processRasterLoad(getJob(dataset.slug))).rejects.toMatchObject({
        name: 'JobError',
        code: 'RL_INVALID_DEPTH_RANGE',
        params: { band: '1', min_depth: '30', max_depth: '10' },
      });

      expect(await getLayers(file.id)).toHaveLength(0);
    });

    // The surface, the ceiling itself, and a band that declares no depth at all: the columns are
    // nullable, and requiring a depth here would fail datasets that have always loaded without one.
    it('accepts a depth of zero, the ceiling itself, and no depth at all', async () => {
      const { dataset, file } = await setUpRasterLoad(uniqueName('good-depth'), slug => ({
        '1': { ...bandEntry(slug, 0, 5000) },
        '2': { property_id: slug, conversion_id: null, min_depth: null, max_depth: null },
      }));

      await processRasterLoad(getJob(dataset.slug));

      const layers = await getLayers(file.id);
      expect(layers.map(layer => [layer.min_depth, layer.max_depth])).toEqual([
        [0, 5000],
        [null, null],
      ]);
    });

    it('keeps a never-loaded dataset PENDING and leaves the file pending when a load fails', async () => {
      const { dataset, file } = await setUpRasterLoad(uniqueName('failure-status'), () => null);

      await expect(processRasterLoad(getJob(dataset.slug))).rejects.toThrow();

      const dataSource = await getDataSource();
      const reloaded = await dataSource.getRepository(DatasetEntity).findOneByOrFail({ id: dataset.id });
      expect(reloaded.status).toBe(IngestionStatus.PENDING);
      const reloadedFile = await dataSource.getRepository(FileEntity).findOneByOrFail({ id: file.id });
      expect(reloadedFile.status).toBe(IngestionStatus.PENDING);
    });

    it('puts a file back to PENDING when the load fails after marking it LOADED, so the retry finds it', async () => {
      const { dataset, file } = await setUpRasterLoad(uniqueName('rollup-failure'), slug => ({ '1': bandEntry(slug, 0, 5) }));
      // File status is written before the rollup, so this is the latest a load can fail.
      const rollup = jest
        .spyOn(UpdateDatasetMetadataModule, 'updateRasterDatasetMetadata')
        .mockRejectedValueOnce(new Error('rollup exploded'));

      try {
        await expect(processRasterLoad(getJob(dataset.slug))).rejects.toThrow('rollup exploded');
      } finally {
        rollup.mockRestore();
      }

      const dataSource = await getDataSource();
      expect((await dataSource.getRepository(FileEntity).findOneByOrFail({ id: file.id })).status).toBe(IngestionStatus.PENDING);

      await processRasterLoad(getJob(dataset.slug));

      expect((await getLayers(file.id)).map(layer => layer.band)).toEqual([1]);
      const reloaded = await dataSource.getRepository(DatasetEntity).findOneByOrFail({ id: dataset.id });
      expect(reloaded.status).toBe(IngestionStatus.LOADED);
      expect(reloaded.n_raster_layers).toBe(1);
    });
  });

  describe('loading into a loaded dataset', () => {
    const getFile = async (fileId: string): Promise<FileEntity> => {
      const dataSource = await getDataSource();
      return dataSource.getRepository(FileEntity).findOneByOrFail({ id: fileId });
    };
    const getDataset = async (datasetId: string): Promise<DatasetEntity> => {
      const dataSource = await getDataSource();
      return dataSource.getRepository(DatasetEntity).findOneByOrFail({ id: datasetId });
    };

    it('ingests only the new file, leaving the layers of a loaded one untouched', async () => {
      const { dataset, file, property } = await setUpRasterLoad(uniqueName('add-file'), slug => ({ '1': bandEntry(slug, 0, 5) }));
      await processRasterLoad(getJob(dataset.slug));
      const [before] = await getLayers(file.id);

      const added = await addRasterFile(dataset.id, EPSG3857_FILE, { '2': bandEntry(property.slug, 5, 15) });
      const ingest = jest.spyOn(RasterIngestModule, 'ingestRaster');
      try {
        await processRasterLoad(getJob(dataset.slug));
        expect(ingest.mock.calls.map(([opts]) => opts.fileId)).toEqual([added.id]);
      } finally {
        ingest.mockRestore();
      }

      const [after] = await getLayers(file.id);
      expect(after!.id).toBe(before!.id);
      expect(after!.updated_at).toEqual(before!.updated_at);
      expect((await getLayers(added.id)).map(layer => layer.band)).toEqual([2]);
      expect((await getDataset(dataset.id)).n_raster_layers).toBe(2);
    });

    it('RL_DATASET_PUBLISHED for a PUBLISHED dataset with a file to load, writing nothing', async () => {
      const { dataset, file } = await setUpRasterLoad(uniqueName('published'), slug => ({ '1': bandEntry(slug, 0, 5) }), {
        status: IngestionStatus.PUBLISHED,
      });

      await expect(processRasterLoad(getJob(dataset.slug))).rejects.toMatchObject({ name: 'JobError', code: 'RL_DATASET_PUBLISHED' });

      expect(await getLayers(file.id)).toHaveLength(0);
      expect((await getFile(file.id)).status).toBe(IngestionStatus.PENDING);
      expect((await getDataset(dataset.id)).status).toBe(IngestionStatus.PUBLISHED);
    });

    it.each([
      ['a mapping that names no band', () => ({})],
      ['no mapping at all', () => null],
    ])('only removes layers on a PUBLISHED dataset whose pending file has %s, which a load skips', async (_case, buildMapping) => {
      const { dataset, file } = await setUpRasterLoad(uniqueName('published-skipped'), buildMapping, {
        status: IngestionStatus.PUBLISHED,
      });

      await processRasterLoad(getJob(dataset.slug));

      expect(await getLayers(file.id)).toHaveLength(0);
      expect((await getFile(file.id)).status).toBe(IngestionStatus.PENDING);
      expect((await getDataset(dataset.id)).status).toBe(IngestionStatus.PUBLISHED);
    });

    it('sets data_updated_at on a PUBLISHED dataset when it removes layers, and not when it removes none', async () => {
      const { dataset, file } = await setUpRasterLoad(uniqueName('published-removal'), slug => ({ '1': bandEntry(slug, 0, 5) }));
      await processRasterLoad(getJob(dataset.slug));
      const dataSource = await getDataSource();
      await dataSource.query(`UPDATE datasets SET status = 'PUBLISHED', data_updated_at = NULL WHERE id = $1`, [dataset.id]);

      await processRasterLoad(getJob(dataset.slug));
      expect((await getDataset(dataset.id)).data_updated_at).toBeNull();

      await dataSource.query(`UPDATE files SET deleted_at = now() WHERE id = $1`, [file.id]);
      await processRasterLoad(getJob(dataset.slug));

      expect(await getLayers(file.id)).toHaveLength(0);
      const after = await getDataset(dataset.id);
      expect(after.status).toBe(IngestionStatus.PUBLISHED);
      expect(after.data_updated_at).toBeInstanceOf(Date);
    });

    it('marks its job when it has a file to load, and not when it only removes layers', async () => {
      const mark = jest.spyOn(PgBossModule, 'markLoadsFiles').mockResolvedValue();
      const { dataset, file } = await setUpRasterLoad(uniqueName('marks-job'), slug => ({ '1': bandEntry(slug, 0, 5) }));
      try {
        await processRasterLoad(getJob(dataset.slug));
        expect(mark.mock.calls).toEqual([[JOB_ID]]);

        await (await getDataSource()).query(`UPDATE files SET deleted_at = now() WHERE id = $1`, [file.id]);
        await processRasterLoad(getJob(dataset.slug));
        expect(await getLayers(file.id)).toHaveLength(0);
        expect(mark).toHaveBeenCalledTimes(1);
      } finally {
        mark.mockRestore();
      }
    });

    it('never makes a LOADED dataset ONGOING while it loads', async () => {
      const { dataset, property } = await setUpRasterLoad(uniqueName('loaded-visible'), slug => ({ '1': bandEntry(slug, 0, 5) }));
      await processRasterLoad(getJob(dataset.slug));
      expect((await getDataset(dataset.id)).status).toBe(IngestionStatus.LOADED);

      await addRasterFile(dataset.id, EPSG3857_FILE, { '2': bandEntry(property.slug, 5, 15) });
      const statusesWhileIngesting: string[] = [];
      const spy = jest.spyOn(PgBossModule, 'progressReporter').mockImplementation(() => async (_percentage, description) => {
        if (description.includes('Ingesting band')) {
          statusesWhileIngesting.push((await getDataset(dataset.id)).status);
        }
      });

      try {
        await processRasterLoad(getJob(dataset.slug));
      } finally {
        spy.mockRestore();
      }

      expect(statusesWhileIngesting.length).toBeGreaterThan(0);
      expect(statusesWhileIngesting.every(status => status === IngestionStatus.LOADED)).toBe(true);
      expect((await getDataset(dataset.id)).status).toBe(IngestionStatus.LOADED);
    });

    it('on failure, removes the layers of the new file and leaves a loaded dataset LOADED with the rest', async () => {
      const {
        dataset,
        file: loaded,
        property,
      } = await setUpRasterLoad(uniqueName('add-failure'), slug => ({ '1': bandEntry(slug, 0, 5) }));
      await processRasterLoad(getJob(dataset.slug));
      const [before] = await getLayers(loaded.id);

      const added = await addRasterFile(dataset.id, EPSG3857_FILE, { '2': bandEntry(property.slug, 5, 15) });
      // Fails after the new file's layers were written.
      const sync = jest.spyOn(LoadLayerAssetsModule, 'syncRasterLayerAssets').mockRejectedValueOnce(new Error('sync exploded'));
      try {
        await expect(processRasterLoad(getJob(dataset.slug))).rejects.toThrow('sync exploded');
      } finally {
        sync.mockRestore();
      }

      expect(await getLayers(added.id)).toHaveLength(0);
      expect((await getFile(added.id)).status).toBe(IngestionStatus.PENDING);
      // The loaded file was never touched: it keeps its layer.
      const [after] = await getLayers(loaded.id);
      expect(after!.id).toBe(before!.id);
      expect((await getFile(loaded.id)).status).toBe(IngestionStatus.LOADED);
      const reloaded = await getDataset(dataset.id);
      expect(reloaded.status).toBe(IngestionStatus.LOADED);
      expect(reloaded.n_raster_layers).toBe(1);

      // The retry ingests the new file from scratch.
      await processRasterLoad(getJob(dataset.slug));
      expect((await getLayers(added.id)).map(layer => layer.band)).toEqual([2]);
      expect((await getDataset(dataset.id)).n_raster_layers).toBe(2);
    });

    it('never ingests a loaded file again, even when a new one fails', async () => {
      const {
        dataset,
        file: loaded,
        property,
      } = await setUpRasterLoad(uniqueName('loaded-skipped'), slug => ({ '1': bandEntry(slug, 0, 5) }));
      await processRasterLoad(getJob(dataset.slug));

      await addRasterFile(dataset.id, EPSG3857_FILE, { '2': bandEntry(property.slug, 5, 15) });
      const ingest = jest.spyOn(RasterIngestModule, 'ingestRaster').mockRejectedValueOnce(new Error('ingest exploded'));
      try {
        await expect(processRasterLoad(getJob(dataset.slug))).rejects.toThrow('ingest exploded');
        expect(ingest.mock.calls.map(([opts]) => opts.fileId)).not.toContain(loaded.id);
      } finally {
        ingest.mockRestore();
      }

      expect((await getLayers(loaded.id)).map(layer => [layer.min_depth, layer.max_depth])).toEqual([[0, 5]]);
      expect((await getFile(loaded.id)).status).toBe(IngestionStatus.LOADED);
      expect((await getDataset(dataset.id)).status).toBe(IngestionStatus.LOADED);
    });
  });
});
