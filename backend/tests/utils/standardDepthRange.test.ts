import { describe, it, expect } from '@jest/globals';
import {
  DepthRange,
  depthRangeCaseSql,
  depthRangeMatchSql,
  depthRangeOf,
  depthRangesFromStarts,
  depthRangeStartingAt,
  effectiveDepthRangeCaseSql,
  effectiveDepthRangeMatchSql,
  effectiveDepthRangeStartTextSql,
  filterDepthRangeSql,
  getActiveDepthRangeSet,
  getDepthRangeSets,
  parseDepthRangeStarts,
  rangesOf,
  standardDepthRangeOf,
} from '../../src/utils/standardDepthRange';
import { getDataSource, getEntityManager } from '../../src/utils/data-source';
import { STARTING_DEPTH_RANGE_SET } from '../helper';

const EDGES = STARTING_DEPTH_RANGE_SET.edges;
/** The GlobalSoilMap ranges, as a second set: the rule must hold for any edges. */
const FINE_EDGES = [0, 5, 15, 30, 60, 100, 200];

/** Every depth pair 0–0 … 300–300, plus 3,292 cm as the deepest end. */
const allPairs = (): [number, number][] => {
  const pairs: [number, number][] = [];
  for (let min = 0; min <= 300; min++) {
    for (let max = min; max <= 300; max++) pairs.push([min, max]);
    pairs.push([min, 3292]);
  }
  return pairs;
};

const ALL_PAIRS_SQL = `
  SELECT a AS min_depth, b AS max_depth
  FROM generate_series(0, 300) AS a
  CROSS JOIN LATERAL (SELECT generate_series(a, 300) UNION ALL SELECT 3292) AS g(b)`;

describe('rangesOf', () => {
  it('starts a range at each edge, ending at the next, with the last open', () => {
    expect(rangesOf(EDGES)).toEqual([
      { start: 0, end: 30 },
      { start: 30, end: 100 },
      { start: 100, end: 200 },
      { start: 200, end: null },
    ]);
  });

  it('refuses an edge that is not a whole number, as edges are written into SQL', () => {
    expect(() => rangesOf([0, 30.5])).toThrow('whole number');
    expect(() => depthRangeMatchSql('l.min_depth', 'l.max_depth', { start: 0, end: Number.NaN })).toThrow('whole number');
  });
});

describe('depthRangeOf', () => {
  it.each([
    [0, 20, 0],
    // midpoint 30 is on an edge: the deeper range
    [0, 60, 30],
    [20, 40, 30],
    [80, 120, 100],
    // spread over ranges, none holds more than half
    [0, 300, null],
    // zero thickness: the range holding the depth
    [0, 0, 0],
    [30, 30, 30],
    [200, 400, 200],
    [null, 30, null],
    [0, null, null],
    [null, null, null],
  ] as [number | null, number | null, number | null][])('puts %s–%s cm in the range starting at %s', (minDepth, maxDepth, start) => {
    expect(depthRangeOf(minDepth, maxDepth, EDGES)).toBe(start);
  });

  it.each([[EDGES], [FINE_EDGES]])('never needs a midpoint outside the range it gives (edges %j)', edges => {
    const ranges = rangesOf(edges);
    for (const [min, max] of allPairs()) {
      const start = depthRangeOf(min, max, edges);
      if (start === null) continue;
      const { end } = ranges.find(range => range.start === start)!;
      const mid2 = min + max;
      expect({ min, max, inRange: mid2 >= 2 * start && (end === null || mid2 < 2 * end) }).toEqual({ min, max, inRange: true });
    }
  });
});

describe('the SQL builders', () => {
  it.each([[EDGES], [FINE_EDGES]])('agree with depthRangeOf for every depth pair (edges %j)', async edges => {
    const ranges = rangesOf(edges);
    const matches = ranges.map(range => depthRangeMatchSql('p.min_depth', 'p.max_depth', range)).join(', ');
    const rows: { min_depth: number; max_depth: number; start: number | null; matches: boolean[] }[] = await (
      await getDataSource()
    ).query(
      `SELECT p.min_depth, p.max_depth,
              ${depthRangeCaseSql('p.min_depth', 'p.max_depth', edges)} AS start,
              ARRAY[${matches}] AS matches
       FROM (${ALL_PAIRS_SQL}) AS p`,
    );
    expect(rows.length).toBe(allPairs().length);
    const wrong = rows.filter(({ min_depth, max_depth, start, matches: hits }) => {
      const expected = depthRangeOf(min_depth, max_depth, edges);
      return start !== expected || hits.some((hit, i) => hit !== (ranges[i]!.start === expected));
    });
    expect(wrong).toEqual([]);
  });

  it('give no range for a missing depth: the CASE is NULL and no range matches', async () => {
    const [row] = await (
      await getDataSource()
    ).query(
      `SELECT ${depthRangeCaseSql('p.min_depth', 'p.max_depth', EDGES)} AS start,
              (${depthRangeMatchSql('p.min_depth', 'p.max_depth', { start: 0, end: 30 })}) IS TRUE AS takes_first
       FROM (VALUES (NULL::smallint, 30::smallint)) AS p(min_depth, max_depth)`,
    );
    expect(row).toEqual({ start: null, takes_first: false });
  });
});

