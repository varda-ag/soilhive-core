import { jest, describe, it, expect, beforeAll, afterEach, beforeEach } from '@jest/globals';
import { IncomingHttpHeaders } from 'http';
import path from 'path';
import request from 'supertest';
import fs from 'fs';
import os from 'os';
import { once } from 'events';
import { Readable } from 'stream';
import yauzl from 'yauzl';
import { app } from '../../src/app';
import { getDataAdminToken } from '../helper';
import { IngestionStatus } from '../../src/types/data';
import { StatusCodes } from 'http-status-codes';
import FileEntity from '../../src/entities/File';
import { getDataSource, getEntityManager } from '../../src/utils/data-source';
import DatasetFileMappingEntity from '../../src/entities/DatasetFileMapping';
import { addDataMapping, addDataset, addDatasetFileMapping, addFile } from '../../src/utils/mock';
import { JobQueues } from '../../src/types/enums';
import { PG_BOSS_SCHEMA } from '../../src/utils/pgBossSchema';
import { FileStorage } from '@flystorage/file-storage';
import FileService from '../../src/services/FileService';
import DatasetFileMappingService from '../../src/services/DatasetFileMappingService';
import { GdalCLI } from '../../src/utils/GdalCLI';
import { createSignedPath } from '../../src/utils/presigned-url';
import { getRawTableName, getReferenceTableName, sleep } from '../../src/utils/utils';
import { writableAssets } from '../assets';
import { buildZip } from '../zip';
import { extractZip } from '../../src/utils/zip';

// Use absolute path from package root
const vectorFilesPassPath = writableAssets('vector_files/pass');
const fakeId = '00000000-0000-0000-0000-000000000000';
const fileName = 'sample_point.geojson';

