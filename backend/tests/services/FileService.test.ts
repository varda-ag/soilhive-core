import { describe, it, expect, beforeAll, beforeEach } from '@jest/globals';
import fs from 'fs';
import path from 'path';
import { execFileSync } from 'child_process';
import FileService from '../../src/services/FileService';
import { Georeference, RasterFileMetadata, VectorFileMetadata } from '../../src/interfaces/File';
import { getTableColumns } from '../helper';
import { getRawTableName, sanitizeField } from '../../src/utils/utils';
import { DetectableFields } from '../../src/types/DataMapping';
import { getDataSource, getEntityManager } from '../../src/utils/data-source';
import {
  addDataset,
  addDataMapping,
  addDatasetFileMapping,
  addSoilProperty,
  addCategory,
  addFile,
  linkMapping,
} from '../../src/utils/mock';
import { RequestData } from '../../src/interfaces/RequestData';
import { Token } from '../../src/interfaces/Token';
import { EntityManager } from 'typeorm';
import FileEntity from '../../src/entities/File';
import { GISDataType, IngestionStatus } from '../../src/types/data';
import { writableAssets } from '../assets';
import { MappingSlugs } from '../../src/data-layer/MappingSlugs';
import SoilPropertyEntity from '../../src/entities/SoilProperty';

// Use absolute path from package root
const vectorFilesPassPath = writableAssets('vector_files/pass');
const vectorFilesFailPath = writableAssets('vector_files/fail');
const rasterFilesPath = writableAssets('raster');

const expectCornersCloseTo = (actual: number[][], expected: number[][], digits = 5) => {
  expect(actual).toHaveLength(expected.length);
  expected.forEach(([x, y], i) => {
    expect(actual[i]![0]).toBeCloseTo(x!, digits);
    expect(actual[i]![1]).toBeCloseTo(y!, digits);
  });
};

const mockToken: Token = {
  sub: 'test-user-id',
  email: 'test@example.com',
  scope: 'user',
  raw: 'mock-token',
  isSuperAdmin: false,
  isDataAdmin: false,
  isInternalRequest: false,
};

