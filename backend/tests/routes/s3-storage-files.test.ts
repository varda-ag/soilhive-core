import { describe, it, expect, beforeAll } from '@jest/globals';
import { IncomingHttpHeaders } from 'http';
import path from 'path';
import request from 'supertest';
import fs from 'fs';
import os from 'os';
import { app } from '../../src/app';
import { getDataAdminToken } from '../helper';
import { IngestionStatus } from '../../src/types/data';
import { StatusCodes } from 'http-status-codes';
import { extractZip } from '../../src/utils/zip';
import FileService from '../../src/services/FileService';
import { buildZip } from '../zip';

// TODO: use custom file storage middleware for test purposes only

// Use absolute path from package root
const vectorFilesPassPath = path.join(__dirname, '../assets/vector_files/pass');
const fileName = 'sample_point.geojson';

describe('Testing /files routes (s3 storage)', () => {
  let dataAdminAuthHeader: IncomingHttpHeaders;
  const setS3TestEnv = () => {
    process.env.STORAGE_MODE = 's3';
  };
  setS3TestEnv();

  beforeAll(async () => {
    // Get data admin token
    const token = await getDataAdminToken();
    dataAdminAuthHeader = { Authorization: `Bearer ${token}` };
  });

  describe('S3 storage upload', () => {
    it('uploads file to s3', async () => {
      setS3TestEnv();
      const res = await request(app)
        .post('/files')
        .set(dataAdminAuthHeader)
        .attach('file', Buffer.from(fs.readFileSync(`${vectorFilesPassPath}/${fileName}`)), fileName);
      expect(res.statusCode).toBe(StatusCodes.CREATED);

      const [file] = res.body.files;
      expect(file.name).toBe(fileName);
      expect(file.metadata).toBeDefined();
      expect(file.file_path).toBeDefined();
      expect(file.status).toBe(IngestionStatus.PENDING);

      const fileService = new FileService();
      expect(await fileService.exists(file.file_path)).toBeTruthy();
    });

    it('unpacks a ZIP of a raster and of shapefiles', async () => {
      setS3TestEnv();
      const upload = async (entries: Record<string, Buffer>) =>
        request(app)
          .post('/files')
          .set(dataAdminAuthHeader)
          .attach('file', await buildZip(entries), 'upload.zip');

      const raster = fs.readFileSync(path.join(__dirname, '../assets/raster/ph_0-10cm_4326.tif'));
      const rasters = await upload({ 'db/clay.tif': raster });
      expect(rasters.statusCode).toBe(StatusCodes.CREATED);
      expect(rasters.body.files).toMatchObject([{ name: 'db/clay.tif', metadata: { is_raster: true } }]);

      const extracted = fs.mkdtempSync(path.join(os.tmpdir(), 'zip-upload-'));
      await extractZip(`${vectorFilesPassPath}/shp_and_csv.zip`, { dir: extracted });
      const parts = fs.readdirSync(extracted).filter(name => name.startsWith('soil_points.'));
      const shapefile = (folder: string) => parts.map(name => [`${folder}/${name}`, fs.readFileSync(path.join(extracted, name))]);
      const shapefiles = await upload(Object.fromEntries([...shapefile('france'), ...shapefile('italy')]));
      fs.rmSync(extracted, { recursive: true });
      expect(shapefiles.statusCode).toBe(StatusCodes.CREATED);
      expect(shapefiles.body.files).toMatchObject([
        { name: 'france/soil_points.shp', metadata: { driver: 'ESRI Shapefile', epsg: 4326 } },
        { name: 'italy/soil_points.shp', metadata: { driver: 'ESRI Shapefile', epsg: 4326 } },
      ]);
    });
  });
});
