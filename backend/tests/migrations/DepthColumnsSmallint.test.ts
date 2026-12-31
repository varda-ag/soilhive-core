import { describe, it, expect, jest } from '@jest/globals';
import { QueryRunner } from 'typeorm';
import { DepthColumnsSmallint1798100010000 } from '../../src/migrations/1798100010000-DepthColumnsSmallint';
import { getDataSource } from '../../src/utils/data-source';

const migration = new DepthColumnsSmallint1798100010000();

/**
 * Runs `fn` in a transaction that is always rolled back. The test schema is already migrated, so each test first
 * runs `down` to get back the int columns; DDL is transactional, so the rollback leaves the schema as it was.
 */
const inRolledBackTransaction = async (fn: (queryRunner: QueryRunner) => Promise<void>): Promise<void> => {
  const queryRunner = (await getDataSource()).createQueryRunner();
  await queryRunner.startTransaction();
  try {
    await fn(queryRunner);
  } finally {
    await queryRunner.rollbackTransaction();
    await queryRunner.release();
  }
};

const depthTypes = async (queryRunner: QueryRunner): Promise<Record<string, string>> => {
  const rows: { table_name: string; column_name: string; data_type: string }[] = await queryRunner.query(
    `SELECT table_name, column_name, data_type FROM information_schema.columns
     WHERE table_schema = current_schema() AND table_name IN ('layers', 'raster_layers') AND column_name IN ('min_depth', 'max_depth')`,
  );
  return Object.fromEntries(rows.map(row => [`${row.table_name}.${row.column_name}`, row.data_type]));
};

const layerIndexes = async (queryRunner: QueryRunner): Promise<string[]> => {
  const rows: { indexname: string }[] = await queryRunner.query(
    `SELECT indexname FROM pg_indexes WHERE schemaname = current_schema() AND tablename = 'layers' ORDER BY indexname`,
  );
  return rows.map(row => row.indexname);
};

describe('DepthColumnsSmallint migration', () => {
  it('makes the depths smallint, keeps their values, and swaps the GiST index for the midpoint and no-depth indexes', async () => {
    await inRolledBackTransaction(async queryRunner => {
      await migration.down(queryRunner);
      expect(await depthTypes(queryRunner)).toEqual({
        'layers.min_depth': 'integer',
        'layers.max_depth': 'integer',
        'raster_layers.min_depth': 'integer',
        'raster_layers.max_depth': 'integer',
      });
      expect(await layerIndexes(queryRunner)).toContain('idx_layers_depthrange');
      const [{ id }] = await queryRunner.query(`INSERT INTO layers (min_depth, max_depth) VALUES (10, 32767) RETURNING id`);

      await migration.up(queryRunner);

      expect(await depthTypes(queryRunner)).toEqual({
        'layers.min_depth': 'smallint',
        'layers.max_depth': 'smallint',
        'raster_layers.min_depth': 'smallint',
        'raster_layers.max_depth': 'smallint',
      });
      const indexes = await layerIndexes(queryRunner);
      expect(indexes).toEqual(expect.arrayContaining(['IDX_layers_depth_mid', 'IDX_layers_no_depth']));
      expect(indexes).not.toContain('idx_layers_depthrange');
      expect(await queryRunner.query(`SELECT min_depth, max_depth FROM layers WHERE id = $1`, [id])).toEqual([
        { min_depth: 10, max_depth: 32767 },
      ]);
    });
  });

  it('runs with no statement_timeout, both ways: waiting for the lock on layers and rewriting it can take over 20 s', async () => {
    await inRolledBackTransaction(async queryRunner => {
      for (const direction of ['down', 'up'] as const) {
        await queryRunner.query(`SET LOCAL statement_timeout = '20s'`);
        const query = jest.spyOn(queryRunner, 'query');
        await migration[direction](queryRunner);
        // Before any other statement, or that one would still have the limit
        expect(query.mock.calls[0]).toEqual(['SET LOCAL statement_timeout = 0']);
        query.mockRestore();
        expect(await queryRunner.query(`SHOW statement_timeout`)).toEqual([{ statement_timeout: '0' }]);
      }
    });
  });

  it('fails before changing anything when a depth is outside smallint, with the counts', async () => {
    await inRolledBackTransaction(async queryRunner => {
      await migration.down(queryRunner);
      await queryRunner.query(`INSERT INTO layers (min_depth, max_depth) VALUES (0, 40000)`);

      await expect(migration.up(queryRunner)).rejects.toThrow('1 layers, 0 raster_layers');
    });
  });
});
