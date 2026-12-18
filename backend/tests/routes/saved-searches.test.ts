import { beforeEach, describe, expect, it } from '@jest/globals';
import { StatusCodes } from 'http-status-codes';
import request from 'supertest';
import { app } from '../../src/app';
import { SAVED_SEARCH_MAX_PER_SUBJECT } from '../../src/types/SavedSearches';
import { getDataSource, getEntityManager } from '../../src/utils/data-source';
import { getSuperAdminToken, getUserToken } from '../helper';

const auth = (token: string) => ({ Authorization: `Bearer ${token}` });

const SQUARE = {
  type: 'Polygon',
  coordinates: [
    [
      [36.0, -0.4],
      [36.1, -0.4],
      [36.1, -0.3],
      [36.0, -0.3],
      [36.0, -0.4],
    ],
  ],
};

const OTHER_SQUARE = {
  type: 'Polygon',
  coordinates: [
    [
      [37.0, -1.4],
      [37.2, -1.4],
      [37.2, -1.2],
      [37.0, -1.2],
      [37.0, -1.4],
    ],
  ],
};

const FULL_CRITERIA = { soil_properties: ['ph'], data_types: ['point'] };
const COVERAGE_CRITERIA = { soil_properties: ['ph'] };

const BBOX = [35.9, -0.5, 36.2, -0.2];

const postFilter = async (token: string, geometry: object, parameters: object): Promise<string> => {
  const res = await request(app)
    .post('/data-filters')
    .set(auth(token))
    .send({ geometries: [geometry], parameters });
  expect(res.statusCode).toBe(StatusCodes.CREATED);
  return res.body.id;
};

const save = (token: string, body: object) => request(app).post('/saved-searches').set(auth(token)).send(body);
const list = (token: string) => request(app).get('/saved-searches').set(auth(token));
const read = (token: string, id: string) => request(app).get(`/saved-searches/${id}`).set(auth(token));
const change = (token: string, id: string, body: object) => request(app).patch(`/saved-searches/${id}`).set(auth(token)).send(body);
const remove = (token: string, id: string) => request(app).delete(`/saved-searches/${id}`).set(auth(token));

const areaOf = async (geometry: object): Promise<number> => {
  const [{ area }] = await (
    await getEntityManager()
  ).query(`SELECT ST_Area(ST_GeomFromGeoJSON($1)::geography) AS area`, [JSON.stringify(geometry)]);
  return area;
};

