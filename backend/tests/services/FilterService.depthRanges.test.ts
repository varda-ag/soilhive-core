import { describe, it, expect, beforeAll } from '@jest/globals';
import { createHash, randomUUID } from 'node:crypto';
import { IncomingHttpHeaders } from 'http';
import request from 'supertest';
import { StatusCodes } from 'http-status-codes';
import { app } from '../../src/app';
import FilterService, { computeFilterHash } from '../../src/services/FilterService';
import { FilterCriteria } from '../../src/interfaces/DatasetFilter';
import { RequestData } from '../../src/interfaces/RequestData';
import { getEntityManager } from '../../src/utils/data-source';
import { getPolygonFromBbox } from '../../src/utils/geometry';
import { getSuperAdminToken, makeFilter, STARTING_DEPTH_RANGE_SET } from '../helper';

/**
 * depth_ranges are checked against their Depth Range Set, and the set's id stamped, on both ways into
 * data_filters: POST /data-filters (createFilter) and createDerivedFilter. Reads never check again (ADR 0096).
 */

const AOI = getPolygonFromBbox([0, 0, 1, 1]);
const RANGE_0_30 = { min_depth: 0, max_depth: 30 };
const RANGE_30_100 = { min_depth: 30, max_depth: 100 };
const RANGE_200_OPEN = { min_depth: 200, max_depth: null };

/** Makes a new set with `edges` the active one, as the admin API will, and gives its id. */
const activateSet = async (edges: number[]): Promise<number> => {
  const em = await getEntityManager();
  await em.query(`UPDATE depth_range_sets SET is_active = false, superseded_at = now() WHERE is_active`);
  const [{ id }] = await em.query(
    `INSERT INTO depth_range_sets (edges, is_active, activated_at) VALUES ($1::smallint[], true, now()) RETURNING id`,
    [edges],
  );
  return id;
};

const derive = async (parameters: FilterCriteria) => {
  const em = await getEntityManager();
  const { geometryIds } = await makeFilter(em, AOI);
  return new FilterService().createDerivedFilter({ entityManager: em, entitlements: {} } as RequestData, {
    geometryIds,
    parameters,
    source: { fileId: randomUUID() },
  });
};

/** Parameters both write paths refuse, with part of the message. */
const REFUSED: [string, FilterCriteria, string][] = [
  ['a set id without depth_ranges', { depth_range_set_id: STARTING_DEPTH_RANGE_SET.id }, 'depth_range_set_id comes only with depth_ranges'],
  ['depth_ranges with min_depth', { depth_ranges: [RANGE_0_30], min_depth: 0 }, 'cannot be combined with min_depth or max_depth'],
  ['depth_ranges with a null max_depth', { depth_ranges: [RANGE_0_30], max_depth: null }, 'cannot be combined with min_depth or max_depth'],
  [
    'a range that is not one of the set',
    { depth_ranges: [RANGE_0_30, { min_depth: 0, max_depth: 5 }] },
    'depth_ranges 0-5 are not ranges of Depth Range Set 1 (edges 0, 30, 100, 200)',
  ],
  ['an open range that is not the last one', { depth_ranges: [{ min_depth: 100, max_depth: null }] }, 'depth_ranges 100- are not ranges'],
  ['an unknown set', { depth_ranges: [RANGE_0_30], depth_range_set_id: 999 }, 'Depth Range Set 999 does not exist'],
];