describe('effectiveDepthRangeMatchSql', () => {
  const TOPSOIL: DepthRange = { start: 0, end: 30 };
  // name, min_depth, max_depth, the Dataset's soil_depth
  const LAYERS: [string, number | null, number | null, string | null][] = [
    ['own 0–20', 0, 20, '{"min":0,"max":200}'],
    ['own 20–40', 20, 40, '{"min":0,"max":30}'],
    ['own 0–300', 0, 300, '{"min":0,"max":30}'],
    ['no depth, Dataset 0–30', null, null, '{"min":0,"max":30}'],
    ['min depth only, Dataset 0–30', 0, null, '{"min":0,"max":30}'],
    // 0–60 with the Dataset's min: on edge 30, so 30–100, where the Dataset's own 0–30 would give 0–30
    ['max depth 60 only, Dataset 0–30', null, 60, '{"min":0,"max":30}'],
    // 40–20: the bounds cross, so no range, although the doubled midpoint 60 sits on edge 30
    ['min depth 40 only, Dataset 0–20', 40, null, '{"min":0,"max":20}'],
    // 0–30: each bound from wherever it was recorded
    ['max depth 30 only, Dataset min only', null, 30, '{"min":0}'],
    ['min depth only, no Dataset depth', 20, null, null],
    ['no depth, Dataset 0–300', null, null, '{"min":0,"max":300}'],
    ['no depth, no Dataset depth', null, null, null],
  ];

  const matching = async (selected: (DepthRange | null)[]): Promise<string[]> => {
    const values = LAYERS.map(
      (_, i) => `($${4 * i + 1}::text, $${4 * i + 2}::smallint, $${4 * i + 3}::smallint, $${4 * i + 4}::jsonb)`,
    ).join(', ');
    const rows: { name: string }[] = await (
      await getDataSource()
    ).query(
      `SELECT v.name FROM (VALUES ${values}) AS v(name, min_depth, max_depth, soil_depth)
       WHERE ${effectiveDepthRangeMatchSql('v', 'v', selected)}`,
      LAYERS.flat(),
    );
    return rows.map(row => row.name).sort();
  };

  it("takes the range of the Layer's depths, each bound its Dataset's when the Layer recorded none", async () => {
    expect(await matching([TOPSOIL])).toEqual([
      'max depth 30 only, Dataset min only',
      'min depth only, Dataset 0–30',
      'no depth, Dataset 0–30',
      'own 0–20',
    ]);
  });

  it('matches null only when a bound is missing on the Layer and its Dataset; a spread Layer or Dataset matches nothing', async () => {
    expect(await matching([null])).toEqual(['min depth only, no Dataset depth', 'no depth, no Dataset depth']);
    expect(await matching([null, TOPSOIL])).toEqual([
      'max depth 30 only, Dataset min only',
      'min depth only, Dataset 0–30',
      'min depth only, no Dataset depth',
      'no depth, Dataset 0–30',
      'no depth, no Dataset depth',
      'own 0–20',
    ]);
  });

  it('matches a range of any set by its own start and end: 0–50 of {0, 50}', async () => {
    expect(await matching([{ start: 0, end: 50 }])).toEqual([
      'max depth 30 only, Dataset min only',
      'max depth 60 only, Dataset 0–30',
      'min depth only, Dataset 0–30',
      'no depth, Dataset 0–30',
      'own 0–20',
      'own 20–40',
    ]);
  });

  it('matches any of several ranges', async () => {
    expect(await matching([TOPSOIL, { start: 30, end: 100 }])).toEqual([
      'max depth 30 only, Dataset min only',
      'max depth 60 only, Dataset 0–30',
      'min depth only, Dataset 0–30',
      'no depth, Dataset 0–30',
      'own 0–20',
      'own 20–40',
    ]);
  });

  it('gives no range to bounds that cross, and does not count them as no recorded depth', async () => {
    expect(await matching([{ start: 30, end: 100 }])).not.toContain('min depth 40 only, Dataset 0–20');
    expect(await matching([null])).not.toContain('min depth 40 only, Dataset 0–20');
  });

  it('refuses an empty selection', () => {
    expect(() => effectiveDepthRangeMatchSql('l', 'ds', [])).toThrow('at least one range');
  });

  it("labels each Layer with its effective range; the text form gives 'null' for no recorded depth and leaves out a spread Layer", async () => {
    const values = LAYERS.map(
      (_, i) => `($${4 * i + 1}::text, $${4 * i + 2}::smallint, $${4 * i + 3}::smallint, $${4 * i + 4}::jsonb)`,
    ).join(', ');
    const rows: { name: string; start: number | null; text: string | null }[] = await (
      await getDataSource()
    ).query(
      `SELECT v.name, ${effectiveDepthRangeCaseSql('v', 'v', EDGES)} AS start, ${effectiveDepthRangeStartTextSql('v', 'v', EDGES)} AS text
       FROM (VALUES ${values}) AS v(name, min_depth, max_depth, soil_depth)`,
      LAYERS.flat(),
    );
    expect(Object.fromEntries(rows.map(row => [row.name, [row.start, row.text]]))).toEqual({
      'own 0–20': [0, '0'],
      'own 20–40': [30, '30'],
      'own 0–300': [null, null],
      'no depth, Dataset 0–30': [0, '0'],
      'min depth only, Dataset 0–30': [0, '0'],
      'max depth 60 only, Dataset 0–30': [30, '30'],
      'min depth 40 only, Dataset 0–20': [null, null],
      'max depth 30 only, Dataset min only': [0, '0'],
      'min depth only, no Dataset depth': [null, 'null'],
      'no depth, Dataset 0–300': [null, null],
      'no depth, no Dataset depth': [null, 'null'],
    });
  });
});

