import { describe, it, expect } from '@jest/globals';
import { getDataSource } from '../../src/utils/data-source';
import { depthRangeStartsSql, depthRangesFromStarts, yearsSql } from '../../src/data-layer/Buckets';

const overlappedStarts = async (minDepth: number | null, maxDepth: number | null): Promise<number[]> => {
  const dataSource = await getDataSource();
  const [row] = await dataSource.query(`SELECT ${depthRangeStartsSql('$1::int', '$2::int')} AS starts`, [minDepth, maxDepth]);
  return row.starts;
};

describe('depthRangeStartsSql', () => {
  it.each([
    ['a 0-30 Layer', 0, 30, [0, 5, 15]],
    ['a 5-15 Layer, touching edges not counted', 5, 15, [5]],
    ['a zero-thickness Layer inside a range', 10, 10, [5]],
    ['a zero-thickness Layer on a range start', 5, 5, [5]],
    ['a Layer past 200 cm', 150, 250, [100, 200]],
    ['a Layer with no depth', null, null, []],
  ])('gives the Standard Depth Ranges %s overlaps', async (_name, minDepth, maxDepth, expected) => {
    expect(await overlappedStarts(minDepth, maxDepth)).toEqual(expected);
  });
});

describe('depthRangesFromStarts', () => {
  it('gives each start its range, sorted, the last one open', () => {
    expect(depthRangesFromStarts([200, 0, 5, 0])).toEqual([
      { min_depth: 0, max_depth: 5 },
      { min_depth: 5, max_depth: 15 },
      { min_depth: 200, max_depth: null },
    ]);
  });
});

describe('yearsSql', () => {
  const overlappedYears = async (start: string | null, stop: string | null): Promise<number[]> => {
    const dataSource = await getDataSource();
    const [row] = await dataSource.query(`SELECT ${yearsSql('$1::text', '$2::text')} AS years`, [start, stop]);
    return row.years;
  };

  it.each([
    ['a month', '2015-06', '2015-06', [2015]],
    ['a period of years', '2010', '2012', [2010, 2011, 2012]],
    ['full dates', '2019-12-31', '2020-01-01', [2019, 2020]],
    ['a period with no stop', '2010', null, [2010]],
    ['no period', null, null, []],
  ])('gives the years %s overlaps', async (_name, start, stop, expected) => {
    expect(await overlappedYears(start, stop)).toEqual(expected);
  });
});
