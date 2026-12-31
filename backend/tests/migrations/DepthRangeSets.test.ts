import { describe, it, expect } from '@jest/globals';
import { getDataSource } from '../../src/utils/data-source';
import { STARTING_DEPTH_RANGE_SET } from '../helper';

const query = async (sql: string, params: unknown[] = []) => (await getDataSource()).query(sql, params);

describe('DepthRangeSets migration', () => {
  it('seeds the starting set, active', async () => {
    expect(await query(`SELECT id, edges, is_active, created_by, activated_at IS NOT NULL AS activated FROM depth_range_sets`)).toEqual([
      { id: STARTING_DEPTH_RANGE_SET.id, edges: STARTING_DEPTH_RANGE_SET.edges, is_active: true, created_by: null, activated: true },
    ]);
  });

  describe('keeps every set as it is, as Filters name sets by id', () => {
    it('refuses a delete', async () => {
      await expect(query(`DELETE FROM depth_range_sets WHERE id = $1`, [STARTING_DEPTH_RANGE_SET.id])).rejects.toMatchObject({
        driverError: { code: '23001' },
      });
    });

    it('refuses a truncate', async () => {
      await expect(query(`TRUNCATE depth_range_sets`)).rejects.toMatchObject({ driverError: { code: '23001' } });
    });

    it('refuses a change of edges', async () => {
      await expect(
        query(`UPDATE depth_range_sets SET edges = '{0,50}' WHERE id = $1`, [STARTING_DEPTH_RANGE_SET.id]),
      ).rejects.toMatchObject({
        driverError: { code: '23001' },
      });
    });

    it('refuses a change of id', async () => {
      await expect(query(`UPDATE depth_range_sets SET id = 99 WHERE id = $1`, [STARTING_DEPTH_RANGE_SET.id])).rejects.toThrow();
      expect(await query(`SELECT id FROM depth_range_sets`)).toEqual([{ id: STARTING_DEPTH_RANGE_SET.id }]);
    });

    it('allows an update that leaves the edges alone', async () => {
      await query(`UPDATE depth_range_sets SET edges = edges, created_by = 'someone@example.org' WHERE id = $1`, [
        STARTING_DEPTH_RANGE_SET.id,
      ]);
      expect(await query(`SELECT created_by FROM depth_range_sets`)).toEqual([{ created_by: 'someone@example.org' }]);
    });
  });

  it('allows activating another set: the old one is superseded, the new one active', async () => {
    const dataSource = await getDataSource();
    await dataSource.transaction(async em => {
      await em.query(`UPDATE depth_range_sets SET is_active = false, superseded_at = now() WHERE is_active`);
      await em.query(`INSERT INTO depth_range_sets (edges, is_active, activated_at) VALUES ('{0,50,150}', true, now())`);
    });
    expect(await query(`SELECT edges, is_active, superseded_at IS NOT NULL AS superseded FROM depth_range_sets ORDER BY id`)).toEqual([
      { edges: STARTING_DEPTH_RANGE_SET.edges, is_active: false, superseded: true },
      { edges: [0, 50, 150], is_active: true, superseded: false },
    ]);
  });

  it('refuses a second active set', async () => {
    await expect(
      query(`INSERT INTO depth_range_sets (edges, is_active, activated_at) VALUES ('{0,50,150}', true, now())`),
    ).rejects.toMatchObject({ driverError: { code: '23505' } });
  });

  it.each([
    ['not starting at 0', '{5,30}'],
    ['not strictly increasing', '{0,30,30}'],
    ['a single edge', '{0}'],
    ['no edge', '{}'],
    ['a NULL edge', '{0,NULL}'],
    ['two dimensions', '{{0,30},{100,200}}'],
  ])('refuses edges %s', async (_, edges) => {
    await expect(query(`INSERT INTO depth_range_sets (edges) VALUES ($1::smallint[])`, [edges])).rejects.toMatchObject({
      driverError: { code: '23514' },
    });
  });

  it('refuses an active set with no activation time, and a superseded set that is active', async () => {
    await expect(query(`INSERT INTO depth_range_sets (edges, is_active) VALUES ('{0,50}', true)`)).rejects.toMatchObject({
      driverError: { code: '23514' },
    });
    await expect(
      query(`UPDATE depth_range_sets SET superseded_at = now() WHERE id = $1`, [STARTING_DEPTH_RANGE_SET.id]),
    ).rejects.toMatchObject({ driverError: { code: '23514' } });
  });
});