describe('depth_ranges on write', () => {
  let auth: IncomingHttpHeaders;
  beforeAll(async () => {
    auth = { Authorization: `Bearer ${await getSuperAdminToken()}` };
  });

  const post = (parameters: object) =>
    request(app)
      .post('/data-filters')
      .set(auth)
      .send({ parameters, geometries: [AOI] });

  describe('POST /data-filters', () => {
    it('stamps the active set when none is given, and stores the ranges as sent', async () => {
      const res = await post({ depth_ranges: [RANGE_30_100, null, RANGE_200_OPEN] });
      expect(res.statusCode).toBe(StatusCodes.CREATED);
      expect(res.body.filter.parameters).toEqual({
        depth_ranges: [RANGE_30_100, null, RANGE_200_OPEN],
        depth_range_set_id: STARTING_DEPTH_RANGE_SET.id,
      });
    });

    it.each(REFUSED)('refuses %s, storing nothing', async (_, parameters, message) => {
      const res = await post(parameters);
      expect(res.statusCode).toBe(StatusCodes.BAD_REQUEST);
      expect(res.body.detail).toContain(message);
      const em = await getEntityManager();
      expect(await em.query(`SELECT count(*)::int AS n FROM user_geometries`)).toEqual([{ n: 0 }]);
      expect(await em.query(`SELECT count(*)::int AS n FROM data_filters`)).toEqual([{ n: 0 }]);
    });

    it.each([
      ['an empty list', { depth_ranges: [] }],
      ['a depth that is not a whole number', { depth_ranges: [{ min_depth: 0, max_depth: 30.5 }] }],
      ['a range without max_depth', { depth_ranges: [{ min_depth: 0 }] }],
      ['a null set id', { depth_ranges: [RANGE_0_30], depth_range_set_id: null }],
    ])('refuses %s', async (_, parameters) => {
      expect((await post(parameters)).statusCode).toBe(StatusCodes.BAD_REQUEST);
    });

    it('keeps an older set when it is named, and checks against the active one when not', async () => {
      const newSetId = await activateSet([0, 20, 50]);

      const onOldSet = await post({ depth_ranges: [RANGE_30_100], depth_range_set_id: STARTING_DEPTH_RANGE_SET.id });
      expect(onOldSet.statusCode).toBe(StatusCodes.CREATED);
      expect(onOldSet.body.filter.parameters.depth_range_set_id).toBe(STARTING_DEPTH_RANGE_SET.id);

      const notOnNewSet = await post({ depth_ranges: [RANGE_30_100] });
      expect(notOnNewSet.statusCode).toBe(StatusCodes.BAD_REQUEST);
      expect(notOnNewSet.body.detail).toContain(`not ranges of Depth Range Set ${newSetId} (edges 0, 20, 50)`);

      const onNewSet = await post({ depth_ranges: [{ min_depth: 20, max_depth: 50 }] });
      expect(onNewSet.statusCode).toBe(StatusCodes.CREATED);
      expect(onNewSet.body.filter.parameters.depth_range_set_id).toBe(newSetId);
    });

    it('dedupes ranges in any order, with duplicates, with or without the active set named', async () => {
      const first = await post({ depth_ranges: [RANGE_30_100, null, RANGE_0_30] });
      const reordered = await post({ depth_ranges: [null, RANGE_0_30, RANGE_30_100, RANGE_0_30] });
      const named = await post({ depth_ranges: [RANGE_0_30, RANGE_30_100, null], depth_range_set_id: STARTING_DEPTH_RANGE_SET.id });
      const fewer = await post({ depth_ranges: [RANGE_0_30, RANGE_30_100] });
      expect(reordered.body.id).toBe(first.body.id);
      expect(named.body.id).toBe(first.body.id);
      expect(fewer.body.id).not.toBe(first.body.id);
    });

    it('makes two Filters of the same ranges under two sets', async () => {
      const onOldSet = await post({ depth_ranges: [RANGE_0_30] });
      const newSetId = await activateSet([0, 30, 60]);
      const onNewSet = await post({ depth_ranges: [RANGE_0_30] });
      expect(onNewSet.body.filter.parameters.depth_range_set_id).toBe(newSetId);
      expect(onNewSet.body.id).not.toBe(onOldSet.body.id);
      // and naming the old set still reaches the first Filter
      const oldSetNamed = await post({ depth_ranges: [RANGE_0_30], depth_range_set_id: STARTING_DEPTH_RANGE_SET.id });
      expect(oldSetNamed.body.id).toBe(onOldSet.body.id);
    });

    it('leaves a Filter without depth_ranges alone', async () => {
      const res = await post({ min_depth: 0, max_depth: 30 });
      expect(res.statusCode).toBe(StatusCodes.CREATED);
      expect(res.body.filter.parameters).toEqual({ min_depth: 0, max_depth: 30 });
    });
  });

  describe('createDerivedFilter', () => {
    it('stamps the active set when none is given', async () => {
      const filter = await derive({ depth_ranges: [RANGE_0_30, null] });
      expect(filter.filter.parameters).toEqual({ depth_ranges: [RANGE_0_30, null], depth_range_set_id: STARTING_DEPTH_RANGE_SET.id });
    });

    it('keeps an older set it is given', async () => {
      await activateSet([0, 20, 50]);
      const filter = await derive({ depth_ranges: [RANGE_30_100], depth_range_set_id: STARTING_DEPTH_RANGE_SET.id });
      expect(filter.filter.parameters.depth_range_set_id).toBe(STARTING_DEPTH_RANGE_SET.id);
    });

    // No OpenAPI validator in front of this path, so the service's own check refuses an empty list
    const refusedDerived: [string, FilterCriteria, string][] = [
      ...REFUSED,
      ['an empty list', { depth_ranges: [] }, 'depth_ranges must name at least one range'],
    ];
    it.each(refusedDerived)('refuses %s', async (_, parameters, message) => {
      await expect(derive(parameters)).rejects.toMatchObject({
        status: StatusCodes.BAD_REQUEST,
        message: expect.stringContaining(message),
      });
    });
  });

  describe('computeFilterHash', () => {
    it('hashes a Filter without depth_ranges as before they existed', () => {
      const parameters: FilterCriteria = { licenses: ['b', 'a'], min_depth: 0, max_depth: null, visibility: 'public' };
      const before = createHash('sha256')
        .update(
          JSON.stringify({
            geometry_ids: ['g1'],
            parameters: { licenses: ['a', 'b'], min_depth: 0, max_depth: null, visibility: 'public' },
          }),
        )
        .digest('hex');
      expect(computeFilterHash(['g1'], parameters)).toBe(before);
    });

    it('takes the ranges as a set, and the set id as part of the identity', () => {
      const hash = (parameters: FilterCriteria) => computeFilterHash(['g1'], parameters);
      const base = hash({ depth_ranges: [RANGE_0_30, null], depth_range_set_id: 1 });
      expect(hash({ depth_ranges: [null, RANGE_0_30, RANGE_0_30], depth_range_set_id: 1 })).toBe(base);
      expect(hash({ depth_ranges: [RANGE_0_30, null], depth_range_set_id: 2 })).not.toBe(base);
      expect(hash({ depth_ranges: [RANGE_0_30], depth_range_set_id: 1 })).not.toBe(base);
      expect(hash({ depth_ranges: [{ min_depth: 0, max_depth: null }, null], depth_range_set_id: 1 })).not.toBe(base);
    });
  });
});