describe('FileService', () => {
  let fileService: FileService;
  let entityManager: EntityManager;
  let requestData: RequestData;

  beforeAll(async () => {
    fileService = new FileService();
    entityManager = await getEntityManager();
    requestData = { entityManager, token: mockToken, entitlements: {} };
  });

  const setLocalStorageRootFolder = (rootFolder: string) => {
    process.env.LOCAL_STORAGE_ROOT_FOLDER = rootFolder;
  };

  describe('getUploadStorageEngine - path resolver', () => {
    const storage = FileService.getUploadStorageEngine();
    it('builds expected path from req.customData.uploadedFileInfo for normal upload', async () => {
      const req: any = {
        path: '/files',
      };
      const date = new Date();
      const file: any = { originalname: '../  test file path.gpkg' };
      const path = await (storage as any).destinationResolver('handle', req, file);
      const year = date.getUTCFullYear();
      const month = (date.getUTCMonth() + 1).toString().padStart(2, '0');

      expect(path.startsWith(`${year}/${month}/`)).toBeTruthy();
      expect(path.endsWith('_test_file_path.gpkg')).toBeTruthy();
    });
  });

  describe('postFile', () => {
    it('should create a new file record when the name is unique', async () => {
      setLocalStorageRootFolder(vectorFilesPassPath);

      const file = {
        name: 'sample_point.geojson',
        file_path: 'sample_point.geojson',
      };

      const result = await fileService.createFile(requestData, file);

      expect(result).toBeDefined();
      expect(result.id).toBeDefined();
      expect(result.name).toEqual(file.name);
    });
  });

  describe('extractMetadata and fileToDB - valid file sample_point GeoJSON file', () => {
    const fileKey = 'sample_point.geojson';
    let fileEntity: FileEntity;
    let requestData: RequestData;

    beforeEach(async () => {
      setLocalStorageRootFolder(vectorFilesPassPath);

      const file = {
        name: fileKey,
        file_path: fileKey,
      };
      requestData = { entityManager, token: mockToken, entitlements: {} };
      fileEntity = await fileService.createFile(requestData, file);
    });

    it('should extract metadata from sample_point GeoJSON file', async () => {
      expect(fileEntity).toBeDefined();
      expect(fileEntity.metadata).toBeDefined();
      const metadata = fileEntity.metadata as VectorFileMetadata;
      expect(metadata.field_names).toBeDefined();
      expect(Array.isArray(metadata.field_names)).toBe(true);
      expect(metadata.field_names).toContain('metadata');
      expect(metadata.field_names).toContain('rawParameters');
      expect(metadata.detected_fields).toBeDefined();
      expect(metadata.epsg).toBe(4326);
      expect(metadata.geometry_detected).toBeTruthy();
    });

    it('should store the corners of the extent as its georeference', () => {
      const metadata = fileEntity.metadata as VectorFileMetadata;
      const corners = [
        [37.6871, -0.637193],
        [39.7114, -0.637193],
        [39.7114, -3.79168],
        [37.6871, -3.79168],
      ];
      expect(metadata.crs_source).toBe('inferred');
      expectCornersCloseTo(metadata.georeference!, corners, 4);
      expectCornersCloseTo(metadata.georeference_wgs84!, corners, 4);
    });

    it('should load to DB sample_point GeoJSON file', async () => {
      const fileId = fileEntity.slug;
      const metadata = fileEntity.metadata as VectorFileMetadata;
      await linkMapping(fileEntity, Object.fromEntries(metadata.field_names.map(f => [f, {}])));

      await fileService.fileToDB(requestData, fileId);
      const tableName = getRawTableName(fileEntity.id);
      const tableColumns = await getTableColumns(tableName);
      expect(fileEntity.metadata).toBeDefined();
      const originalGeomFields = [
        metadata.detected_fields[DetectableFields.GEOMETRY],
        metadata.detected_fields[DetectableFields.LONGITUDE],
        metadata.detected_fields[DetectableFields.LATITUDE],
      ];
      expect(
        metadata.field_names
          .filter(item => !originalGeomFields.includes(item))
          .map(field => sanitizeField(field))
          .sort(),
      ).toEqual(
        tableColumns
          .filter(({ column_name }) => !['record_id', 'geometry'].includes(column_name))
          .map(item => item.column_name)
          .sort(),
      );
      if (metadata.geometry_detected) {
        expect(tableColumns.map(item => item.column_name)).toContain('geometry');
      }
      expect(tableColumns.map(item => item.column_name)).toContain('record_id');

      const reloaded = await entityManager.findOne(FileEntity, { where: { id: fileEntity.id } });
      expect(reloaded?.status).toBe(IngestionStatus.STAGED);
    });
  });

  describe('extractMetadata and fileToDB - area GeoJSON file', () => {
    const fileKey = 'valid_area_in_spain.geojson';
    let metadata: VectorFileMetadata;
    let requestData: RequestData;
    let fileEntity: FileEntity;

    beforeEach(async () => {
      setLocalStorageRootFolder(vectorFilesPassPath);
      requestData = { entityManager, token: mockToken, entitlements: {} };
      fileEntity = await fileService.createFile(requestData, { name: fileKey, file_path: fileKey });
      metadata = fileEntity.metadata as VectorFileMetadata;
    });

    it('should extract metadata from area GeoJSON file', async () => {
      expect(metadata).toBeDefined();
      expect(metadata.field_names).toBeDefined();
      expect(Array.isArray(metadata.field_names)).toBe(true);
      expect(metadata.geometry_detected).toBeTruthy();
    });

    it('should detect CRS when available', async () => {
      expect(metadata.epsg).toBe(4326);
    });

    it('should fail to load to DB only area GeoJSON file', async () => {
      const fileId = fileEntity.slug;
      await linkMapping(fileEntity, {});
      await expect(fileService.fileToDB(requestData, fileId)).rejects.toMatchObject({ name: 'JobError', code: 'FTD_NO_DATA_COLUMNS' });
    });
  });

  describe('extractMetadata and fileToDB - another area GeoJSON file', () => {
    const fileKey = '211.geojson';
    let metadata: VectorFileMetadata;
    let requestData: RequestData;
    let fileEntity: FileEntity;

    beforeEach(async () => {
      setLocalStorageRootFolder(vectorFilesPassPath);
      requestData = { entityManager, token: mockToken, entitlements: {} };
      metadata = (await fileService.extractMetadata(requestData, fileKey)) as VectorFileMetadata;
      fileEntity = await fileService.createFile(requestData, { name: fileKey, file_path: fileKey });
    });

    it('should extract metadata from another GeoJSON file', async () => {
      expect(metadata).toBeDefined();
      expect(metadata.field_names).toBeDefined();
      expect(Array.isArray(metadata.field_names)).toBe(true);
      expect(metadata.geometry_detected).toBeTruthy();
    });

    it('should fail to load to DB only area GeoJSON file', async () => {
      const fileId = fileEntity.slug;
      await linkMapping(fileEntity, {});
      await expect(fileService.fileToDB(requestData, fileId)).rejects.toMatchObject({ name: 'JobError', code: 'FTD_NO_DATA_COLUMNS' });
    });
  });

  describe('extractMetadata and fileToDB - special characters in fields file', () => {
    const fileKey = 'special_characters_fields.csv';
    let metadata: VectorFileMetadata;
    let requestData: RequestData;
    let fileEntity: FileEntity;

    beforeEach(async () => {
      setLocalStorageRootFolder(vectorFilesPassPath);
      requestData = { entityManager, token: mockToken, entitlements: {} };
      metadata = (await fileService.extractMetadata(requestData, fileKey)) as VectorFileMetadata;
      fileEntity = await fileService.createFile(requestData, { name: fileKey, file_path: fileKey });
    });

    it('should extract metadata fields even with special characters', async () => {
      expect(metadata).toBeDefined();
      expect(metadata.field_names).toBeDefined();
      expect(Array.isArray(metadata.field_names)).toBe(true);
      // GEOM_POSSIBLE_NAMES=* makes GDAL detect the WKT column as native geometry
      expect(metadata.geometry_detected).toBeTruthy();
      expect(metadata.detected_fields).toBeDefined();

      // Check detected_fields structure
      expect(metadata.detected_fields).toHaveProperty(DetectableFields.GEOMETRY);
      expect(metadata.detected_fields[DetectableFields.GEOMETRY]).toBe('geom WKT');
      expect(metadata.detected_fields).toHaveProperty(DetectableFields.LICENSE);
      expect(metadata.detected_fields[DetectableFields.LICENSE]).toBeDefined();
      expect(metadata.detected_fields).toHaveProperty(DetectableFields.SAMPLING_DATE);
      expect(metadata.detected_fields[DetectableFields.SAMPLING_DATE]).toBeDefined();
      expect(metadata).not.toHaveProperty('epsg');
    });
    it('should create table in DB with column names as sanitized field_names', async () => {
      const fileId = fileEntity.slug;
      await linkMapping(fileEntity, Object.fromEntries(metadata.field_names.map(f => [f, {}])));
      await fileService.fileToDB(requestData, fileId);
      const tableName = getRawTableName(fileEntity.id);
      const tableColumns = await getTableColumns(tableName);
      const originalGeomFields = [
        metadata.detected_fields[DetectableFields.GEOMETRY],
        metadata.detected_fields[DetectableFields.LONGITUDE],
        metadata.detected_fields[DetectableFields.LATITUDE],
      ];
      expect(
        metadata.field_names
          .filter(item => !originalGeomFields.includes(item))
          .map(field => sanitizeField(field))
          .sort(),
      ).toEqual(
        tableColumns
          .filter(({ column_name }) => !['record_id', 'geometry'].includes(column_name))
          .map(item => item.column_name.replace('-', '_').replace(/[^a-z0-9_]/g, ''))
          .sort(),
      );
      expect(tableColumns.map(item => item.column_name)).toContain('geometry');
      expect(tableColumns.map(item => item.column_name)).toContain('record_id');
    });
  });

  describe('extractMetadata and fileToDB - multi-layer GPKG file', () => {
    const fileKey = 'example.gpkg';
    let metadata: VectorFileMetadata;
    let requestData: RequestData;
    let fileEntity: FileEntity;

    beforeEach(async () => {
      setLocalStorageRootFolder(vectorFilesPassPath);
      requestData = { entityManager, token: mockToken, entitlements: {} };
      metadata = (await fileService.extractMetadata(requestData, fileKey)) as VectorFileMetadata;
      fileEntity = await fileService.createFile(requestData, { name: fileKey, file_path: fileKey });
    });

    it('should detect geometry field from multi-layer vector files', async () => {
      expect(metadata).toBeDefined();
      expect(metadata.field_names).toBeDefined();
      expect(Array.isArray(metadata.field_names)).toBe(true);
      expect(metadata.geometry_detected).toBeTruthy();
    });

    it('should load to DB same layer as detected in metadata', async () => {
      const fileId = fileEntity.slug;
      await linkMapping(fileEntity, Object.fromEntries(metadata.field_names.map(f => [f, {}])));
      await fileService.fileToDB(requestData, fileId);
      const tableName = getRawTableName(fileEntity.id);
      const tableColumns = await getTableColumns(tableName);
      const originalGeomFields = [
        metadata.detected_fields[DetectableFields.GEOMETRY],
        metadata.detected_fields[DetectableFields.LONGITUDE],
        metadata.detected_fields[DetectableFields.LATITUDE],
      ];
      expect(
        metadata.field_names
          .filter(item => !originalGeomFields.includes(item))
          .map(field => sanitizeField(field))
          .sort(),
      ).toEqual(
        tableColumns
          .filter(({ column_name }) => !['record_id', 'geometry'].includes(column_name))
          .map(item => item.column_name.replace('-', '_').replace(/[^a-z0-9_]/g, ''))
          .sort(),
      );
      expect(tableColumns.map(item => item.column_name)).toContain('geometry');
      expect(tableColumns.map(item => item.column_name)).toContain('record_id');
    });
  });

  describe('extractMetadata and fileToDB - files with no geometry', () => {
    const fileKeys = ['audit.csv', 'data_download.csv'];

    describe.each(fileKeys)('fileKey: %s', fileKey => {
      let metadata: VectorFileMetadata;
      let requestData: RequestData;
      let fileEntity: FileEntity;

      beforeEach(async () => {
        setLocalStorageRootFolder(vectorFilesPassPath);
        requestData = { entityManager, token: mockToken, entitlements: {} };
        fileEntity = await fileService.createFile(requestData, { name: fileKey, file_path: fileKey });
        metadata = fileEntity.metadata as VectorFileMetadata;
      });

      it('should not detect geometry column for non-spatial CSV files', async () => {
        expect(metadata.geometry_detected).toBeFalsy();
        expect(metadata.detected_fields.geometry).toBeNull();
        expect(metadata.detected_fields.latitude).toBeNull();
        expect(metadata.detected_fields.longitude).toBeNull();
      });

      it('should store a null georeference, telling it apart from a file extracted before georeferences existed', () => {
        expect(metadata.georeference).toBeNull();
        expect(metadata).not.toHaveProperty('georeference_wgs84');
      });

      it('should throw error when trying to load to DB', async () => {
        const fileId = fileEntity.slug;
        await linkMapping(fileEntity, Object.fromEntries(metadata.field_names.map(f => [f, {}])));
        await expect(fileService.fileToDB(requestData, fileId)).rejects.toThrow(
          'Geometry not found: no geometry column in user mapping or auto-detected fields',
        );
      });
    });

    describe('extractMetadata - remaining valid tests', () => {
      beforeEach(() => {
        setLocalStorageRootFolder(vectorFilesPassPath);
      });

      it('should handle files without CRS gracefully', async () => {
        const metadata = await fileService.extractMetadata(requestData, 'valid1.csv');
        expect(metadata.epsg).toBeUndefined();
      });

      it('should extract metadata from ZIP files with Shapefiles', async () => {
        const metadata = (await fileService.extractMetadata(requestData, 'gis_osm_natural_07_1.zip')) as VectorFileMetadata;

        expect(metadata).toBeDefined();
        expect(metadata.field_names).toBeDefined();
        expect(Array.isArray(metadata.field_names)).toBe(true);
        expect(metadata.detected_fields).toBeDefined();
        expect(metadata.detected_fields.geometry).toBeDefined();
      });
    });

    describe('extractMetadata - invalid files', () => {
      it('should fail for invalid files', async () => {
        setLocalStorageRootFolder(vectorFilesFailPath);
        await expect(fileService.extractMetadata(requestData, 'invalid.geojson')).rejects.toThrow('Failed to extract metadata');
      });

      it('should return 404 for non-existent files', async () => {
        setLocalStorageRootFolder(vectorFilesFailPath);
        await expect(fileService.extractMetadata(requestData, 'nonexistent_file.geojson')).rejects.toThrow('not found');
      });
    });

    describe('extractMetadata - batch tests', () => {
      it.each(['s3', 'local'])('should process all valid files without errors. Storage mode: %s', async storageMode => {
        process.env.STORAGE_MODE = storageMode;
        setLocalStorageRootFolder(vectorFilesPassPath); // This affects only local storage
        const prefix = storageMode === 's3' ? 'vector_files/pass/' : '';
        const files = fs
          .readdirSync(vectorFilesPassPath, { withFileTypes: true })
          .filter(dirent => dirent.isFile() && !dirent.name.endsWith('.xsd'))
          .map(dirent => dirent.name); // or dirent.path for full path;
        const results = [];

        for (const file of files) {
          try {
            const metadata = (await fileService.extractMetadata(requestData, prefix + file)) as VectorFileMetadata;
            results.push({ file, success: true, metadata });
          } catch (error) {
            results.push({ file, success: false, error });
          }
        }

        // At least some files in pass folder should succeed
        const successfulResults = results.filter(r => r.success);
        expect(successfulResults.length).toEqual(results.length);

        // All successful extractions should have metadata
        for (const result of successfulResults) {
          expect(result.metadata).toBeDefined();
          expect(result.metadata!.field_names).toBeDefined();
          expect(result.metadata!.detected_fields).toBeDefined();
        }
      });

      it('should fail for all invalid files', async () => {
        setLocalStorageRootFolder(vectorFilesFailPath);
        const files = fs.readdirSync(vectorFilesFailPath);
        const results = [];

        for (const file of files) {
          try {
            const metadata = await fileService.extractMetadata(requestData, file);
            results.push({ file, success: true, metadata });
          } catch (error) {
            results.push({ file, success: false, error });
          }
        }

        const successfulFiles = results.filter(r => r.success);
        expect(successfulFiles.length).toBe(0);

        // All failed extractions should have errors
        for (const result of results) {
          expect(result.error).toBeDefined();
        }
      });

      it('should successfully extract ZIP files from fail folder if they contain valid geometry', async () => {
        // gis_osm_runways_07_1.zip contains LineString geometry which is NOT supported
        setLocalStorageRootFolder(vectorFilesFailPath);
        await expect(fileService.extractMetadata(requestData, 'gis_osm_runways_07_1.zip')).rejects.toThrow(
          'Only Point or Polygon geometry types are supported.',
        );
      });
    });

    describe('extractMetadata - metadata structure', () => {
      it('should return FileMetadata with correct structure', async () => {
        setLocalStorageRootFolder(vectorFilesPassPath);
        const metadata = (await fileService.extractMetadata(requestData, 'sample_point.geojson')) as VectorFileMetadata;

        expect(metadata).toHaveProperty('field_names');
        expect(metadata).toHaveProperty('detected_fields');

        // Check detected_fields structure
        expect(metadata.detected_fields).toHaveProperty('geometry');
        expect(metadata.detected_fields).toHaveProperty('license');
        expect(metadata.detected_fields).toHaveProperty('sampling_date');
        expect(metadata).toHaveProperty('epsg');
      });

      it('should populate field_names with vector fields', async () => {
        setLocalStorageRootFolder(vectorFilesPassPath);
        const metadata = (await fileService.extractMetadata(requestData, 'sample_point.geojson')) as VectorFileMetadata;

        expect(Array.isArray(metadata.field_names)).toBe(true);
        // GeoJSON typically has at least some properties
        expect(metadata.field_names.length).toBeGreaterThanOrEqual(0);

        // All field names should be strings
        for (const fieldName of metadata.field_names) {
          expect(typeof fieldName).toBe('string');
        }
      });
    });
  });

  describe('extractMetadata - raster files', () => {
    beforeEach(() => {
      setLocalStorageRootFolder(rasterFilesPath);
    });

    it('should detect a GeoTIFF as raster and populate driver/epsg/band_count/georeference/size', async () => {
      const metadata = await fileService.extractMetadata(requestData, 'bdod_5-15cm_mean.tif');

      expect(metadata.is_raster).toBe(true);
      if (!metadata.is_raster) throw new Error('expected raster metadata');

      expect(metadata.driver).toBe('GTiff');
      expect(metadata.epsg).toBe(4326);
      expect(metadata.crs_source).toBe('inferred');
      expect(metadata.band_count).toBe(1);
      expect(metadata.size).toEqual([292, 245]);

      const corners = [
        [-81.1441253, -33.4456381],
        [-80.4794715, -33.4456381],
        [-80.4794715, -34.0033135],
        [-81.1441253, -34.0033135],
      ];
      expectCornersCloseTo(metadata.georeference!, corners);
      expectCornersCloseTo(metadata.georeference_wgs84!, corners);
    });

    it('keeps the corners of a projected raster in its own CRS and reprojects them to WGS84', async () => {
      const metadata = await fileService.extractMetadata(requestData, 'epsg3857_2b_250m.tif');
      if (!metadata.is_raster) throw new Error('expected raster metadata');

      expect(metadata.epsg).toBe(3857);
      expectCornersCloseTo(
        metadata.georeference!,
        [
          [-9034969.932, -3952516.771],
          [-8957244.99, -3952516.771],
          [-8957244.99, -4030746.421],
          [-9034969.932, -4030746.421],
        ],
        2,
      );
      expectCornersCloseTo(metadata.georeference_wgs84!, [
        [-81.1625158, -33.4299807],
        [-80.4643008, -33.4299807],
        [-80.4643008, -34.0144794],
        [-81.1625158, -34.0144794],
      ]);
    });

    it('stores no WGS84 corners when one of them falls in a gap of an interrupted projection', async () => {
      const metadata = await fileService.extractMetadata(requestData, 'homolosine_partial_1b_100km.tif');
      if (!metadata.is_raster) throw new Error('expected raster metadata');

      expect(metadata.georeference).toHaveLength(4);
      expect(metadata).not.toHaveProperty('georeference_wgs84');
    });

    it('records a null georeference for a raster with no geotransform, rather than its pixel corners', async () => {
      const metadata = await fileService.extractMetadata(requestData, 'no_georef_1b.tif');
      if (!metadata.is_raster) throw new Error('expected raster metadata');

      expect(metadata.georeference).toBeNull();
      expect(metadata).not.toHaveProperty('georeference_wgs84');
      expect(metadata).not.toHaveProperty('crs_source');
    });

    it('should populate band min/max only when cached in a PAM sidecar (.aux.xml)', async () => {
      // gdalinfo -stats writes a PAM sidecar (bdod_5-15cm_mean.tif.aux.xml) caching the band's real
      // min/max; generated here rather than committed since GDAL's .aux.xml output isn't stable across
      // versions and the raster/*.aux.xml glob is otherwise gitignored (see .gitignore).
      const tifPath = path.join(rasterFilesPath, 'bdod_5-15cm_mean.tif');
      const auxPath = `${tifPath}.aux.xml`;
      execFileSync('gdalinfo', ['-stats', tifPath]);

      try {
        const metadata = await fileService.extractMetadata(requestData, 'bdod_5-15cm_mean.tif');
        if (!metadata.is_raster) throw new Error('expected raster metadata');

        expect(metadata.raster_bands).toHaveLength(1);
        expect(metadata.raster_bands[0]).toMatchObject({
          band_number: 1,
          data_type: 'Int16',
          min_value: 89,
          max_value: 112,
          no_data_value: -32768,
        });
      } finally {
        fs.rmSync(auxPath, { force: true });
      }
    });

    it("reads a band's description and unit, and finds an earlier band by its description", async () => {
      const tifPath = path.join(rasterFilesPath, 'bdod_5-15cm_mean.tif');
      const auxPath = `${tifPath}.aux.xml`;
      fs.writeFileSync(
        auxPath,
        [
          '<PAMDataset>',
          '  <PAMRasterBand band="1">',
          '    <Description>Bulk density 5-15 cm</Description>',
          '    <UnitType>cg/cm3</UnitType>',
          '  </PAMRasterBand>',
          '</PAMDataset>',
        ].join('\n'),
      );
      const bdod = await addSoilProperty(`Bulk density ${Date.now()}`, (await addCategory()).id);
      const earlier = await addFile('soilgrids_stack.tif');
      await entityManager.update(FileEntity, earlier.id, {
        metadata: {
          is_raster: true,
          size: [1, 1],
          band_count: 2,
          raster_bands: [
            { band_number: 1, data_type: 'Float32', description: 'Clay 0-5 cm' },
            { band_number: 2, data_type: 'Float32', description: 'Bulk density 0-5 cm' },
          ],
        },
      });
      const dataset = await addDataset('earlier_stack', [0, 0, 30, 60], GISDataType.RASTER);
      await linkMapping(earlier, { '2': { property_id: bdod.slug, conversion_id: null } }, dataset.id);

      try {
        const metadata = await fileService.extractMetadata(requestData, 'bdod_5-15cm_mean.tif');
        if (!metadata.is_raster) throw new Error('expected raster metadata');

        expect(metadata.raster_bands[0]).toMatchObject({ description: 'Bulk density 5-15 cm', unit: 'cg/cm3' });
        expect(metadata.detected_band_mapping).toEqual({ '1': { property_id: bdod.slug, conversion_id: null, procedure_id: null } });
      } finally {
        fs.rmSync(auxPath, { force: true });
      }
    });

    it('should populate band overview pyramid sizes', async () => {
      const metadata = await fileService.extractMetadata(requestData, 'bdod_5-15cm_mean.tif');
      if (!metadata.is_raster) throw new Error('expected raster metadata');

      expect(metadata.raster_bands[0]!.overviews).toEqual([
        [146, 123],
        [73, 62],
        [37, 31],
        [19, 16],
        [10, 8],
      ]);
    });

    it('should leave band min/max undefined when no cached stats are present', async () => {
      const metadata = await fileService.extractMetadata(requestData, 'sol_ph.h2o_usda.4c1a2a_m_250m_b0..0cm_1950..2017_v0.2_1000.tif');
      if (!metadata.is_raster) throw new Error('expected raster metadata');

      expect(metadata.driver).toBe('GTiff');
      expect(metadata.band_count).toBe(1);
      expect(metadata.size).toEqual([56, 47]);
      expect(metadata.raster_bands[0]).toMatchObject({
        band_number: 1,
        data_type: 'Byte',
        no_data_value: 255,
      });
      expect(metadata.raster_bands[0]!.min_value).toBeUndefined();
      expect(metadata.raster_bands[0]!.max_value).toBeUndefined();
    });

    it.each([
      { fileName: 'sol_ph.h2o_usda.4c1a2a_m_250m_b0..0cm_1950..2017_v0.2_250.tif', size: [335, 281] },
      { fileName: 'sol_ph.h2o_usda.4c1a2a_m_250m_b0..0cm_1950..2017_v0.2_500.tif', size: [160, 140] },
    ])('should detect $fileName as raster with the expected driver/epsg/georeference/size', async ({ fileName, size }) => {
      const metadata = await fileService.extractMetadata(requestData, fileName);
      if (!metadata.is_raster) throw new Error('expected raster metadata');

      expect(metadata.driver).toBe('GTiff');
      expect(metadata.epsg).toBe(4326);
      expect(metadata.size).toEqual(size);

      expectCornersCloseTo(metadata.georeference_wgs84!, [
        [-81.1625158, -33.4299807],
        [-80.4645993, -33.4299807],
        [-80.4645993, -34.0153972],
        [-81.1625158, -34.0153972],
      ]);
    });

    it('suggests what the same band of an earlier File of its series was mapped to, by the name it is uploaded under', async () => {
      const clay = await addSoilProperty(`Clay ${Date.now()}`, (await addCategory()).id);
      const earlier = await addFile('zqclay_0-5cm_mean.tif');
      await entityManager.update(FileEntity, earlier.id, {
        metadata: { is_raster: true, size: [1, 1], band_count: 1, raster_bands: [{ band_number: 1, data_type: 'Float32' }] },
      });
      const dataset = await addDataset('earlier_raster', [0, 0, 30, 60], GISDataType.RASTER);
      await linkMapping(earlier, { '1': { property_id: clay.slug, conversion_id: null, min_depth: 0, max_depth: 5 } }, dataset.id);

      const metadata = await fileService.extractMetadata(requestData, 'bdod_5-15cm_mean.tif', 'zqclay_5-15cm_mean.tif');
      if (!metadata.is_raster) throw new Error('expected raster metadata');
      expect(metadata.detected_band_mapping).toEqual({ '1': { property_id: clay.slug, conversion_id: null, procedure_id: null } });

      const unmatched = await fileService.extractMetadata(requestData, 'bdod_5-15cm_mean.tif');
      if (!unmatched.is_raster) throw new Error('expected raster metadata');
      expect(unmatched.detected_band_mapping).toEqual({});
    });
  });

  describe('fileToDB - geometry column from DatasetFileMapping', () => {
    const nullDetectedFields = {
      depth: null,
      horizon: null,
      license: null,
      geometry: null,
      latitude: null,
      longitude: null,
      max_depth: null,
      min_depth: null,
      sampling_date: null,
    };

    beforeEach(() => {
      setLocalStorageRootFolder(vectorFilesPassPath);
    });

    it('ignores mapping geometry fields and uses native geometry when geometry_detected is true', async () => {
      const fileEntity = await fileService.createFile(requestData, {
        name: 'sample_point.geojson',
        file_path: 'sample_point.geojson',
      });
      const dataset = await addDataset('test_geom_native_mapping', [0, 0, 30, 60]);
      const cat = await addCategory();
      const prop = await addSoilProperty('pH', cat.id);
      const dataMapping = await addDataMapping({ wkt_col: 'geometry', rawParameters: { property_id: prop.slug } });
      const dfm = await addDatasetFileMapping(dataset.id, dataMapping.id);
      dfm.file_id = fileEntity.id;
      await dfm.save();

      await fileService.fileToDB(requestData, fileEntity.slug);

      const dataSource = await getDataSource();
      const rows = await dataSource.query(
        `SELECT ST_X(geometry) as x FROM "${process.env.POSTGRES_SCHEMA}"."${getRawTableName(fileEntity.id)}" WHERE geometry IS NOT NULL LIMIT 1`,
      );
      // Native geometry from sample_point.geojson has longitude ~39.6544.
      // If the mapping were applied instead, wkt_col doesn't exist in the file so geometry would be null.
      expect(rows.length).toBeGreaterThan(0);
      expect(parseFloat(rows[0].x)).toBeCloseTo(39.6544, 4);
    });

    it('loads geometry from a WKT column auto-detected as native geometry (CSV)', async () => {
      const fileEntity = await fileService.createFile(requestData, {
        name: 'test_geom_wkt.csv',
        file_path: 'test_geom_wkt.csv',
      });
      const dataset = await addDataset('test_geom_wkt_mapping', [0, 0, 30, 60]);
      const cat = await addCategory();
      const prop = await addSoilProperty('pH', cat.id);
      const dataMapping = await addDataMapping({ wkt_col: 'geometry', ph: { property_id: prop.slug } });
      const dfm = await addDatasetFileMapping(dataset.id, dataMapping.id);
      dfm.file_id = fileEntity.id;
      await dfm.save();

      await fileService.fileToDB(requestData, fileEntity.slug);

      const dataSource = await getDataSource();
      const rows = await dataSource.query(
        `SELECT ST_X(geometry) as x FROM "${process.env.POSTGRES_SCHEMA}"."${getRawTableName(fileEntity.id)}" WHERE geometry IS NOT NULL LIMIT 1`,
      );
      expect(parseFloat(rows[0].x)).toBeCloseTo(10.0, 4);
    });

    it('uses mapped lat/lon columns when no geometry is auto-detected', async () => {
      const fileEntity = await fileService.createFile(requestData, {
        name: 'test_geom_latlon.csv',
        file_path: 'test_geom_latlon.csv',
        metadata: {
          is_raster: false,
          driver: 'CSV',
          field_names: ['y_coord', 'x_coord', 'ph'],
          detected_fields: { ...nullDetectedFields },
          geometry_detected: false,
          detected_mapping: {},
        },
      });
      const dataset = await addDataset('test_geom_latlon_mapping', [0, 0, 30, 60]);
      const cat = await addCategory();
      const prop = await addSoilProperty('pH', cat.id);
      const dataMapping = await addDataMapping({ y_coord: 'latitude', x_coord: 'longitude', ph: { property_id: prop.slug } });
      const dfm = await addDatasetFileMapping(dataset.id, dataMapping.id);
      dfm.file_id = fileEntity.id;
      await dfm.save();

      await fileService.fileToDB(requestData, fileEntity.slug);

      const tableColumns = await getTableColumns(getRawTableName(fileEntity.id));
      expect(tableColumns.map(c => c.column_name)).toContain('geometry');
    });

    it('parses a WKT text column into real geometry via CAST when mapped explicitly (XLSX)', async () => {
      const fileEntity = await fileService.createFile(requestData, {
        name: 'excel_geom.xlsx',
        file_path: 'excel_geom.xlsx',
      });
      expect((fileEntity.metadata as VectorFileMetadata).geometry_detected).toBe(false);

      const dataset = await addDataset('test_xlsx_wkt_mapping', [0, 0, 60, 60]);
      const cat = await addCategory();
      const prop = await addSoilProperty('pH', cat.id);
      const dataMapping = await addDataMapping({ geometry: 'geometry', ph_h20: { property_id: prop.slug } });
      const dfm = await addDatasetFileMapping(dataset.id, dataMapping.id);
      dfm.file_id = fileEntity.id;
      await dfm.save();

      await fileService.fileToDB(requestData, fileEntity.slug);

      const dataSource = await getDataSource();
      const rows = await dataSource.query(
        `SELECT ST_GeometryType(geometry) AS geom_type, ST_X(geometry) AS x, ST_Y(geometry) AS y
         FROM "${process.env.POSTGRES_SCHEMA}"."${getRawTableName(fileEntity.id)}" WHERE geometry IS NOT NULL LIMIT 1`,
      );
      expect(rows.length).toBeGreaterThan(0);
      expect(rows[0].geom_type).toBe('ST_Point');
      expect(parseFloat(rows[0].x)).toBeGreaterThanOrEqual(39.5);
      expect(parseFloat(rows[0].x)).toBeLessThanOrEqual(39.6);
      expect(parseFloat(rows[0].y)).toBeGreaterThanOrEqual(-2.68);
      expect(parseFloat(rows[0].y)).toBeLessThanOrEqual(-2.66);
    });

    it('auto-detected WKT column takes precedence over auto-detected lat/lon fields', async () => {
      const fileEntity = await fileService.createFile(requestData, {
        name: 'test_geom_override.csv',
        file_path: 'test_geom_override.csv',
      });
      const dataset = await addDataset('test_geom_override_mapping', [0, 0, 30, 60]);
      const cat = await addCategory();
      const prop = await addSoilProperty('pH', cat.id);
      const dataMapping = await addDataMapping({ wkt_col: 'geometry', ph: { property_id: prop.slug } });
      const dfm = await addDatasetFileMapping(dataset.id, dataMapping.id);
      dfm.file_id = fileEntity.id;
      await dfm.save();

      await fileService.fileToDB(requestData, fileEntity.slug);

      const dataSource = await getDataSource();
      const rows = await dataSource.query(
        `SELECT ST_X(geometry) as x FROM "${process.env.POSTGRES_SCHEMA}"."${getRawTableName(fileEntity.id)}" WHERE geometry IS NOT NULL LIMIT 1`,
      );
      expect(parseFloat(rows[0].x)).toBeCloseTo(20.0, 4);
    });

    it('throws FTD_MISSING_COLUMN_MAPPING when no mapping exists for the file, even with auto-detected lat/lon', async () => {
      // Uses standard lat/lon column names so extractMetadata auto-detects them — geometry
      // detection alone is not enough; a mapping must still be linked before staging.
      const fileEntity = await fileService.createFile(requestData, {
        name: 'test_geom_latlon_std.csv',
        file_path: 'test_geom_latlon_std.csv',
      });

      await expect(fileService.fileToDB(requestData, fileEntity.slug)).rejects.toMatchObject({
        name: 'JobError',
        code: 'FTD_MISSING_COLUMN_MAPPING',
      });
    });

    it.each(['basic-soil-example_wkt.csv', 'test_geom_wkt2.csv'])('CSV contains geometry column named WKT', async fileKey => {
      const fileEntity = await fileService.createFile(requestData, {
        name: fileKey,
        file_path: fileKey,
      });

      const dataset = await addDataset('test_wkt_named_column', [0, 0, 30, 60]);
      const cat = await addCategory();
      const prop = await addSoilProperty('pH', cat.id);
      const dataMapping = await addDataMapping({ WKT: 'geometry', ph: { property_id: prop.slug } });
      const dfm = await addDatasetFileMapping(dataset.id, dataMapping.id);
      dfm.file_id = fileEntity.id;
      await dfm.save();

      await fileService.fileToDB(requestData, fileEntity.slug);

      const dataSource = await getDataSource();
      const rows = await dataSource.query(
        `SELECT ST_X(geometry) as x FROM "${process.env.POSTGRES_SCHEMA}"."${getRawTableName(fileEntity.id)}" WHERE geometry IS NOT NULL LIMIT 1`,
      );
      expect(parseFloat(rows[0].x)).toBeDefined();
    });
  });

  describe('extractMetadata and fileToDB - XLSX file with lat/lon columns', () => {
    const fileKey = 'excel.xlsx';
    let fileEntity: FileEntity;

    beforeEach(async () => {
      setLocalStorageRootFolder(vectorFilesPassPath);
      requestData = { entityManager, token: mockToken, entitlements: {} };
      fileEntity = await fileService.createFile(requestData, { name: fileKey, file_path: fileKey });
    });

    it('should detect driver XLSX with no native geometry and auto-detect lat/lon fields', () => {
      const metadata = fileEntity.metadata as VectorFileMetadata;
      expect(metadata.driver).toBe('XLSX');
      expect(metadata.geometry_detected).toBeFalsy();
      expect(metadata.detected_fields[DetectableFields.LATITUDE]).toBeTruthy();
      expect(metadata.detected_fields[DetectableFields.LONGITUDE]).toBeTruthy();
    });

    it('should have no georeference: lat/lon columns are not scanned for one', () => {
      expect((fileEntity.metadata as VectorFileMetadata).georeference).toBeNull();
    });

    it('should load XLSX to DB using auto-detected lat/lon columns (VRT path)', async () => {
      const metadata = fileEntity.metadata as VectorFileMetadata;
      await linkMapping(fileEntity, Object.fromEntries(metadata.field_names.map(f => [f, {}])));
      await fileService.fileToDB(requestData, fileEntity.slug);

      const tableName = getRawTableName(fileEntity.id);
      const tableColumns = await getTableColumns(tableName);
      expect(tableColumns.map(c => c.column_name)).toContain('geometry');
      expect(tableColumns.map(c => c.column_name)).toContain('record_id');

      const dataSource = await getDataSource();
      const rows = await dataSource.query(
        `SELECT ST_X(geometry) as x, ST_Y(geometry) as y FROM "${process.env.POSTGRES_SCHEMA}"."${tableName}" WHERE geometry IS NOT NULL LIMIT 1`,
      );
      expect(rows.length).toBeGreaterThan(0);
      expect(parseFloat(rows[0].x)).toBeCloseTo(39.6464, 3);
      expect(parseFloat(rows[0].y)).toBeCloseTo(-3.7892, 3);

      const reloaded = await entityManager.findOne(FileEntity, { where: { id: fileEntity.id } });
      expect(reloaded?.status).toBe(IngestionStatus.STAGED);
    });

    it('should load XLSX to DB using mapped lat/lon columns (VRT path)', async () => {
      const xlsxMetadata = fileEntity.metadata as VectorFileMetadata;
      const latField = xlsxMetadata.detected_fields[DetectableFields.LATITUDE]!;
      const lonField = xlsxMetadata.detected_fields[DetectableFields.LONGITUDE]!;

      const dataset = await addDataset('test_xlsx_mapped_latlon', [0, 0, 50, 10]);
      const cat = await addCategory();
      const prop = await addSoilProperty('pH', cat.id);
      const dataMapping = await addDataMapping({ [latField]: 'latitude', [lonField]: 'longitude', shheight: { property_id: prop.slug } });
      const dfm = await addDatasetFileMapping(dataset.id, dataMapping.id);
      dfm.file_id = fileEntity.id;
      await dfm.save();

      await fileService.fileToDB(requestData, fileEntity.slug);

      const tableName = getRawTableName(fileEntity.id);
      const tableColumns = await getTableColumns(tableName);
      expect(tableColumns.map(c => c.column_name)).toContain('geometry');

      const dataSource = await getDataSource();
      const rows = await dataSource.query(
        `SELECT ST_X(geometry) as x, ST_Y(geometry) as y FROM "${process.env.POSTGRES_SCHEMA}"."${tableName}" WHERE geometry IS NOT NULL LIMIT 1`,
      );
      expect(rows.length).toBeGreaterThan(0);
      expect(parseFloat(rows[0].x)).toBeCloseTo(39.6464, 3);
      expect(parseFloat(rows[0].y)).toBeCloseTo(-3.7892, 3);
    });
  });

  describe('withSuppliedCrs', () => {
    const georeference: Georeference = [
      [1000, 2000],
      [3000, 2000],
      [3000, 1000],
      [1000, 1000],
    ];

    it('marks the CRS as supplied and places the georeference under it', async () => {
      const metadata = await FileService.withSuppliedCrs(
        { is_raster: false, georeference, crs_source: 'inferred' } as VectorFileMetadata,
        3857,
      );

      expect(metadata.epsg).toBe(3857);
      expect(metadata.crs_source).toBe('supplied');
      expect(metadata.georeference).toEqual(georeference);
      // A few kilometres east and north of 0,0
      for (const [lon, lat] of metadata.georeference_wgs84!) {
        expect(lon).toBeGreaterThan(0);
        expect(lon).toBeLessThan(0.05);
        expect(lat).toBeGreaterThan(0);
        expect(lat).toBeLessThan(0.05);
      }
    });

    it('drops WGS84 corners left over from the previous CRS when there is no georeference', async () => {
      const metadata = await FileService.withSuppliedCrs(
        { is_raster: false, georeference: null, georeference_wgs84: georeference } as VectorFileMetadata,
        3857,
      );

      expect(metadata.georeference).toBeNull();
      expect(metadata).not.toHaveProperty('georeference_wgs84');
    });
  });

  describe('withoutSuppliedCrs', () => {
    const georeference: Georeference = [
      [1, 2],
      [3, 2],
      [3, 1],
      [1, 1],
    ];

    it('leaves the metadata of a file uploaded without a CRS', async () => {
      const uploaded = { is_raster: false, georeference } as VectorFileMetadata;
      const supplied = await FileService.withSuppliedCrs(uploaded, 3857);
      expect(supplied.inferred_epsg).toBeNull();

      expect(await FileService.withoutSuppliedCrs(supplied)).toStrictEqual(uploaded);
    });

    it('puts back the CRS read from the file, however many replaced it', async () => {
      const uploaded = {
        is_raster: false,
        georeference,
        georeference_wgs84: georeference,
        epsg: 4326,
        crs_source: 'inferred',
      } as VectorFileMetadata;
      const supplied = await FileService.withSuppliedCrs(await FileService.withSuppliedCrs(uploaded, 3857), 32632);
      expect(supplied).toMatchObject({ epsg: 32632, crs_source: 'supplied', inferred_epsg: 4326 });

      expect(await FileService.withoutSuppliedCrs(supplied)).toStrictEqual(uploaded);
    });

    it("puts back a raster's custom CRS, which has no EPSG code", async () => {
      const uploaded = { is_raster: true, georeference: null, wkt: 'PROJCRS["custom"]', crs_source: 'inferred' } as RasterFileMetadata;
      const supplied = await FileService.withSuppliedCrs(uploaded, 3857);

      expect(await FileService.withoutSuppliedCrs(supplied)).toStrictEqual(uploaded);
    });

    it('keeps a CRS read from the file', async () => {
      const inferred = { is_raster: false, georeference, epsg: 4326, crs_source: 'inferred' } as VectorFileMetadata;

      expect(await FileService.withoutSuppliedCrs(inferred)).toStrictEqual(inferred);
    });
  });

  describe('getDetectedMapping', () => {
    it('returns {} when fieldNames is empty', () => {
      expect(fileService.getDetectedMapping([], [{ col_a: 'x' }])).toEqual({});
    });

    it('returns {} when mappings is empty', () => {
      expect(fileService.getDetectedMapping(['col_a'], [])).toEqual({});
    });

    it('returns {} when no fieldName matches any mapping', () => {
      expect(fileService.getDetectedMapping(['col_a'], [{ col_b: 'x' }])).toEqual({});
    });

    it('skips falsy string values', () => {
      expect(fileService.getDetectedMapping(['col_a'], [{ col_a: '' }])).toEqual({});
    });

    it('records a string value on the first match', () => {
      expect(fileService.getDetectedMapping(['col_a'], [{ col_a: 'x' }])).toEqual({ col_a: 'x' });
    });

    it('records a PropertyMapping object on the first match', () => {
      const pm = { property_id: 'p1' };
      expect(fileService.getDetectedMapping(['col_a'], [{ col_a: pm }])).toEqual({ col_a: pm });
    });

    it('keeps the first string when a subsequent mapping also has a string for the same field', () => {
      expect(fileService.getDetectedMapping(['col_a'], [{ col_a: 'first' }, { col_a: 'second' }])).toEqual({ col_a: 'first' });
    });

    it('replaces a string with a non-empty PropertyMapping object', () => {
      const pm = { property_id: 'p1' };
      expect(fileService.getDetectedMapping(['col_a'], [{ col_a: 'string_val' }, { col_a: pm }])).toEqual({ col_a: pm });
    });

    it('does not replace a string with an empty object', () => {
      expect(fileService.getDetectedMapping(['col_a'], [{ col_a: 'string_val' }, { col_a: {} as any }])).toEqual({
        col_a: 'string_val',
      });
    });

    it('replaces a PropertyMapping object with a richer one (more keys)', () => {
      const lean = { property_id: 'p1' };
      const rich = { property_id: 'p1', conversion_id: 'c1', min_val: 0 };
      expect(fileService.getDetectedMapping(['col_a'], [{ col_a: lean }, { col_a: rich }])).toEqual({ col_a: rich });
    });

    it('keeps the existing PropertyMapping object when the subsequent one has fewer keys', () => {
      const rich = { property_id: 'p1', conversion_id: 'c1' };
      const lean = { property_id: 'p2' };
      expect(fileService.getDetectedMapping(['col_a'], [{ col_a: rich }, { col_a: lean }])).toEqual({ col_a: rich });
    });

    it('does not replace a PropertyMapping object with a string', () => {
      const pm = { property_id: 'p1' };
      expect(fileService.getDetectedMapping(['col_a'], [{ col_a: pm }, { col_a: 'string_val' }])).toEqual({ col_a: pm });
    });

    it('builds an output entry for each matched field independently', () => {
      const mappingA = { col_a: 'va' };
      const mappingB = { col_b: 'vb' };
      expect(fileService.getDetectedMapping(['col_a', 'col_b'], [mappingA, mappingB])).toEqual({ col_a: 'va', col_b: 'vb' });
    });

    it('selects the best value per field independently across mappings', () => {
      const pm = { property_id: 'p1', conversion_id: 'c1' };
      const mapping1 = { col_a: 'string_val', col_b: { property_id: 'p2' } };
      const mapping2 = { col_a: pm };
      expect(fileService.getDetectedMapping(['col_a', 'col_b'], [mapping1, mapping2])).toEqual({
        col_a: pm,
        col_b: { property_id: 'p2' },
      });
    });

    it('ignores fieldNames that appear in fieldNames but have no match in any mapping', () => {
      expect(fileService.getDetectedMapping(['col_a', 'col_missing'], [{ col_a: 'x' }])).toEqual({ col_a: 'x' });
    });

    describe('with current slugs', () => {
      const slugs: MappingSlugs = {
        property: new Map([['ph', 'ph-in-water']]),
        conversion: new Map(),
        procedure: new Map(),
      };

      it('gives an entry the current slug of its property', () => {
        expect(fileService.getDetectedMapping(['col_a'], [{ col_a: { property_id: 'ph' } }], slugs)).toEqual({
          col_a: { property_id: 'ph-in-water' },
        });
      });

      it('passes over an entry whose property is gone, even a richer one', () => {
        const gone = { property_id: 'gone', conversion_id: 'c1', min_val: 0 };
        expect(fileService.getDetectedMapping(['col_a'], [{ col_a: { property_id: 'ph' } }, { col_a: gone }], slugs)).toEqual({
          col_a: { property_id: 'ph-in-water' },
        });
      });

      it('leaves metadata roles as they are', () => {
        expect(fileService.getDetectedMapping(['top'], [{ top: 'min_depth' }], slugs)).toEqual({ top: 'min_depth' });
      });
    });

    it.each([
      { gisDatatype: GISDataType.RASTER, detected: false },
      { gisDatatype: GISDataType.POINT, detected: true },
    ])('a column named 1 takes the entry of a mapping of a $gisDatatype Dataset: $detected', async ({ gisDatatype, detected }) => {
      process.env.LOCAL_STORAGE_ROOT_FOLDER = vectorFilesPassPath;
      // GeoJSON, not CSV: GDAL reads a CSV first line holding a number as data, so a CSV can't have a column named 1
      const name = `wide_column_1_${gisDatatype}.geojson`;
      fs.writeFileSync(
        path.join(vectorFilesPassPath, name),
        JSON.stringify({
          type: 'FeatureCollection',
          features: [{ type: 'Feature', geometry: { type: 'Point', coordinates: [12.8, 42.4] }, properties: { '1': 6.8 } }],
        }),
      );
      const property = await addSoilProperty(`pH ${Date.now()}`, (await addCategory()).id);
      const dataset = await addDataset(`earlier_${gisDatatype}`, [0, 0, 30, 60], gisDatatype);
      // Whether the mapping is a Band Mapping is told by the Dataset it is linked to, not by the File
      await linkMapping(await addFile(`earlier_${gisDatatype}`), { '1': { property_id: property.slug, conversion_id: null } }, dataset.id);

      const file = await fileService.createFile(requestData, { name, file_path: name });

      expect((file.metadata as VectorFileMetadata).field_names).toContain('1');
      expect((file.metadata as VectorFileMetadata).detected_mapping['1']).toEqual(
        detected ? { property_id: property.slug, conversion_id: null } : undefined,
      );
    });

    it('suggests a renamed property by its current slug on upload', async () => {
      process.env.LOCAL_STORAGE_ROOT_FOLDER = vectorFilesPassPath;
      const name = 'wide_renamed_property.csv';
      fs.writeFileSync(path.join(vectorFilesPassPath, name), ['WKT,ph_kcl_renamed', 'POINT (12.8 42.4),6.8', ''].join('\n'));
      const property = await addSoilProperty(`pH before rename ${Date.now()}`, (await addCategory()).id);
      await addDataMapping({ ph_kcl_renamed: { property_id: property.slug, min_val: 0, max_val: 14 } });
      // The trigger gives the property a new slug and keeps the old one in slug_history
      await entityManager.update(SoilPropertyEntity, property.id, { property_name: `pH after rename ${Date.now()}` });
      const renamed = await entityManager.findOneByOrFail(SoilPropertyEntity, { id: property.id });
      expect(renamed.slug).not.toBe(property.slug);

      const file = await fileService.createFile(requestData, { name, file_path: name });

      expect((file.metadata as VectorFileMetadata).detected_mapping['ph_kcl_renamed']).toEqual({
        property_id: renamed.slug,
        min_val: 0,
        max_val: 14,
      });
    });
  });
});
