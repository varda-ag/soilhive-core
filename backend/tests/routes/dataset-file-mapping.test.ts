import { describe, it, expect, beforeEach } from '@jest/globals';
import { getDataAdminToken } from '../helper';
import request from 'supertest';
import { app } from '../../src/app';
import { StatusCodes } from 'http-status-codes';
import {
  addFile,
  addSyntheticIngestionData,
  syntheticIngestionDataOptions,
  addCategory,
  addSoilProperty,
  addUnitConversion,
} from '../../src/utils/mock';
import FileEntity from '../../src/entities/File';
import { IngestionStatus } from '../../src/types/data';
import { getDataSource } from '../../src/utils/data-source';

describe('Testing /datasets/{datasetId}/dataset-file-mapping routes', () => {
  let conversion_id: string;
  beforeEach(async () => {
    const category_id = (await addCategory('chemical')).id;
    const property_id = (await addSoilProperty('Iron', category_id)).id;
    conversion_id = (await addUnitConversion(property_id, 'mg/kg')).slug;
  });

  describe('POST /datasets/{datasetId}/dataset-file-mapping', () => {
    it('should create an empty dataset file mapping successfully (201)', async () => {
      const token = await getDataAdminToken();

      const datasetPayload = {
        name: 'New Unique Dataset',
        full_name: 'The Full Name Example',
      };

      const dataset = await request(app).post('/datasets').set('Authorization', `Bearer ${token}`).send(datasetPayload);

      const datasetFileMapping = await request(app)
        .post(`/datasets/${dataset.body.id}/dataset-file-mapping`)
        .set('Authorization', `Bearer ${token}`)
        .send({});

      expect(datasetFileMapping.statusCode).toBe(StatusCodes.CREATED);
      expect(datasetFileMapping.body.id).toBeDefined();
    });

    it('returns the placeholder a file already has, for a request sent again', async () => {
      const headers = { Authorization: `Bearer ${await getDataAdminToken()}` };
      const dataset = await request(app).post('/datasets').set(headers).send({ name: 'Added twice', full_name: 'Added twice' });
      const otherDataset = await request(app).post('/datasets').set(headers).send({ name: 'Added to both', full_name: 'Added to both' });
      const file = await addFile('added-twice');
      const add = (datasetId: string) =>
        request(app).post(`/datasets/${datasetId}/dataset-file-mapping`).set(headers).send({ fileID: file.slug });

      const first = await add(dataset.body.id);
      const again = await add(dataset.body.id);
      const inOtherDataset = await add(otherDataset.body.id);

      expect(again.statusCode).toBe(StatusCodes.CREATED);
      expect(again.body).toEqual({ id: first.body.id, fileID: file.slug });
      expect(inOtherDataset.body.id).not.toBe(first.body.id);
    });

    it('should create a dataset file mapping with mappingId (201)', async () => {
      const token = await getDataAdminToken();

      const datasetPayload = {
        name: 'New Unique Dataset',
        full_name: 'The Full Name Example',
      };

      const dataset = await request(app).post('/datasets').set('Authorization', `Bearer ${token}`).send(datasetPayload);

      const mappingsPayload = {
        iron: {
          property_id: 'iron',
          conversion_id,
        },
        upper_depth: 'top',
      };

      const mapping = await request(app).post('/mappings').set('Authorization', `Bearer ${token}`).send(mappingsPayload);

      const datasetFileMappingPayload = {
        mappingId: `${mapping.body.id}`,
      };

      const datasetFileMapping = await request(app)
        .post(`/datasets/${dataset.body.id}/dataset-file-mapping`)
        .set('Authorization', `Bearer ${token}`)
        .send(datasetFileMappingPayload);

      expect(datasetFileMapping.statusCode).toBe(StatusCodes.CREATED);
      expect(datasetFileMapping.body.mappingId).toBe(mapping.body.id);
    });

    it('should return 409 when creating a duplicate dataset file mapping', async () => {
      const token = await getDataAdminToken();

      const datasetPayload = {
        name: 'New Unique Dataset',
        full_name: 'The Full Name Example',
      };

      const dataset = await request(app).post('/datasets').set('Authorization', `Bearer ${token}`).send(datasetPayload);

      const mappingsPayload = {
        iron: {
          property_id: 'iron',
          conversion_id,
        },
        upper_depth: 'top',
      };

      const mapping = await request(app).post('/mappings').set('Authorization', `Bearer ${token}`).send(mappingsPayload);

      const file = await addFile('test-file');

      const datasetFileMappingPayload = {
        mappingId: mapping.body.id,
        fileID: file.slug,
      };

      // Create the first mapping successfully
      const firstMapping = await request(app)
        .post(`/datasets/${dataset.body.id}/dataset-file-mapping`)
        .set('Authorization', `Bearer ${token}`)
        .send(datasetFileMappingPayload);

      expect(firstMapping.statusCode).toBe(StatusCodes.CREATED);

      // Attempt to create a duplicate mapping with the same dataset, file, and mapping IDs
      const duplicateMapping = await request(app)
        .post(`/datasets/${dataset.body.id}/dataset-file-mapping`)
        .set('Authorization', `Bearer ${token}`)
        .send(datasetFileMappingPayload);

      expect(duplicateMapping.statusCode).toBe(StatusCodes.CONFLICT);
    });
  });

  describe('PATCH /datasets/{datasetId}/dataset-file-mapping', () => {
    it('should update a dataset file mapping (200)', async () => {
      const token = await getDataAdminToken();

      const datasetPayload = {
        name: 'New Unique Dataset',
        full_name: 'The Full Name Example',
      };

      const dataset = await request(app).post('/datasets').set('Authorization', `Bearer ${token}`).send(datasetPayload);

      const mappingsPayload = {
        iron: {
          property_id: 'iron',
          conversion_id,
        },
        upper_depth: 'top',
      };

      const mapping = await request(app).post('/mappings').set('Authorization', `Bearer ${token}`).send(mappingsPayload);

      // create with just the mapping id
      const datasetFileMapping = await request(app)
        .post(`/datasets/${dataset.body.id}/dataset-file-mapping`)
        .set('Authorization', `Bearer ${token}`)
        .send({
          mappingId: mapping.body.id,
        });

      expect(datasetFileMapping.statusCode).toBe(StatusCodes.CREATED);
      expect(datasetFileMapping.body.mappingId).toBe(mapping.body.id);

      const file = await addFile('test-file');

      // add the file id
      const datasetFileMappingUpdate = await request(app)
        .patch(`/datasets/${dataset.body.id}/dataset-file-mapping/${datasetFileMapping.body.id}`)
        .set('Authorization', `Bearer ${token}`)
        .send({
          fileID: file.slug,
        });

      expect(datasetFileMappingUpdate.statusCode).toBe(StatusCodes.OK);
      expect(datasetFileMappingUpdate.body.mappingId).toBe(mapping.body.id);
      expect(datasetFileMappingUpdate.body.fileID).toBe(file.slug);
    });

    describe('repointing a loaded file at a different mapping', () => {
      /** A dataset with one LOADED file mapped to `iron`, and a second mapping that declares `zinc` instead. */
      const setUpLoadedFile = async (isRaster: boolean) => {
        const token = await getDataAdminToken();
        const dataset = await request(app).post('/datasets').set('Authorization', `Bearer ${token}`).send({ name: 'Loaded file dataset' });
        const loaded = await request(app)
          .post('/mappings')
          .set('Authorization', `Bearer ${token}`)
          .send({ iron: { property_id: 'iron', conversion_id: conversion_id } });
        const edited = await request(app)
          .post('/mappings')
          .set('Authorization', `Bearer ${token}`)
          .send({ zinc: { property_id: 'zinc', conversion_id: conversion_id } });

        const file = await addFile(`loaded-file-${isRaster ? 'raster' : 'vector'}`);
        const dataSource = await getDataSource();
        await dataSource
          .getRepository(FileEntity)
          .update({ id: file.id }, { status: IngestionStatus.LOADED, metadata: { is_raster: isRaster } as FileEntity['metadata'] });

        const datasetFileMapping = await request(app)
          .post(`/datasets/${dataset.body.id}/dataset-file-mapping`)
          .set('Authorization', `Bearer ${token}`)
          .send({ mappingId: loaded.body.id, fileID: file.slug });

        const patch = (mappingId: string) =>
          request(app)
            .patch(`/datasets/${dataset.body.id}/dataset-file-mapping/${datasetFileMapping.body.id}`)
            .set('Authorization', `Bearer ${token}`)
            .send({ mappingId });
        const fileStatus = async () => (await dataSource.getRepository(FileEntity).findOneByOrFail({ id: file.id })).status;

        return { loadedMappingId: loaded.body.id as string, editedMappingId: edited.body.id as string, patch, fileStatus };
      };

      it('leaves a raster file LOADED when the mapping is unchanged', async () => {
        const { loadedMappingId, patch, fileStatus } = await setUpLoadedFile(true);

        const response = await patch(loadedMappingId);

        expect(response.statusCode).toBe(StatusCodes.OK);
        expect(await fileStatus()).toBe(IngestionStatus.LOADED);
      });

      it('refuses with 409 for a loaded vector file, whose staged records are gone', async () => {
        const { editedMappingId, patch, fileStatus } = await setUpLoadedFile(false);

        const response = await patch(editedMappingId);

        expect(response.statusCode).toBe(StatusCodes.CONFLICT);
        expect(await fileStatus()).toBe(IngestionStatus.LOADED);
      });

      it('refuses with 409 for a loaded raster file', async () => {
        const { editedMappingId, patch, fileStatus } = await setUpLoadedFile(true);

        const response = await patch(editedMappingId);

        expect(response.statusCode).toBe(StatusCodes.CONFLICT);
        expect(await fileStatus()).toBe(IngestionStatus.LOADED);
      });
    });
  });

  describe('GET /datasets/{datasetId}/dataset-file-mapping/{datasetFileMappingId}', () => {
    it('should get a specific dataset file mapping (200)', async () => {
      const token = await getDataAdminToken();

      const datasetPayload = {
        name: 'Dataset for GET test',
        full_name: 'Full Name for GET',
      };

      const dataset = await request(app).post('/datasets').set('Authorization', `Bearer ${token}`).send(datasetPayload);

      const datasetFileMapping = await request(app)
        .post(`/datasets/${dataset.body.id}/dataset-file-mapping`)
        .set('Authorization', `Bearer ${token}`)
        .send({
          iron: {
            property_id: 'iron',
            conversion_id,
          },
          upper_depth: 'top',
        });

      const getResponse = await request(app)
        .get(`/datasets/${dataset.body.id}/dataset-file-mapping/${datasetFileMapping.body.id}`)
        .set('Authorization', `Bearer ${token}`);

      expect(getResponse.statusCode).toBe(StatusCodes.OK);
      expect(getResponse.body.id).toBe(datasetFileMapping.body.id);
    });
    it('should return 404 for non-existent mapping (404)', async () => {
      const token = await getDataAdminToken();

      const datasetPayload = {
        name: 'Dataset for 404 test',
        full_name: 'Full Name for 404',
      };

      const dataset = await request(app).post('/datasets').set('Authorization', `Bearer ${token}`).send(datasetPayload);

      const getResponse = await request(app)
        .get(`/datasets/${dataset.body.id}/dataset-file-mapping/00000000-0000-0000-0000-000000000000`)
        .set('Authorization', `Bearer ${token}`);

      expect(getResponse.statusCode).toBe(StatusCodes.NOT_FOUND);
    });
  });

  describe('GET /datasets/{datasetId}/dataset-file-mapping', () => {
    it('should get all mappings for a dataset (200)', async () => {
      const token = await getDataAdminToken();

      const datasetPayload = {
        name: 'Dataset for GET all test',
        full_name: 'Full Name for GET all',
      };

      const dataset = await request(app).post('/datasets').set('Authorization', `Bearer ${token}`).send(datasetPayload);

      await request(app)
        .post(`/datasets/${dataset.body.id}/dataset-file-mapping`)
        .set('Authorization', `Bearer ${token}`)
        .send({
          iron: {
            property_id: 'iron',
            conversion_id,
          },
          upper_depth: 'top',
        });

      await request(app)
        .post(`/datasets/${dataset.body.id}/dataset-file-mapping`)
        .set('Authorization', `Bearer ${token}`)
        .send({
          aluminium: {
            property_id: 'aluminium',
            conversion_id,
          },
          upper_depth: 'top',
        });

      const getResponse = await request(app)
        .get(`/datasets/${dataset.body.id}/dataset-file-mapping`)
        .set('Authorization', `Bearer ${token}`);

      expect(getResponse.statusCode).toBe(StatusCodes.OK);
      expect(Array.isArray(getResponse.body)).toBe(true);
      expect(getResponse.body.length).toBe(2);
    });

    it('should filter mappings by fileId query parameter (200)', async () => {
      const token = await getDataAdminToken();

      const datasetPayload = {
        name: 'Dataset for fileId filter',
        full_name: 'Full Name for fileId filter',
      };

      const dataset = await request(app).post('/datasets').set('Authorization', `Bearer ${token}`).send(datasetPayload);

      const file = await addFile('filter-test-file');

      await request(app)
        .post(`/datasets/${dataset.body.id}/dataset-file-mapping`)
        .set('Authorization', `Bearer ${token}`)
        .send({ fileID: file.slug });

      const getResponse = await request(app)
        .get(`/datasets/${dataset.body.id}/dataset-file-mapping?fileId=${file.slug}`)
        .set('Authorization', `Bearer ${token}`);

      expect(getResponse.statusCode).toBe(StatusCodes.OK);
      expect(Array.isArray(getResponse.body)).toBe(true);
      expect(getResponse.body.length).toBeGreaterThanOrEqual(1);
      expect(getResponse.body[0].fileID).toBe(file.slug);
    });
  });

  describe('GET /datasets/{datasetId}/dataset-file-mapping/{datasetFileMappingId}/soil-data', () => {
    const mockId = '960ee487-a6bd-4da8-8ef0-da6ef23d0e80';

    it('should return 404 for non-existent datasetFileMappingId', async () => {
      const token = await getDataAdminToken();
      const res = await request(app)
        .get(`/datasets/wrong/dataset-file-mapping/${mockId}/soil-data`)
        .query({ limit: 10 })
        .set('Authorization', `Bearer ${token}`);
      expect(res.statusCode).toBe(StatusCodes.NOT_FOUND);
    });

    it('should return 400 when limit exceeds maximum (300)', async () => {
      const token = await getDataAdminToken();
      const res = await request(app)
        .get(`/datasets/id/dataset-file-mapping/${mockId}/soil-data`)
        .query({ limit: 300 })
        .set('Authorization', `Bearer ${token}`);
      expect(res.statusCode).toBe(StatusCodes.BAD_REQUEST);
    });

    it.each([
      ['record_id', 'ASC'],
      ['-record_id', 'DESC'],
      ['max_depth', 'ASC'],
      ['-max_depth', 'DESC'],
    ])('should sort results by sort=%s', async (sort, direction) => {
      const token = await getDataAdminToken();
      const { dataset, datasetFileMapping } = await addSyntheticIngestionData({
        ...syntheticIngestionDataOptions,
        createTable: true,
      });

      const res = await request(app)
        .get(`/datasets/${dataset.slug}/dataset-file-mapping/${datasetFileMapping.id}/soil-data`)
        .query({ limit: 100, sort })
        .set('Authorization', `Bearer ${token}`);

      expect(res.statusCode).toBe(StatusCodes.OK);
      const sortKey = sort.replace('-', '');
      const values = res.body.map((r: any) => Number(r[sortKey]));
      const expected = [...values].sort((a, b) => (direction === 'ASC' ? a - b : b - a));
      expect(values).toEqual(expected);
    });
  });
});
