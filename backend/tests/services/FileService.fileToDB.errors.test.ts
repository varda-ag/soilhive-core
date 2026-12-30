import { describe, it, expect, jest, beforeEach, afterEach } from '@jest/globals';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import FileService from '../../src/services/FileService';
import { GdalCLI } from '../../src/utils/GdalCLI';
import { ErrorResponse } from '../../src/utils/error';
import { log } from '../../src/utils/logger';
import { StatusCodes } from 'http-status-codes';
import FileEntity from '../../src/entities/File';
import { FileMetadata } from '../../src/interfaces/File';
import { DetectableFields } from '../../src/types/DataMapping';
import { IngestionStatus } from '../../src/types/data';

jest.mock('../../src/utils/db-credentials', () => ({
  getDBPassword: jest.fn().mockResolvedValue('test-password' as never),
}));

const BASE_METADATA: FileMetadata = {
  is_raster: false,
  layer_name: 'test_layer',
  field_names: ['col1', 'col2'],
  detected_fields: {} as any,
  detected_mapping: {} as any,
  geometry_detected: true,
  geom_column: 'geometry',
  driver: 'GPKG',
};

const makeFileEntity = (metaOverrides: Partial<FileMetadata> = {}): FileEntity =>
  ({
    id: 'file-id',
    slug: 'file-slug',
    file_path: 'test/path.gpkg',
    metadata: { ...BASE_METADATA, ...metaOverrides },
  }) as FileEntity;

// mapping === null mirrors no dataset_file_mapping row (or one with no data_mapping) linked to
// the file — fileToDB must throw FTD_MISSING_COLUMN_MAPPING rather than fall back to field_names.
const makeEntityManagerWithMapping = (mapping: Record<string, unknown> | null) =>
  ({
    getRepository: jest.fn().mockReturnValue({
      update: jest.fn().mockResolvedValue({} as never),
      findOne: jest.fn().mockResolvedValue((mapping === null ? null : { data_mapping: { data_mapping: mapping } }) as never),
    }),
    query: jest.fn().mockResolvedValue([] as never),
  }) as any;

// The default for tests that aren't exercising mapping-related behaviour: a plain mapping
// covering BASE_METADATA's field_names, with no depth/geometry fields.
const makeEntityManager = () => makeEntityManagerWithMapping({ col1: 'mapped_col1', col2: 'mapped_col2' });

const makeEntityManagerWithDepthMapping = (depthColName: string) =>
  makeEntityManagerWithMapping({ [depthColName]: DetectableFields.DEPTH });

describe('FileService.fileToDB — CRS', () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('reads the CRS after marking the file ONGOING, so a change made just before is not lost', async () => {
    const fileService = new FileService();
    const entityManager = makeEntityManager();
    const { update } = entityManager.getRepository();
    jest
      .spyOn(fileService, 'getFile')
      .mockImplementation(async () => makeFileEntity({ epsg: update.mock.calls.length === 0 ? 32632 : 32633 }));
    jest.spyOn(FileService, 'getMainFilePath').mockResolvedValue({ mainFilePath: '/tmp/test.gpkg', tempZipExtractPath: null });
    const ogr2ogr = jest.spyOn(GdalCLI, 'ogr2ogr').mockResolvedValue(undefined as any);

    await fileService.fileToDB({ entityManager, entitlements: {} }, 'file-id');

    expect(ogr2ogr.mock.calls[0]!.flat()).toEqual(expect.arrayContaining(['-s_srs', 'EPSG:32633']));
  });
});

describe('FileService.fileToDB — removed records', () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  // The preview saves the key even with no record removed
  it.each([[[]], [[3, 7]]])('processes a file again when its mapping has drop_records %j', async dropRecords => {
    const fileService = new FileService();
    const entityManager = makeEntityManagerWithMapping({ col1: 'mapped_col1', col2: 'mapped_col2', drop_records: dropRecords });
    jest.spyOn(fileService, 'getFile').mockResolvedValue(makeFileEntity());
    jest.spyOn(FileService, 'getMainFilePath').mockResolvedValue({ mainFilePath: '/tmp/test.gpkg', tempZipExtractPath: null });
    const ogr2ogr = jest.spyOn(GdalCLI, 'ogr2ogr').mockResolvedValue(undefined as any);

    await fileService.fileToDB({ entityManager, entitlements: {} }, 'file-id');

    const args = ogr2ogr.mock.calls[0]!.flat() as string[];
    const sql = args[args.indexOf('-sql') + 1];
    expect(sql).toContain('"col1"');
    expect(sql).toContain('"col2"');
    expect(sql).not.toContain('drop_records');
  });
});

