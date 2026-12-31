import { describe, it, expect } from '@jest/globals';
import { cleanedDepthsSql } from '../../src/data-layer/CleaningCte';
import { DataCleaningConfig } from '../../src/interfaces/DataMapping';
import { getDataSource } from '../../src/utils/data-source';

describe('cleanedDepthsSql', () => {
  // Only the depth columns matter to cleanedDepthsSql
  const config = { metadata_cols: { min_depth: 'min_d', max_depth: 'max_d' } } as unknown as DataCleaningConfig;
  const { minDepth, maxDepth } = cleanedDepthsSql(config);

  it.each([
    ['keeps and rounds depths that fit in smallint', '10', '32767.4', 10, 32767],
    ['makes a depth above 32,767 cm NULL, as layers.min_depth/max_depth are smallint', '40000', '40010', null, null],
    // 32767.6 would round past smallint
    ['makes a depth that only rounds above 32,767 NULL', '0', '32767.6', 0, null],
    ['still makes a negative depth NULL', '-5', '20', null, 20],
  ])('%s', async (_, rawMin, rawMax, expectedMin, expectedMax) => {
    const [row] = await (
      await getDataSource()
    ).query(`SELECT ${minDepth} AS min_depth, ${maxDepth} AS max_depth FROM (VALUES ($1::text, $2::text)) AS raw(min_d, max_d)`, [
      rawMin,
      rawMax,
    ]);
    expect(row).toEqual({ min_depth: expectedMin, max_depth: expectedMax });
  });
});