describe('Saved Searches', () => {
  let jane: string;
  let joe: string;
  let filterId: string;
  let coverageFilterId: string;
  let otherFilterId: string;
  let otherCoverageFilterId: string;

  const mapLink = (overrides: object = {}) => ({ filter_id: filterId, coverage_filter_id: coverageFilterId, bbox: BBOX, ...overrides });
  const otherMapLink = (overrides: object = {}) => ({
    filter_id: otherFilterId,
    coverage_filter_id: otherCoverageFilterId,
    bbox: [36.9, -1.5, 37.3, -1.1],
    ...overrides,
  });

  beforeEach(async () => {
    jane = getUserToken('jane-sub', 'jane@example.com');
    joe = getUserToken('joe-sub', 'joe@example.com');
    filterId = await postFilter(jane, SQUARE, FULL_CRITERIA);
    coverageFilterId = await postFilter(jane, SQUARE, COVERAGE_CRITERIA);
    otherFilterId = await postFilter(jane, OTHER_SQUARE, FULL_CRITERIA);
    otherCoverageFilterId = await postFilter(jane, OTHER_SQUARE, COVERAGE_CRITERIA);
  });

  describe('saving', () => {
    it("keeps the Map link under its trimmed name, with the Filter's area and criteria", async () => {
      const res = await save(jane, {
        name: '  Nakuru, pH ',
        map_link: mapLink({ selection_type: 'drawn-polygon', location_name: ' Nakuru, Kenya ', datasets: ['alpha', 'bravo', 'alpha'] }),
      });

      expect(res.statusCode).toBe(StatusCodes.CREATED);
      expect(res.body).toEqual({
        id: expect.any(String),
        name: 'Nakuru, pH',
        show_in_filter_panel: false,
        map_link: {
          filter_id: filterId,
          coverage_filter_id: coverageFilterId,
          bbox: BBOX,
          selection_type: 'drawn-polygon',
          location_name: 'Nakuru, Kenya',
          datasets: ['alpha', 'bravo'],
          all_datasets: false,
          search: '',
          coverage_map: null,
        },
        area_m2: expect.any(Number),
        parameters: FULL_CRITERIA,
        created_at: expect.stringMatching(/Z$/),
        updated_at: expect.stringMatching(/Z$/),
      });
      expect(res.body.area_m2).toBeCloseTo(await areaOf(SQUARE), 0);
    });

    it('keeps every param a Map link may carry', async () => {
      const res = await save(jane, {
        name: 'All of Kenya',
        show_in_filter_panel: true,
        map_link: mapLink({ selection_type: 'country', location_name: 'Kenya', all_datasets: true, search: 'iSDA', coverage_map: false }),
      });

      expect(res.statusCode).toBe(StatusCodes.CREATED);
      expect(res.body).toMatchObject({
        show_in_filter_panel: true,
        map_link: {
          selection_type: 'country',
          location_name: 'Kenya',
          datasets: [],
          all_datasets: true,
          search: 'iSDA',
          coverage_map: false,
        },
      });
    });

    it("takes another person's Filters, as a Map link may name them", async () => {
      const res = await save(joe, { name: "Jane's area", map_link: mapLink() });

      expect(res.statusCode).toBe(StatusCodes.CREATED);
      expect(res.body.map_link.filter_id).toBe(filterId);
    });

    it.each([
      ['filter_id', { filter_id: '00000000-0000-7000-8000-000000000000' }],
      ['coverage_filter_id', { coverage_filter_id: '00000000-0000-7000-8000-000000000000' }],
    ])('refuses a %s that names no Filter', async (_field, override) => {
      const res = await save(jane, { name: 'Gone', map_link: mapLink(override) });

      expect(res.statusCode).toBe(StatusCodes.NOT_FOUND);
      expect(res.body.detail).toBe('Filter 00000000-0000-7000-8000-000000000000 not found');
    });

    it.each([
      ['a blank name', { name: '   ', map_link: {} }, 'name must not be blank'],
      ['a name over 200 characters', { name: 'x'.repeat(201) }, undefined],
      ['a place name without a selection', { map_link: { location_name: 'Kenya' } }, 'location_name comes only with selection_type'],
      [
        'ticked Datasets with all of them',
        { map_link: { all_datasets: true, datasets: ['alpha'] } },
        'datasets comes only without all_datasets',
      ],
      ['an unknown selection type', { map_link: { selection_type: 'circle' } }, undefined],
      ['a bbox of three numbers', { map_link: { bbox: [1, 2, 3] } }, undefined],
      ['a param the Map link has not', { map_link: { zoom: 4 } }, undefined],
    ])('refuses %s', async (_case, override, detail) => {
      const { map_link: linkOverride, ...rest } = override as { map_link?: object };
      const res = await save(jane, { name: 'Nakuru', ...rest, map_link: mapLink(linkOverride) });

      expect(res.statusCode).toBe(StatusCodes.BAD_REQUEST);
      if (detail) {
        expect(res.body.detail).toBe(detail);
      }
    });

    it('keeps one per Filter for each person, and says which one', async () => {
      const first = await save(jane, { name: 'Nakuru', map_link: mapLink() });

      const again = await save(jane, { name: 'Nakuru again', map_link: mapLink({ bbox: [35, -1, 37, 1], datasets: ['alpha'] }) });

      expect(again.statusCode).toBe(StatusCodes.CONFLICT);
      expect(again.body.saved_search_id).toBe(first.body.id);
      expect((await list(jane)).body).toHaveLength(1);
      expect((await save(joe, { name: 'Nakuru', map_link: mapLink() })).statusCode).toBe(StatusCodes.CREATED);
    });

    it("waits for the same person's save under way, then refuses the same Filter", async () => {
      // Another tab's save, still in its transaction as the service runs one
      const otherTab = (await getDataSource()).createQueryRunner();
      await otherTab.connect();
      await otherTab.startTransaction();
      try {
        await otherTab.query(`SELECT pg_advisory_xact_lock(hashtextextended($1, 0))`, ['saved-searches:jane@example.com']);
        const [{ id }] = await otherTab.query(
          `INSERT INTO saved_searches (owner, name, filter_id, coverage_filter_id, bbox)
           VALUES ('jane@example.com', 'Other tab', $1, $2, '[0, 0, 1, 1]'::jsonb) RETURNING id`,
          [filterId, coverageFilterId],
        );
        const [{ pid }]: { pid: number }[] = await otherTab.query(`SELECT pg_backend_pid() AS pid`);
        const pending = save(jane, { name: 'Nakuru', map_link: mapLink() }).then(res => res);
        // Until this request waits on the other tab: on the advisory lock, or without it on the unique
        // index. Only on the other tab, as other test files wait on locks of their own at the same time.
        let waited = false;
        for (let tries = 0; tries < 100 && !waited; tries++) {
          const blocked: unknown[] = await (
            await getEntityManager()
          ).query(`SELECT 1 FROM pg_stat_activity WHERE $1 = ANY(pg_blocking_pids(pid))`, [pid]);
          waited = blocked.length > 0;
          if (!waited) await new Promise(resolve => setTimeout(resolve, 50));
        }
        expect(waited).toBe(true);
        await otherTab.commitTransaction();

        const res = await pending;
        expect(res.statusCode).toBe(StatusCodes.CONFLICT);
        expect(res.body.saved_search_id).toBe(id);
      } finally {
        if (otherTab.isTransactionActive) await otherTab.rollbackTransaction();
        await otherTab.release();
      }
    });

    it(`stops at ${SAVED_SEARCH_MAX_PER_SUBJECT} per person`, async () => {
      const manager = await getEntityManager();
      const filters: { id: string }[] = await manager.query(
        `INSERT INTO data_filters (filter) SELECT '{"geometries": [], "parameters": {}}'::jsonb FROM generate_series(1, $1) RETURNING id`,
        [SAVED_SEARCH_MAX_PER_SUBJECT],
      );
      await manager.query(
        `INSERT INTO saved_searches (owner, name, filter_id, coverage_filter_id, bbox)
         SELECT 'jane@example.com', 'Filler', id, id, '[0, 0, 1, 1]'::jsonb FROM unnest($1::uuid[]) id`,
        [filters.map(({ id }) => id)],
      );

      const full = await save(jane, { name: 'One more', map_link: mapLink() });
      expect(full.statusCode).toBe(StatusCodes.TOO_MANY_REQUESTS);
      expect(full.body.detail).toBe(`You already have ${SAVED_SEARCH_MAX_PER_SUBJECT} saved searches: delete one to save another`);
      expect((await save(joe, { name: 'Not full', map_link: mapLink() })).statusCode).toBe(StatusCodes.CREATED);

      await remove(jane, (await list(jane)).body[0].id);
      expect((await save(jane, { name: 'One more', map_link: mapLink() })).statusCode).toBe(StatusCodes.CREATED);
    });

    it('needs a sign-in', async () => {
      const res = await request(app).post('/saved-searches').send({ name: 'Nakuru', map_link: mapLink() });

      expect(res.statusCode).toBe(StatusCodes.UNAUTHORIZED);
    });
  });

  describe('reading', () => {
    it("lists the caller's own, newest first", async () => {
      const older = await save(jane, { name: 'Older', map_link: mapLink() });
      const newer = await save(jane, { name: 'Newer', map_link: otherMapLink() });
      await save(joe, { name: "Joe's", map_link: mapLink() });

      const res = await list(jane);

      expect(res.statusCode).toBe(StatusCodes.OK);
      expect(res.body.map((search: { id: string }) => search.id)).toEqual([newer.body.id, older.body.id]);
      expect(res.body[0]).toEqual(newer.body);
      expect((await list(joe)).body.map((search: { name: string }) => search.name)).toEqual(["Joe's"]);
    });

    it('reads one of the caller’s own', async () => {
      const saved = await save(jane, { name: 'Nakuru', map_link: mapLink() });

      const res = await read(jane, saved.body.id);

      expect(res.statusCode).toBe(StatusCodes.OK);
      expect(res.body).toEqual(saved.body);
    });

    it('lists nothing and reads nothing signed out', async () => {
      const saved = await save(jane, { name: 'Nakuru', map_link: mapLink() });

      expect((await request(app).get('/saved-searches')).statusCode).toBe(StatusCodes.UNAUTHORIZED);
      expect((await request(app).get(`/saved-searches/${saved.body.id}`)).statusCode).toBe(StatusCodes.UNAUTHORIZED);
    });
  });

  describe('changing', () => {
    let id: string;
    let createdAt: string;

    beforeEach(async () => {
      const saved = await save(jane, {
        name: 'Nakuru',
        map_link: mapLink({ selection_type: 'drawn-polygon', location_name: 'Nakuru', datasets: ['alpha'] }),
      });
      id = saved.body.id;
      createdAt = saved.body.created_at;
    });

    it('renames it and leaves the rest', async () => {
      const res = await change(jane, id, { name: ' Lake Nakuru ' });

      expect(res.statusCode).toBe(StatusCodes.OK);
      expect(res.body).toMatchObject({
        name: 'Lake Nakuru',
        show_in_filter_panel: false,
        map_link: { filter_id: filterId, location_name: 'Nakuru', datasets: ['alpha'] },
        created_at: createdAt,
      });
      expect(new Date(res.body.updated_at).getTime()).toBeGreaterThan(new Date(createdAt).getTime());
    });

    it('shows it in the filter panel and hides it again', async () => {
      expect((await change(jane, id, { show_in_filter_panel: true })).body.show_in_filter_panel).toBe(true);
      expect((await change(jane, id, { show_in_filter_panel: false })).body.show_in_filter_panel).toBe(false);
    });

    it('saves the map over it, as a whole', async () => {
      const res = await change(jane, id, { name: 'Machakos', map_link: otherMapLink() });

      expect(res.statusCode).toBe(StatusCodes.OK);
      expect(res.body).toMatchObject({
        name: 'Machakos',
        map_link: {
          filter_id: otherFilterId,
          coverage_filter_id: otherCoverageFilterId,
          selection_type: null,
          location_name: null,
          datasets: [],
          all_datasets: false,
          search: '',
          coverage_map: null,
        },
      });
      expect(res.body.area_m2).toBeCloseTo(await areaOf(OTHER_SQUARE), 0);
    });

    it('keeps its own Filter, with the rest of the map changed', async () => {
      const res = await change(jane, id, { map_link: mapLink({ search: 'iSDA' }) });

      expect(res.statusCode).toBe(StatusCodes.OK);
      expect(res.body.map_link).toMatchObject({ filter_id: filterId, search: 'iSDA', datasets: [] });
    });

    it("refuses the Filter of another of the caller's Saved Searches", async () => {
      const other = await save(jane, { name: 'Machakos', map_link: otherMapLink() });

      const res = await change(jane, id, { map_link: otherMapLink() });

      expect(res.statusCode).toBe(StatusCodes.CONFLICT);
      expect(res.body.saved_search_id).toBe(other.body.id);
    });

    it.each([
      ['nothing to change', {}],
      ['a blank name', { name: ' ' }],
      ['a Map link without its Filters', { map_link: { bbox: BBOX } }],
    ])('refuses %s', async (_case, body) => {
      expect((await change(jane, id, body)).statusCode).toBe(StatusCodes.BAD_REQUEST);
    });

    it('deletes it, and leaves its Filters', async () => {
      const res = await remove(jane, id);

      expect(res.statusCode).toBe(StatusCodes.NO_CONTENT);
      expect((await read(jane, id)).statusCode).toBe(StatusCodes.NOT_FOUND);
      expect((await list(jane)).body).toEqual([]);
      expect((await request(app).get(`/data-filters/${filterId}`)).statusCode).toBe(StatusCodes.OK);
      expect((await remove(jane, id)).statusCode).toBe(StatusCodes.NOT_FOUND);
    });

    it('answers 404 to anyone but its owner, admins included, and changes nothing', async () => {
      const admin = await getSuperAdminToken();
      for (const token of [joe, admin]) {
        expect((await read(token, id)).statusCode).toBe(StatusCodes.NOT_FOUND);
        expect((await change(token, id, { name: 'Mine now' })).statusCode).toBe(StatusCodes.NOT_FOUND);
        expect((await remove(token, id)).statusCode).toBe(StatusCodes.NOT_FOUND);
        expect((await list(token)).body).toEqual([]);
      }
      expect((await read(jane, id)).body.name).toBe('Nakuru');
    });

    it('needs a sign-in', async () => {
      expect((await request(app).patch(`/saved-searches/${id}`).send({ name: 'x' })).statusCode).toBe(StatusCodes.UNAUTHORIZED);
      expect((await request(app).delete(`/saved-searches/${id}`)).statusCode).toBe(StatusCodes.UNAUTHORIZED);
    });

    it('keeps its Filters from being deleted while it lasts', async () => {
      const manager = await getEntityManager();

      await expect(manager.query(`DELETE FROM data_filters WHERE id = $1`, [filterId])).rejects.toThrow(
        /FK_saved_searches_filter_id_data_filters_id/,
      );
      await expect(manager.query(`DELETE FROM data_filters WHERE id = $1`, [coverageFilterId])).rejects.toThrow(
        /FK_saved_searches_coverage_filter_id_data_filters_id/,
      );
    });
  });
});