describe('FileService.fileToDB — JobError surfacing', () => {
  let fileService: FileService;

  beforeEach(() => {
    fileService = new FileService();
    jest.clearAllMocks();
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('E04 — FTD_MISSING_LAYER_NAME when layer_name is absent from metadata', async () => {
    jest.spyOn(fileService, 'getFile').mockResolvedValue(makeFileEntity({ layer_name: undefined }));

    await expect(fileService.fileToDB({ entityManager: makeEntityManager(), entitlements: {} }, 'file-id')).rejects.toMatchObject({
      name: 'JobError',
      code: 'FTD_MISSING_LAYER_NAME',
    });
  });

  it('E06 — FTD_RASTER_NOT_SUPPORTED when metadata.is_raster is true', async () => {
    jest.spyOn(fileService, 'getFile').mockResolvedValue({
      id: 'file-id',
      slug: 'file-slug',
      file_path: 'test/path.tif',
      metadata: { is_raster: true, size: [10, 10], band_count: 1, raster_bands: [] },
    } as unknown as FileEntity);

    await expect(fileService.fileToDB({ entityManager: makeEntityManager(), entitlements: {} }, 'file-id')).rejects.toMatchObject({
      name: 'JobError',
      code: 'FTD_RASTER_NOT_SUPPORTED',
    });
  });

  it('FTD_FILE_ALREADY_LOADED for a loaded file, leaving it LOADED', async () => {
    jest.spyOn(fileService, 'getFile').mockResolvedValue({ ...makeFileEntity(), status: IngestionStatus.LOADED } as FileEntity);
    const entityManager = makeEntityManager();

    await expect(fileService.fileToDB({ entityManager, entitlements: {} }, 'file-id')).rejects.toMatchObject({
      name: 'JobError',
      code: 'FTD_FILE_ALREADY_LOADED',
    });
    // Refused before the file is set ONGOING, so its status is never written
    expect(entityManager.getRepository().update).not.toHaveBeenCalled();
  });

  it('E03 — FTD_NO_DATA_COLUMNS when the mapping names no non-geometry columns', async () => {
    jest.spyOn(fileService, 'getFile').mockResolvedValue(makeFileEntity({ field_names: [] }));
    jest.spyOn(fileService as any, 'extractGeomFieldsFromMapping').mockResolvedValue({
      geomField: null,
      latField: null,
      lonField: null,
    });

    await expect(
      fileService.fileToDB({ entityManager: makeEntityManagerWithMapping({}), entitlements: {} }, 'file-id'),
    ).rejects.toMatchObject({
      name: 'JobError',
      code: 'FTD_NO_DATA_COLUMNS',
    });
  });

  it('FTD_MISSING_COLUMN_MAPPING when no dataset_file_mapping links the file', async () => {
    jest.spyOn(fileService, 'getFile').mockResolvedValue(makeFileEntity());

    await expect(
      fileService.fileToDB({ entityManager: makeEntityManagerWithMapping(null), entitlements: {} }, 'file-id'),
    ).rejects.toMatchObject({
      name: 'JobError',
      code: 'FTD_MISSING_COLUMN_MAPPING',
    });
  });

  it('E01 — FTD_FILE_NOT_FOUND when storage returns 404', async () => {
    jest.spyOn(fileService, 'getFile').mockResolvedValue(makeFileEntity());
    jest.spyOn(fileService as any, 'extractGeomFieldsFromMapping').mockResolvedValue({
      geomField: null,
      latField: null,
      lonField: null,
    });
    jest.spyOn(FileService, 'getMainFilePath').mockRejectedValue(new ErrorResponse('Not found', StatusCodes.NOT_FOUND));

    await expect(fileService.fileToDB({ entityManager: makeEntityManager(), entitlements: {} }, 'file-id')).rejects.toMatchObject({
      name: 'JobError',
      code: 'FTD_FILE_NOT_FOUND',
    });
  });

  it('E02 — FTD_GDAL_PARSE_ERROR when ogr2ogr exits with non-zero code', async () => {
    jest.spyOn(fileService, 'getFile').mockResolvedValue(makeFileEntity());
    jest.spyOn(fileService as any, 'extractGeomFieldsFromMapping').mockResolvedValue({
      geomField: null,
      latField: null,
      lonField: null,
    });
    jest.spyOn(FileService, 'getMainFilePath').mockResolvedValue({
      mainFilePath: '/tmp/test.gpkg',
      tempZipExtractPath: null,
    });
    jest.spyOn(GdalCLI, 'ogr2ogr').mockRejectedValue(new Error('ogr2ogr failed (exit 1): unsupported file format'));

    await expect(fileService.fileToDB({ entityManager: makeEntityManager(), entitlements: {} }, 'file-id')).rejects.toMatchObject({
      name: 'JobError',
      code: 'FTD_GDAL_PARSE_ERROR',
    });
  });

  it('E05 — FTD_INVALID_DEPTH_RANGE when depth column has no valid X-Y format rows', async () => {
    jest.spyOn(fileService, 'getFile').mockResolvedValue(makeFileEntity({ field_names: ['depth_col'] }));
    jest.spyOn(fileService as any, 'extractGeomFieldsFromMapping').mockResolvedValue({ geomField: null, latField: null, lonField: null });
    jest.spyOn(FileService, 'getMainFilePath').mockResolvedValue({ mainFilePath: '/tmp/test.gpkg', tempZipExtractPath: null });
    jest.spyOn(GdalCLI, 'ogr2ogr').mockResolvedValue(undefined as any);
    jest.spyOn(fileService as any, 'getValidDepthRangeCount').mockResolvedValue(0);

    await expect(
      fileService.fileToDB({ entityManager: makeEntityManagerWithDepthMapping('depth_col'), entitlements: {} }, 'file-id'),
    ).rejects.toMatchObject({ name: 'JobError', code: 'FTD_INVALID_DEPTH_RANGE', params: { column: 'depth_col' } });
  });

  it('proceeds past depth check when at least one valid X-Y format depth row exists', async () => {
    jest.spyOn(fileService, 'getFile').mockResolvedValue(makeFileEntity({ field_names: ['depth_col'] }));
    jest.spyOn(fileService as any, 'extractGeomFieldsFromMapping').mockResolvedValue({ geomField: null, latField: null, lonField: null });
    jest.spyOn(FileService, 'getMainFilePath').mockResolvedValue({ mainFilePath: '/tmp/test.gpkg', tempZipExtractPath: null });
    jest.spyOn(GdalCLI, 'ogr2ogr').mockResolvedValue(undefined as any);
    jest.spyOn(fileService as any, 'getValidDepthRangeCount').mockResolvedValue(3);

    await expect(
      fileService.fileToDB({ entityManager: makeEntityManagerWithDepthMapping('depth_col'), entitlements: {} }, 'file-id'),
    ).resolves.toBeUndefined();
  });

  it('skips depth range check entirely when no field is mapped to depth', async () => {
    jest.spyOn(fileService, 'getFile').mockResolvedValue(makeFileEntity());
    jest.spyOn(fileService as any, 'extractGeomFieldsFromMapping').mockResolvedValue({ geomField: null, latField: null, lonField: null });
    jest.spyOn(FileService, 'getMainFilePath').mockResolvedValue({ mainFilePath: '/tmp/test.gpkg', tempZipExtractPath: null });
    jest.spyOn(GdalCLI, 'ogr2ogr').mockResolvedValue(undefined as any);
    const depthSpy = jest.spyOn(fileService as any, 'getValidDepthRangeCount');

    await fileService.fileToDB({ entityManager: makeEntityManager(), entitlements: {} }, 'file-id');

    expect(depthSpy).not.toHaveBeenCalled();
  });
});

describe('FileService.runOgr2ogr', () => {
  const { POSTGRES_PASSWORD } = process.env;

  afterEach(() => {
    process.env.POSTGRES_PASSWORD = POSTGRES_PASSWORD;
    jest.restoreAllMocks();
  });

  it('keeps a password with spaces out of the arguments, the log and the error of a failed load', async () => {
    const words = ['made-up', 'two-part', 'secret-tail'];
    process.env.POSTGRES_PASSWORD = words.join(' ');
    const ogr2ogr = jest.spyOn(GdalCLI, 'ogr2ogr');
    const logs = (['info', 'warn', 'error'] as const).map(level => jest.spyOn(log, level).mockImplementation(() => undefined));
    const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'spaced-password-'));
    const source = path.join(folder, 'in.csv');
    fs.writeFileSync(source, 'a,b\n1,2\n');

    try {
      // Runs the real ogr2ogr: the password reaches the test database whole, which refuses it
      const error = await (FileService as any).runOgr2ogr(['-f', 'PostgreSQL'], source, 'FTD_GDAL_PARSE_ERROR').catch((e: unknown) => e);

      const lines = logs.flatMap(spy => spy.mock.calls);
      expect(lines.map(([message]) => message)).toEqual(['Starting ogr2ogr', 'GDAL command failed', 'ogr2ogr failed']);
      const written = JSON.stringify([ogr2ogr.mock.calls[0]![0], lines, error.detail]);
      expect(words.filter(word => written.includes(word))).toEqual([]);
      expect(error).toMatchObject({ code: 'FTD_GDAL_PARSE_ERROR', detail: expect.stringContaining('password authentication failed') });
    } finally {
      fs.rmSync(folder, { recursive: true, force: true });
    }
  });
});