describe('Testing /files routes (local storage)', () => {
  let dataAdminAuthHeader: IncomingHttpHeaders;
  const setLocalStorageRootFolder = async (rootFolder: string) => {
    process.env.LOCAL_STORAGE_ROOT_FOLDER = rootFolder;
  };
  setLocalStorageRootFolder(vectorFilesPassPath);

  beforeAll(async () => {
    // Get data admin token
    const token = await getDataAdminToken();
    dataAdminAuthHeader = { Authorization: `Bearer ${token}` };
  });

  afterEach(() => {
    jest.restoreAllMocks();

    // Remove uploaded data
    const paths = fs.globSync(`${vectorFilesPassPath}/*/`);
    for (const path of paths) {
      fs.rmSync(path, { recursive: true });
    }
  });

  describe('POST /files', () => {
    beforeEach(() => {
      setLocalStorageRootFolder(vectorFilesPassPath);
    });
    it('uploads file and persists entity with correct path', async () => {
      const res = await request(app)
        .post('/files')
        .set(dataAdminAuthHeader)
        .attach('file', Buffer.from(fs.readFileSync(`${vectorFilesPassPath}/${fileName}`)), fileName);
      expect(res.statusCode).toBe(StatusCodes.CREATED);

      expect(res.body.files).toHaveLength(1);
      expect(res.body.skipped).toEqual([]);
      const [file] = res.body.files;
      expect(file.name).toBe(fileName);
      expect(file.metadata).toBeDefined();
      expect(file.metadata.epsg).toEqual(4326);
      expect(file.file_path).toBeDefined();
      expect(file.status).toBe(IngestionStatus.PENDING);

      expect(fs.existsSync(`${vectorFilesPassPath}/${file.file_path}`)).toBeTruthy();
    });

    it('Removes file entity and file from storage when upload fails', async () => {
      // Request should fail in extractMetadata function
      const res = await request(app).post('/files').set(dataAdminAuthHeader).attach('file', Buffer.from('bad data'), 'fail.gpkg');
      // Request fails
      expect(res.statusCode).toBe(StatusCodes.BAD_REQUEST);

      // Entity does not exist
      const dataSource = await getDataSource();
      const repo = dataSource.getRepository(FileEntity);
      const file = await repo.findOne({
        where: { name: 'fail.txt' },
      });
      expect(file).toBeNull();

      // File does not exist
      const matchingPaths = fs.globSync(`${vectorFilesPassPath}/*/*/*_fail.txt`);
      expect(matchingPaths.length).toBe(0);
    });

    it('skips metadata extraction for a non-spatial file when spatial=false', async () => {
      const nonSpatialName = 'methodology.pdf';
      // Bytes GDAL cannot read: this same upload is a 400 on the default (spatial) path.
      const res = await request(app)
        .post('/files?spatial=false')
        .set(dataAdminAuthHeader)
        .attach('file', Buffer.from('not a geospatial file at all'), nonSpatialName);

      expect(res.statusCode).toBe(StatusCodes.CREATED);
      const [file] = res.body.files;
      expect(file.name).toBe(nonSpatialName);
      expect(file.metadata).toBeNull();
      expect(file.file_path).toBeDefined();
      expect(file.status).toBe(IngestionStatus.PENDING);

      // The blob is retained: nothing threw, so the cleanup path in the controller never ran.
      expect(fs.existsSync(`${vectorFilesPassPath}/${file.file_path}`)).toBeTruthy();
    });

    it('extracts metadata when spatial is absent or explicitly true', async () => {
      const extractSpy = jest.spyOn(FileService.prototype, 'extractMetadata');

      // Distinct upload names: file_path keys have second resolution and are unique, so reusing
      // one name for both requests would collide with a 409.
      const cases: [string, string][] = [
        ['/files', 'spatial_default.geojson'],
        ['/files?spatial=true', 'spatial_explicit.geojson'],
      ];
      for (const [url, uploadName] of cases) {
        const res = await request(app)
          .post(url)
          .set(dataAdminAuthHeader)
          .attach('file', Buffer.from(fs.readFileSync(`${vectorFilesPassPath}/${fileName}`)), uploadName);
        expect(res.statusCode).toBe(StatusCodes.CREATED);
        expect(res.body.files[0].metadata.epsg).toEqual(4326);
      }

      // Guards against reading the param with `!!`, which would make an absent `spatial` skip extraction.
      expect(extractSpy).toHaveBeenCalledTimes(2);
    });

    // The upload and the GDAL probe can take minutes: a request transaction held across them sits idle
    // in transaction and is terminated by idle_in_transaction_session_timeout (QueryRunnerAlreadyReleasedError).
    it('holds no request transaction while the upload is probed', async () => {
      const extractSpy = jest.spyOn(FileService.prototype, 'extractMetadata');
      const res = await request(app)
        .post('/files')
        .set(dataAdminAuthHeader)
        .attach('file', Buffer.from(fs.readFileSync(`${vectorFilesPassPath}/${fileName}`)), 'no_request_transaction.geojson');
      expect(res.statusCode).toBe(StatusCodes.CREATED);

      const [requestData] = extractSpy.mock.calls[0]!;
      expect(requestData.entityManager.queryRunner).toBeUndefined();
    });

    describe('with a ZIP', () => {
      const raster = fs.readFileSync(path.join(__dirname, '../assets/raster/ph_0-10cm_4326.tif'));
      const points = fs.readFileSync(`${vectorFilesPassPath}/${fileName}`);
      const upload = async (entries: Record<string, Buffer | string>, query = '') =>
        request(app)
          .post(`/files${query}`)
          .set(dataAdminAuthHeader)
          .attach('file', await buildZip(entries), 'upload.zip');
      // Paths in the storage of the blobs of an upload, by the end of their key
      const stored = (suffix: string) => fs.globSync(`${vectorFilesPassPath}/*/*/*${suffix}`);

      it('creates a File per raster, named after its path, and deletes the ZIP', async () => {
        const res = await upload({ 'db/clay/0-5cm.tif': raster, 'db/sand/0-5cm.tif': raster, 'db/silt.sdat': 'x' });
        expect(res.statusCode).toBe(StatusCodes.CREATED);

        const { files, skipped } = res.body;
        expect(files.map((file: any) => file.name)).toEqual(['db/clay/0-5cm.tif', 'db/sand/0-5cm.tif']);
        expect(skipped).toEqual(['db/silt.sdat']);
        expect(new Set(files.map((file: any) => file.id)).size).toBe(2);
        for (const file of files) {
          expect(file.metadata).toMatchObject({ is_raster: true, epsg: 4326, size_bytes: raster.length });
          expect(fs.readFileSync(`${vectorFilesPassPath}/${file.file_path}`)).toEqual(raster);
        }
        expect(stored('upload.zip')).toEqual([]);
      });

      it('creates a File per vector file', async () => {
        const res = await upload({ 'italy.geojson': points, 'france.geojson': points });
        expect(res.statusCode).toBe(StatusCodes.CREATED);
        expect(res.body.files.map((file: any) => [file.name, file.metadata.is_raster])).toEqual([
          ['france.geojson', false],
          ['italy.geojson', false],
        ]);
      });

      it('reads a table of evenly spaced points as a vector file, which GDAL also opens as a raster', async () => {
        const grid = 'longitude,latitude,clay\n10,45,1\n11,45,2\n12,45,3\n10,46,4\n11,46,5\n12,46,6\n';
        const res = await upload({ 'grid.csv': grid, 'scattered.csv': 'longitude,latitude,clay\n10.2,45.1,1\n11.7,46.4,2\n' });
        expect(res.statusCode).toBe(StatusCodes.CREATED);
        expect(res.body.files).toMatchObject([
          { name: 'grid.csv', metadata: { is_raster: false, driver: 'CSV', size_bytes: grid.length } },
          { name: 'scattered.csv', metadata: { is_raster: false, driver: 'CSV' } },
        ]);
      });

      it('keeps the accents in the name of the ZIP', async () => {
        const zip = await buildZip({ 'italy.geojson': points });
        const res = await request(app).post('/files').set(dataAdminAuthHeader).attach('file', zip, 'Forêt.zip');
        expect(res.statusCode).toBe(StatusCodes.CREATED);
        expect(res.body.files.map((file: any) => file.name)).toEqual(['Forêt.zip']);
      });

      it('keeps the ZIP as the File when it holds a single vector source', async () => {
        const res = await upload({ 'italy.geojson': points, 'README.txt': 'x' });
        expect(res.statusCode).toBe(StatusCodes.CREATED);
        expect(res.body.files.map((file: any) => file.name)).toEqual(['upload.zip']);
        expect(res.body.skipped).toEqual(['README.txt']);
        expect(stored('upload.zip')).toHaveLength(1);
      });

      it('unpacks a single vector file that is in a folder', async () => {
        const res = await upload({ 'eu/italy.geojson': points });
        expect(res.statusCode).toBe(StatusCodes.CREATED);
        expect(res.body.files).toMatchObject([{ name: 'eu/italy.geojson', metadata: { is_raster: false } }]);
      });

      it('passes over the ._ copies macOS makes', async () => {
        const res = await upload({ '._italy.geojson': 'x', 'italy.geojson': points });
        expect(res.statusCode).toBe(StatusCodes.CREATED);
        expect(res.body.files).toMatchObject([{ name: 'upload.zip', metadata: { is_raster: false } }]);
      });

      it('passes over the ~$ lock files Excel makes', async () => {
        const workbook = fs.readFileSync(`${vectorFilesPassPath}/excel.xlsx`);
        // Listed after its lock file, which would be read instead
        const res = await upload({ '~$été.xlsx': 'x', 'été.xlsx': workbook });
        expect(res.statusCode).toBe(StatusCodes.CREATED);
        expect(res.body).toMatchObject({ files: [{ name: 'upload.zip', metadata: { driver: 'XLSX' } }], skipped: [] });
      });

      it('refuses a ZIP with a bad entry name', async () => {
        const zip = await buildZip({ 'aa/b.geojson': points });
        for (let at = zip.indexOf('aa/b'); at >= 0; at = zip.indexOf('aa/b')) zip.write('../b', at);
        const res = await request(app).post('/files').set(dataAdminAuthHeader).attach('file', zip, 'upload.zip');
        expect(res.statusCode).toBe(StatusCodes.BAD_REQUEST);
        expect(res.body.detail).toContain('Failed to extract ZIP file');
      });

      it('does not open a non-spatial ZIP', async () => {
        const res = await upload({ 'a.tif': raster, 'b.tif': raster }, '?spatial=false');
        expect(res.statusCode).toBe(StatusCodes.CREATED);
        expect(res.body.files.map((file: any) => file.name)).toEqual(['upload.zip']);
      });

      it('creates nothing when one of its files cannot be read, and names it', async () => {
        const res = await upload({ 'db/good.tif': raster, 'db/broken.tif': 'not a raster' });
        expect(res.statusCode).toBe(StatusCodes.BAD_REQUEST);
        expect(res.body.detail).toContain('db/broken.tif');

        const repo = (await getDataSource()).getRepository(FileEntity);
        expect(await repo.existsBy({ name: 'db/good.tif' })).toBe(false);
        expect(stored('good.tif')).toEqual([]);
        expect(stored('broken.tif')).toEqual([]);
      });

      it('loads the columns and the CRS of a shapefile whose parts differ in case', async () => {
        const extracted = fs.mkdtempSync(path.join(os.tmpdir(), 'zip-upload-'));
        await extractZip(`${vectorFilesPassPath}/shp_and_csv.zip`, { dir: extracted });
        const part = (extension: string) => fs.readFileSync(path.join(extracted, `soil_points.${extension}`));
        const res = await upload({ 'Soil.shp': part('shp'), 'Soil.shx': part('shx'), 'soil.dbf': part('dbf'), 'soil.prj': part('prj') });
        fs.rmSync(extracted, { recursive: true });
        expect(res.statusCode).toBe(StatusCodes.CREATED);

        const [file] = res.body.files;
        expect(file).toMatchObject({ name: 'Soil.shp', metadata: { epsg: 4326 } });
        // Its names are checked too, as a disk that takes no notice of case would hide a wrong one
        const names: string[] = [];
        const zipfile = await yauzl.openPromise(`${vectorFilesPassPath}/${file.file_path}`);
        for await (const entry of zipfile.eachEntry()) names.push(entry.fileName);
        expect(names.sort()).toEqual(['Soil.dbf', 'Soil.prj', 'Soil.shp', 'Soil.shx']);
      });

      const expectNoFile = async (name: string) => {
        expect(await (await getDataSource()).getRepository(FileEntity).existsBy({ name })).toBe(false);
        expect(stored(path.basename(name))).toEqual([]);
      };

      it('creates nothing when the caller hangs up while its files are read', async () => {
        const zip = await buildZip({ 'hung-up/first.tif': raster, 'hung-up/second.tif': raster });
        const pending = request(app).post('/files').set(dataAdminAuthHeader).attach('file', zip, 'upload.zip');
        const extractMetadata = FileService.prototype.extractMetadata;
        jest.spyOn(FileService.prototype, 'extractMetadata').mockImplementation(async function (this: FileService, requestData, ...file) {
          const signal = requestData.signal!;
          const aborted = signal.aborted || once(signal, 'abort');
          pending.abort();
          await aborted;
          return extractMetadata.call(this, requestData, ...file);
        });
        await expect(pending).rejects.toThrow('Aborted');

        // Deleted last, whether or not the Files are created
        while (stored('upload.zip').length > 0) await sleep(20);
        await expectNoFile('hung-up/first.tif');
        await expectNoFile('hung-up/second.tif');
      });

      it('unpacks no further once the caller has hung up', async () => {
        fs.mkdirSync(`${vectorFilesPassPath}/2026/12`, { recursive: true });
        const zip = await buildZip({ 'hung-up/first.tif': raster, 'hung-up/second.tif': raster });
        fs.writeFileSync(`${vectorFilesPassPath}/2026/12/upload.zip`, zip);

        const caller = new AbortController();
        const write = FileStorage.prototype.write;
        const writeSpy = jest.spyOn(FileStorage.prototype, 'write').mockImplementation(async function (this: FileStorage, ...args) {
          await write.apply(this, args);
          caller.abort();
        });
        const requestData = { entityManager: await getEntityManager(), entitlements: {}, signal: caller.signal };
        const created = new FileService().createFiles(requestData, { name: 'upload.zip', file_path: '2026/12/upload.zip' });

        await expect(created).rejects.toThrow('aborted');
        expect(writeSpy).toHaveBeenCalledTimes(1);
        await expectNoFile('hung-up/first.tif');
      });
    });

    it('rejects a non-boolean spatial parameter', async () => {
      const res = await request(app).post('/files?spatial=maybe').set(dataAdminAuthHeader).attach('file', Buffer.from('x'), 'x.txt');
      expect(res.statusCode).toBe(StatusCodes.BAD_REQUEST);
    });

    it('rejects invalid multipart field', async () => {
      const res = await request(app).post('/files').set(dataAdminAuthHeader).attach('wrong', Buffer.from('x'), 'x.txt');
      expect(res.statusCode).toBe(StatusCodes.BAD_REQUEST);
    });

    it('should return 401 Unauthorized when no token is provided', async () => {
      const res = await request(app).post('/files').attach('file', Buffer.from('x'), 'x.txt');
      expect(res.statusCode).toBe(StatusCodes.UNAUTHORIZED);
    });
  });

  describe('GET /files/:fileId', () => {
    it('should retrieve an existing file successfully (200)', async () => {
      // First create a file
      const name = 'test_filename.txt';
      const file = await addFile(name);

      // Now retrieve it
      const res = await request(app).get(`/files/${file.slug}`).set(dataAdminAuthHeader);
      expect(res.statusCode).toBe(StatusCodes.OK);
      expect(res.body.name).toEqual(name);
    });

    it('should return 404 when file does not exist', async () => {
      const res = await request(app).get(`/files/${fakeId}`).set(dataAdminAuthHeader);

      expect(res.statusCode).toBe(StatusCodes.NOT_FOUND);
    });

    it('should return 401 Unauthorized when no token is provided', async () => {
      const res = await request(app).get(`/files/${fakeId}`);

      expect(res.statusCode).toBe(StatusCodes.UNAUTHORIZED);
    });
  });

  describe('GET /files/:fileId/measurement-types', () => {
    const stageLongFile = async (name: string): Promise<string> => {
      setLocalStorageRootFolder(vectorFilesPassPath);
      const upload = await request(app)
        .post('/files')
        .set(dataAdminAuthHeader)
        .attach('file', Buffer.from(fs.readFileSync(`${vectorFilesPassPath}/${name}`)), name);
      expect(upload.statusCode).toBe(StatusCodes.CREATED);
      await new FileService().longStage({ entityManager: await getEntityManager(), entitlements: {} }, upload.body.files[0].id);
      return upload.body.files[0].id;
    };

    it('splits the measurement types by every role column given', async () => {
      const fileId = await stageLongFile('long_local_codes.csv');

      // Two laboratories measured each of the four properties
      const res = await request(app)
        .get(`/files/${fileId}/measurement-types`)
        .query({ property_col: 'det', value_col: 'conc', unit_col: 'um', laboratory_method_col: 'lab' })
        .set(dataAdminAuthHeader);

      expect(res.statusCode).toBe(StatusCodes.OK);
      const types: { match: Record<string, string | null>; row_count: number }[] = res.body.measurement_types;
      expect(types).toHaveLength(8);
      expect(types.filter(t => t.match.property === 'pH_H2O').map(t => [t.match, t.row_count])).toEqual([
        [{ property: 'pH_H2O', unit: '-', laboratory_method: 'LAB_A' }, 2],
        [{ property: 'pH_H2O', unit: '-', laboratory_method: 'LAB_B' }, 1],
      ]);
    });

    it('should return 400 when neither a property column nor a property for the file is given', async () => {
      const file = await addFile('no_property_role.csv');

      const res = await request(app).get(`/files/${file.slug}/measurement-types`).query({ value_col: 'conc' }).set(dataAdminAuthHeader);

      expect(res.statusCode).toBe(StatusCodes.BAD_REQUEST);
    });

    it('should return 400 when the value column is not given', async () => {
      const file = await addFile('no_value_role.csv');

      const res = await request(app).get(`/files/${file.slug}/measurement-types`).query({ property_col: 'det' }).set(dataAdminAuthHeader);

      expect(res.statusCode).toBe(StatusCodes.BAD_REQUEST);
    });

    it('should return 401 Unauthorized when no token is provided', async () => {
      const res = await request(app).get(`/files/${fakeId}/measurement-types`).query({ property_col: 'det', value_col: 'conc' });

      expect(res.statusCode).toBe(StatusCodes.UNAUTHORIZED);
    });
  });

  describe('DELETE /files/:fileId', () => {
    it('should delete an existing file successfully (204)', async () => {
      const file = await addFile('to_delete.txt');

      const res = await request(app).delete(`/files/${file.slug}`).set(dataAdminAuthHeader);
      expect(res.statusCode).toBe(StatusCodes.NO_CONTENT);
      expect(fs.existsSync(`${vectorFilesPassPath}/${file.file_path}`)).toBeFalsy();
    });
  });

  describe('GET /files/:fileId/download', () => {
    beforeEach(() => {
      setLocalStorageRootFolder(vectorFilesPassPath);
    });

    it('should retrieve an existing file successfully (200)', async () => {
      const json = '{"this": "must be valid JSON due to content-type detection"}';
      const mockStream = Readable.from([json]);

      jest.spyOn(FileStorage.prototype, 'read').mockResolvedValue(mockStream);
      // First create a file
      const file = await addFile(fileName);

      // Now retrieve it
      const res = await request(app).get(`/files/${file.slug}/download`).set(dataAdminAuthHeader);
      expect(res.statusCode).toBe(StatusCodes.OK);
      expect(res.text).toBe(json);
    });

    it('should raise error on stream error', async () => {
      const errorStream = new Readable({
        read() {
          this.destroy(new Error('Stream failed'));
        },
      });

      jest.spyOn(FileStorage.prototype, 'read').mockResolvedValue(errorStream);
      // First create a file
      const file = await addFile(fileName);

      // Now retrieve it
      const res = await request(app).get(`/files/${file.slug}/download`).set(dataAdminAuthHeader);
      expect(res.statusCode).toBe(StatusCodes.INTERNAL_SERVER_ERROR);
      expect(res.body.detail).toBe('Stream failed');
    });

    it('should return 404 when file does not exist', async () => {
      const res = await request(app).get(`/files/${fakeId}/download`).set(dataAdminAuthHeader);

      expect(res.statusCode).toBe(StatusCodes.NOT_FOUND);
    });

    it('should return 401 Unauthorized when no token is provided', async () => {
      const res = await request(app).get(`/files/${fakeId}/download`);

      expect(res.statusCode).toBe(StatusCodes.UNAUTHORIZED);
    });
  });

  describe('PATCH /files/{fileId}', () => {
    beforeEach(() => {
      setLocalStorageRootFolder(vectorFilesPassPath);
    });
    it('uploads file and updates the epsg', async () => {
      const res = await request(app)
        .post('/files')
        .set(dataAdminAuthHeader)
        .attach('file', Buffer.from(fs.readFileSync(`${vectorFilesPassPath}/${fileName}`)), fileName);
      expect(res.statusCode).toBe(StatusCodes.CREATED);
      const [file] = res.body.files;
      expect(file.metadata).toBeDefined();
      expect(file.metadata.epsg).toEqual(4326);

      const epsg = 3857;
      const patchRes = await request(app).patch(`/files/${file.id}`).set(dataAdminAuthHeader).send({ epsg });
      expect(patchRes.statusCode).toBe(StatusCodes.OK);
      expect(patchRes.body.metadata).toBeDefined();
      expect(patchRes.body.metadata.epsg).toEqual(epsg);
      expect(patchRes.body.metadata.crs_source).toEqual('supplied');
      // The same corners, now read as metres: a few metres from 0,0
      expect(patchRes.body.metadata.georeference).toEqual(file.metadata.georeference);
      for (const [lon, lat] of patchRes.body.metadata.georeference_wgs84) {
        expect(Math.abs(lon)).toBeLessThan(0.001);
        expect(Math.abs(lat)).toBeLessThan(0.001);
      }

      const removedRes = await request(app).patch(`/files/${file.id}`).set(dataAdminAuthHeader).send({ epsg: null });
      expect(removedRes.statusCode).toBe(StatusCodes.OK);
      // Read again, so that what is checked is what was stored: the CRS read from the file is back
      const { body: stored } = await request(app).get(`/files/${file.id}`).set(dataAdminAuthHeader);
      expect(stored.metadata).toEqual(file.metadata);
    });

    describe('of a file past its upload', () => {
      const supplied = { is_raster: false, epsg: 32632, crs_source: 'supplied' };
      let fileCount = 0;

      const fileWith = async (status: IngestionStatus, metadata: object) => {
        const file = await addFile(`patched_crs_${++fileCount}`);
        const repo = (await getDataSource()).getRepository(FileEntity);
        await repo.update({ id: file.id }, { status, metadata: metadata as FileEntity['metadata'] & object });
        return file;
      };
      const patchCrs = (file: FileEntity, epsg: number | null) =>
        request(app).patch(`/files/${file.slug}`).set(dataAdminAuthHeader).send({ epsg });
      const stored = async (file: FileEntity) => (await request(app).get(`/files/${file.slug}`).set(dataAdminAuthHeader)).body;

      it.each([
        ['remove the CRS', supplied, null],
        ['replace the CRS', supplied, 32633],
        ['replace a custom CRS, which has no EPSG code,', { is_raster: true, wkt: 'PROJCRS["custom"]', crs_source: 'inferred' }, 32633],
      ])('refuses to %s of a loaded file', async (_, metadata, epsg) => {
        const file = await fileWith(IngestionStatus.LOADED, metadata);

        expect((await patchCrs(file, epsg)).statusCode).toBe(StatusCodes.CONFLICT);

        expect((await stored(file)).metadata).toEqual(metadata);
      });

      it('gives a CRS to a loaded file that has none, once', async () => {
        const file = await fileWith(IngestionStatus.LOADED, { is_raster: false });

        expect((await patchCrs(file, 32632)).statusCode).toBe(StatusCodes.OK);
        // The same request sent again, as after a lost answer
        expect((await patchCrs(file, 32632)).statusCode).toBe(StatusCodes.OK);
        expect((await patchCrs(file, 32633)).statusCode).toBe(StatusCodes.CONFLICT);

        expect(await stored(file)).toMatchObject({ status: IngestionStatus.LOADED, metadata: supplied });
      });

      it.each([
        ['replaced', 32633, IngestionStatus.STAGED],
        ['removed', null, IngestionStatus.STAGED],
        ['replaced after a staging that stopped halfway', 32633, IngestionStatus.ONGOING],
      ])('has a staged file staged again once its CRS is %s', async (_, epsg, status) => {
        const file = await fileWith(status, supplied);

        const res = await patchCrs(file, epsg);

        expect(res.statusCode).toBe(StatusCodes.OK);
        expect(res.body.status).toBe(IngestionStatus.PENDING);
        expect((await stored(file)).status).toBe(IngestionStatus.PENDING);
      });

      it('drops the staged records of a file whose CRS is replaced', async () => {
        const file = await fileWith(IngestionStatus.STAGED, supplied);
        const tables = [getRawTableName(file.id), getReferenceTableName(file.id)];
        const dataSource = await getDataSource();
        const existing = async () => {
          const rows: { table_name: string }[] = await dataSource.query(
            'SELECT table_name FROM information_schema.tables WHERE table_schema = $1 AND table_name = ANY($2)',
            [process.env.POSTGRES_SCHEMA, tables],
          );
          return rows.length;
        };
        for (const table of tables) await dataSource.query(`CREATE TABLE "${process.env.POSTGRES_SCHEMA}"."${table}" (id int)`);
        expect(await existing()).toBe(2);

        await patchCrs(file, 32633);

        expect(await existing()).toBe(0);
      });

      it.each([
        ["puts back the file's own CRS", fileName, 4326],
        ['leaves none when the file can no longer be read', 'gone.geojson', undefined],
      ])('%s, for one supplied before that was kept', async (_, filePath, epsg) => {
        const file = await fileWith(IngestionStatus.PENDING, supplied);
        await (await getDataSource()).getRepository(FileEntity).update({ id: file.id }, { file_path: filePath });

        const res = await patchCrs(file, null);

        expect(res.statusCode).toBe(StatusCodes.OK);
        expect(res.body.metadata.epsg).toBe(epsg);
      });

      it('reads the file before it takes the lock that other requests on the dataset wait for', async () => {
        const file = await fileWith(IngestionStatus.PENDING, supplied);
        await (await getDataSource()).getRepository(FileEntity).update({ id: file.id }, { file_path: fileName });
        const read = jest.spyOn(GdalCLI, 'ogrinfo');
        const lock = jest.spyOn(DatasetFileMappingService, 'assertNoDatasetJob');

        await patchCrs(file, null);

        expect(read).toHaveBeenCalledTimes(1);
        expect(read.mock.invocationCallOrder[0]).toBeLessThan(lock.mock.invocationCallOrder[0]!);
      });

      it('leaves a staged file as it is when its CRS stays the same', async () => {
        const file = await fileWith(IngestionStatus.STAGED, supplied);

        expect((await patchCrs(file, 32632)).body.status).toBe(IngestionStatus.STAGED);
      });

      describe('while a job runs', () => {
        const jobIds: string[] = [];
        const addJob = async (queue: JobQueues, data: object) => {
          const [{ id }] = await (
            await getDataSource()
          ).query(`INSERT INTO ${PG_BOSS_SCHEMA}.job (name, data, state) VALUES ($1, $2, 'active') RETURNING id`, [queue, data]);
          jobIds.push(id);
        };

        afterEach(async () => {
          await (await getDataSource()).query(`DELETE FROM ${PG_BOSS_SCHEMA}.job WHERE id = ANY($1)`, [jobIds.splice(0)]);
        });

        it('refuses it for a file being staged', async () => {
          const file = await fileWith(IngestionStatus.ONGOING, supplied);
          await addJob(JobQueues.FILE_TO_DB, { file_id: file.slug });

          expect((await patchCrs(file, null)).statusCode).toBe(StatusCodes.CONFLICT);

          expect(await stored(file)).toMatchObject({ status: IngestionStatus.ONGOING, metadata: supplied });
        });

        it('refuses it for a file of a dataset being loaded', async () => {
          const file = await fileWith(IngestionStatus.STAGED, supplied);
          const dataset = await addDataset(`patched-crs-${fileCount}`, [0, 0, 1, 1]);
          const mapping = await addDatasetFileMapping(dataset.id, (await addDataMapping({})).id);
          await (await getDataSource()).getRepository(DatasetFileMappingEntity).update({ id: mapping.id }, { file_id: file.id });
          await addJob(JobQueues.BULK_LOAD, { dataset_id: dataset.slug });

          expect((await patchCrs(file, 32633)).statusCode).toBe(StatusCodes.CONFLICT);

          expect(await stored(file)).toMatchObject({ status: IngestionStatus.STAGED, metadata: supplied });
        });
      });
    });
  });

  describe('POST /files — multer fileSize limit (Subtask 3, end-to-end)', () => {
    const originalMaxUploadSizeMB = process.env.MAX_UPLOAD_SIZE_MB;

    afterEach(() => {
      if (originalMaxUploadSizeMB === undefined) {
        delete process.env.MAX_UPLOAD_SIZE_MB;
      } else {
        process.env.MAX_UPLOAD_SIZE_MB = originalMaxUploadSizeMB;
      }
    });

    // MAX_UPLOAD_SIZE_MB is read once, at app startup, into multer's `limits.fileSize` (see
    // middlewares/openapi.ts) — so exercising a different limit requires a freshly imported app.
    // The upload also omits a Content-Length header (a plain Readable has no known length, so
    // superagent falls back to chunked transfer-encoding), bypassing uploadSizeLimit's earlier
    // Content-Length gate and proving multer's own limit is the authoritative backstop.
    it('rejects an oversized file with 413 via multer, independent of the Content-Length gate', async () => {
      process.env.MAX_UPLOAD_SIZE_MB = '1';
      jest.resetModules();
      const { app: freshApp } = await import('../../src/app');
      const { destroyDataSource } = await import('../../src/utils/data-source');

      try {
        const oversized = Buffer.alloc(2 * 1024 * 1024, 'a');
        const res = await request(freshApp)
          .post('/files')
          .set(dataAdminAuthHeader)
          .attach('file', Readable.from([oversized]), 'big.geojson');

        expect(res.statusCode).toBe(StatusCodes.REQUEST_TOO_LONG);
      } finally {
        await destroyDataSource();
      }
    });
  });
});

