import { describe, it, expect, jest } from '@jest/globals';
import request from 'supertest';
import { StatusCodes } from 'http-status-codes';
import { EntityManager } from 'typeorm';
import { app } from '../../src/app';
import FilterLayerTileService from '../../src/services/FilterLayerTileService';
import { RequestData } from '../../src/interfaces/RequestData';
import { GISDataType } from '../../src/types/data';
import { getEntityManager } from '../../src/utils/data-source';
import {
  addCategory,
  addDataset,
  addDatasetLayer,
  addFeatures,
  addLayer,
  addObservations,
  addProcedure,
  addSoilProperty,
} from '../../src/utils/mock';

// Every SoilDataStorage the service builds reports its whole-filter vector layer listing here
const filterVectorLayers = jest.fn();
jest.mock('../../src/data-layer/SoilDataStorage', () => {
  const actual = jest.requireActual<typeof import('../../src/data-layer/SoilDataStorage')>('../../src/data-layer/SoilDataStorage');
  class SpiedSoilDataStorage extends actual.default {
    constructor() {
      super();
      const listLayers = this.filterVectorLayers;
      this.filterVectorLayers = (...args) => {
        filterVectorLayers(...args);
        return listLayers(...args);
      };
    }
  }
  return { ...actual, __esModule: true, default: SpiedSoilDataStorage };
});

describe('FilterLayerTileService.getTile', () => {
  it('is null for a client that went away, without a query', async () => {
    const query = jest.fn(async () => []);
    const controller = new AbortController();
    controller.abort();
    const requestData = {
      entityManager: { query } as unknown as EntityManager,
      entitlements: {},
      signal: controller.signal,
    } as RequestData;

    const tile = await new FilterLayerTileService().getTile(requestData, '00000000-0000-4000-8000-000000000000', 'ds:ph', {
      z: 0,
      x: 0,
      y: 0,
    });

    expect(tile).toBeNull();
    expect(query).not.toHaveBeenCalled();
  });

  it("checks a vector layer alone, without listing the filter's layers", async () => {
    const dataset = await addDataset('service tile dataset', [10, 45, 11, 46], GISDataType.POINT);
    const soilProperty = await addSoilProperty('service tile ph', (await addCategory('service tile category')).id);
    const [procedure, other] = [await addProcedure('service tile procedure'), await addProcedure('service other procedure')];
    const [feature] = await addFeatures(GISDataType.POINT, [[10.5, 45.5]]);
    const layer = await addLayer(undefined, '2020-05-01', 0, 10);
    await addObservations([5], procedure.id, (await addDatasetLayer(dataset.id, layer.id, feature!.id, soilProperty.id)).id);
    const aoi = {
      type: 'Polygon',
      coordinates: [
        [
          [10, 45],
          [11, 45],
          [11, 46],
          [10, 46],
          [10, 45],
        ],
      ],
    };
    const filterId = (
      await request(app)
        .post('/data-filters')
        .send({ parameters: {}, geometries: [aoi] })
    ).body.id;
    const requestData = { entityManager: await getEntityManager(), entitlements: {} } as RequestData;
    const getTile = (layerId: string) => new FilterLayerTileService().getTile(requestData, filterId, layerId, { z: 0, x: 0, y: 0 });

    expect(await getTile(`${dataset.slug}:${soilProperty.slug}:${procedure.slug}`)).toBeInstanceOf(Buffer);
    await expect(getTile(`${dataset.slug}:${soilProperty.slug}:${other.slug}`)).rejects.toMatchObject({
      status: StatusCodes.NOT_FOUND,
    });
    expect(filterVectorLayers).not.toHaveBeenCalled();
  });
});