describe('filterDepthRangeSql', () => {
  it('gives nothing for a Filter without depth_ranges', () => {
    expect(filterDepthRangeSql('l', 'ds', { min_depth: 0 })).toBeNull();
  });

  it("matches a Filter's ranges, null included", () => {
    expect(filterDepthRangeSql('l', 'ds', { depth_ranges: [{ min_depth: 200, max_depth: null }, null] })).toBe(
      effectiveDepthRangeMatchSql('l', 'ds', [{ start: 200, end: null }, null]),
    );
  });

  it('writes each range once, however often the Filter repeats it', () => {
    const once = [{ min_depth: 0, max_depth: 30 }, null, { min_depth: 200, max_depth: null }];
    const repeated = Array.from({ length: 1000 }, () => once.map(range => range && { ...range })).flat();
    expect(filterDepthRangeSql('l', 'ds', { depth_ranges: repeated })).toBe(filterDepthRangeSql('l', 'ds', { depth_ranges: once }));
  });
});

describe('range starts read back from SQL', () => {
  it('parses a STRING_AGG of starts, null for no range', () => {
    expect(parseDepthRangeStarts('30,null,0')).toEqual([30, null, 0]);
    expect(parseDepthRangeStarts(null)).toEqual([]);
  });

  it('gives each start its range, null first, then by depth, without repeats, the last one open', () => {
    expect(depthRangesFromStarts([200, null, 0, 30, 0, null], EDGES)).toEqual([
      null,
      { min_depth: 0, max_depth: 30 },
      { min_depth: 30, max_depth: 100 },
      { min_depth: 200, max_depth: null },
    ]);
  });

  it('refuses a start that is no range of the set', () => {
    expect(() => depthRangeStartingAt(15, EDGES)).toThrow('starts at 15');
  });
});

describe('getActiveDepthRangeSet and getDepthRangeSets', () => {
  it('read the starting set, which clearDatabase puts back before each test', async () => {
    const em = await getEntityManager();
    const expected = { id: STARTING_DEPTH_RANGE_SET.id, edges: EDGES, isActive: true };
    expect(await getActiveDepthRangeSet(em)).toEqual(expected);
    expect(await getDepthRangeSets(em)).toEqual([expected]);
  });

  it('follow an activation, and keep reading the old set', async () => {
    const dataSource = await getDataSource();
    const id = await dataSource.transaction(async em => {
      await em.query(`UPDATE depth_range_sets SET is_active = false, superseded_at = now() WHERE is_active`);
      const [row] = await em.query(
        `INSERT INTO depth_range_sets (edges, is_active, activated_at) VALUES ('{0,50,150}', true, now()) RETURNING id`,
      );
      return row.id as number;
    });
    const em = await getEntityManager();
    expect(await getActiveDepthRangeSet(em)).toEqual({ id, edges: [0, 50, 150], isActive: true });
    expect(await getDepthRangeSets(em)).toEqual([
      { id: STARTING_DEPTH_RANGE_SET.id, edges: EDGES, isActive: false },
      { id, edges: [0, 50, 150], isActive: true },
    ]);
  });
});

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
});