describe('Testing /download route', () => {
  const filePath = 'test-file';

  afterEach(() => {
    const dir = process.env.LOCAL_STORAGE_ROOT_FOLDER!;
    try {
      fs.unlinkSync(path.join(dir, filePath));
    } catch {
      // Ignore error if file does not exist
    }
  });

  it('should return 400 (bad request) if no token is provided', async () => {
    const storage = FileService.getStorageEngine();
    await storage.write(filePath, 'some content');

    const response = await request(app).get(`/downloads/${filePath}`);
    expect(response.status).toBe(StatusCodes.BAD_REQUEST);
  });

  it('should return 401 (unauthorized) if invalid token is provided ', async () => {
    const invalidToken = 'invalidtoken';

    const storage = FileService.getStorageEngine();
    await storage.write(filePath, 'some content');

    const response = await request(app).get(`/downloads/${filePath}?token=${invalidToken}`);
    expect(response.status).toBe(StatusCodes.UNAUTHORIZED);
  });

  it('should return 200 (ok) if valid token is provided ', async () => {
    const storage = FileService.getStorageEngine();
    await storage.write(filePath, 'some content');

    const validFilePath = createSignedPath(filePath);
    const response = await request(app).get(`/downloads/${validFilePath}`);
    expect(response.status).toBe(StatusCodes.OK);
  });

  it('should return 410 (gone) if expired token is provided ', async () => {
    const storage = FileService.getStorageEngine();
    await storage.write(filePath, 'some content');

    const expiredFilePath = createSignedPath(filePath, 1); // just one second of validity

    // wait for 2 seconds to ensure the token is expired
    await sleep(2000);

    const response = await request(app).get(`/downloads/${expiredFilePath}`);
    expect(response.status).toBe(StatusCodes.GONE);
  });

  it('should return correct content-type for a csv file', async () => {
    const filePath = 'test-file.csv';

    const storage = FileService.getStorageEngine();
    await storage.write(filePath, 'col1,col2\nval1,val2');

    const validFilePath = createSignedPath(filePath);

    const response = await request(app).get(`/downloads/${validFilePath}`);

    expect(response.status).toBe(StatusCodes.OK);
    expect(response.headers['content-type']).toContain('text/csv');

    const dir = process.env.LOCAL_STORAGE_ROOT_FOLDER!;
    fs.unlinkSync(path.join(dir, filePath));
  });
});
