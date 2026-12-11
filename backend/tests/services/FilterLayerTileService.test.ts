import { describe, it, expect, jest } from '@jest/globals';
import { EntityManager } from 'typeorm';
import FilterLayerTileService from '../../src/services/FilterLayerTileService';
import { RequestData } from '../../src/interfaces/RequestData';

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
});
