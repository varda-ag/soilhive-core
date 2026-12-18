import { describe, it, expect } from '@jest/globals';
import { standardDepthRangeOf, standardDepthRangeSql } from '../../src/utils/standardDepthRange';
import { getDataSource } from '../../src/utils/data-source';

const CASES: [number | null, number | null, number | null][] = [
  [0, 5, 0],
  // midpoint 5 is on a boundary: the deeper range
  [0, 10, 5],
  [5, 15, 5],
  [10, 30, 15],
  [0, 30, 15],
  [29, 31, 30],
  [100, 300, 200],
  [150, 250, 200],
  [500, 600, 200],
  [10, 10, 5],
  [null, 30, null],
  [0, null, null],
  [null, null, null],
];

describe('standardDepthRangeOf', () => {
  it.each(CASES)('puts %s–%s cm in the range starting at %s', (minDepth, maxDepth, start) => {
    expect(standardDepthRangeOf(minDepth, maxDepth)).toBe(start);
  });

  it('agrees with its SQL twin', async () => {
    const dataSource = await getDataSource();
    for (const [minDepth, maxDepth, start] of CASES) {
      const [row] = await dataSource.query(`SELECT ${standardDepthRangeSql('$1::int', '$2::int')} AS start`, [minDepth, maxDepth]);
      expect({ minDepth, maxDepth, start: row.start }).toEqual({ minDepth, maxDepth, start });
    }
  });
});
