import { describe, it, expect } from '@jest/globals';
import {
  DepthRange,
  depthRangeCaseSql,
  depthRangeMatchSql,
  depthRangeNullSql,
  depthRangeOf,
  depthRangesFromStarts,
  depthRangeStartingAt,
  effectiveDepthRangeCaseSql,
  effectiveDepthRangeMatchSql,
  effectiveDepthRangeStartTextSql,
  filterDepthRangeSql,
  getActiveDepthRangeSet,
  getDepthRangeSet,
  parseDepthRangeStarts,
  rangesOf,
  standardDepthRangeOf,
  standardDepthRangeSql,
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
    const rows: { min_depth: number; max_depth: number; start: number | null; matches: boolean[]; no_range: boolean }[] = await (
      await getDataSource()
    ).query(
      `SELECT p.min_depth, p.max_depth,
              ${depthRangeCaseSql('p.min_depth', 'p.max_depth', edges)} AS start,
              ARRAY[${matches}] AS matches,
              ${depthRangeNullSql('p.min_depth', 'p.max_depth', edges)} AS no_range
       FROM (${ALL_PAIRS_SQL}) AS p`,
    );
    expect(rows.length).toBe(allPairs().length);
    const wrong = rows.filter(({ min_depth, max_depth, start, matches: hits, no_range }) => {
      const expected = depthRangeOf(min_depth, max_depth, edges);
      return start !== expected || no_range !== (expected === null) || hits.some((hit, i) => hit !== (ranges[i]!.start === expected));
    });
    expect(wrong).toEqual([]);
  });

  it('give no range for a missing depth: the CASE is NULL, null matches, and no range matches', async () => {
    const [row] = await (
      await getDataSource()
    ).query(
      `SELECT ${depthRangeCaseSql('p.min_depth', 'p.max_depth', EDGES)} AS start,
              ${depthRangeNullSql('p.min_depth', 'p.max_depth', EDGES)} AS no_range,
              (${depthRangeMatchSql('p.min_depth', 'p.max_depth', { start: 0, end: 30 })}) IS TRUE AS takes_first
       FROM (VALUES (NULL::smallint, 30::smallint)) AS p(min_depth, max_depth)`,
    );
    expect(row).toEqual({ start: null, no_range: true, takes_first: false });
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
       WHERE ${effectiveDepthRangeMatchSql('v', 'v', selected, EDGES)}`,
      LAYERS.flat(),
    );
    return rows.map(row => row.name).sort();
  };

  it("takes the Layer's own range, or its Dataset's when the Layer has no recorded depth", async () => {
    expect(await matching([TOPSOIL])).toEqual(['min depth only, Dataset 0–30', 'no depth, Dataset 0–30', 'own 0–20']);
  });

  it('matches null for a Layer with depth but no range, and for no depth anywhere, never using the Dataset for a Layer with depth', async () => {
    expect(await matching([null])).toEqual(['no depth, Dataset 0–300', 'no depth, no Dataset depth', 'own 0–300']);
  });

  it('matches any of several ranges', async () => {
    expect(await matching([TOPSOIL, { start: 30, end: 100 }])).toEqual([
      'min depth only, Dataset 0–30',
      'no depth, Dataset 0–30',
      'own 0–20',
      'own 20–40',
    ]);
  });

  it('refuses an empty selection', () => {
    expect(() => effectiveDepthRangeMatchSql('l', 'ds', [], EDGES)).toThrow('at least one range');
  });

  it('labels each Layer with the effective range it matches: effectiveDepthRangeCaseSql and its text form', async () => {
    const values = LAYERS.map(
      (_, i) => `($${4 * i + 1}::text, $${4 * i + 2}::smallint, $${4 * i + 3}::smallint, $${4 * i + 4}::jsonb)`,
    ).join(', ');
    const rows: { name: string; start: number | null; text: string }[] = await (
      await getDataSource()
    ).query(
      `SELECT v.name, ${effectiveDepthRangeCaseSql('v', 'v', EDGES)} AS start, ${effectiveDepthRangeStartTextSql('v', 'v', EDGES)} AS text
       FROM (VALUES ${values}) AS v(name, min_depth, max_depth, soil_depth)`,
      LAYERS.flat(),
    );
    expect(Object.fromEntries(rows.map(row => [row.name, [row.start, row.text]]))).toEqual({
      'own 0–20': [0, '0'],
      'own 20–40': [30, '30'],
      'own 0–300': [null, 'null'],
      'no depth, Dataset 0–30': [0, '0'],
      'min depth only, Dataset 0–30': [0, '0'],
      'no depth, Dataset 0–300': [null, 'null'],
      'no depth, no Dataset depth': [null, 'null'],
    });
  });
});

describe('filterDepthRangeSql', () => {
  const set = { id: 1, edges: EDGES, isActive: true };

  it('gives nothing for a Filter without depth_ranges, whatever the set', () => {
    expect(filterDepthRangeSql('l', 'ds', { min_depth: 0 }, undefined)).toBeNull();
  });

  it("matches a Filter's ranges under its set", () => {
    expect(filterDepthRangeSql('l', 'ds', { depth_ranges: [{ min_depth: 0, max_depth: 30 }], depth_range_set_id: 1 }, set)).toBe(
      effectiveDepthRangeMatchSql('l', 'ds', [{ start: 0, end: 30 }], EDGES),
    );
  });

  it('throws rather than drop depth_ranges whose set was not loaded, or another set was', () => {
    const parameters = { depth_ranges: [null], depth_range_set_id: 1 };
    expect(() => filterDepthRangeSql('l', 'ds', parameters, null)).toThrow('Depth Range Set 1');
    expect(() => filterDepthRangeSql('l', 'ds', parameters, { ...set, id: 2 })).toThrow('Depth Range Set 1');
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

describe('getActiveDepthRangeSet and getDepthRangeSet', () => {
  it('read the starting set, which clearDatabase puts back before each test', async () => {
    const em = await getEntityManager();
    const expected = { id: STARTING_DEPTH_RANGE_SET.id, edges: EDGES, isActive: true };
    expect(await getActiveDepthRangeSet(em)).toEqual(expected);
    expect(await getDepthRangeSet(em, STARTING_DEPTH_RANGE_SET.id)).toEqual(expected);
  });

  it('follow an activation, and keep reading the old set by id', async () => {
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
    expect(await getDepthRangeSet(em, STARTING_DEPTH_RANGE_SET.id)).toEqual({
      id: STARTING_DEPTH_RANGE_SET.id,
      edges: EDGES,
      isActive: false,
    });
  });

  it('give null for a set that does not exist', async () => {
    expect(await getDepthRangeSet(await getEntityManager(), 999999)).toBeNull();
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

  it('agrees with its SQL twin', async () => {
    const dataSource = await getDataSource();
    for (const [minDepth, maxDepth, start] of CASES) {
      const [row] = await dataSource.query(`SELECT ${standardDepthRangeSql('$1::int', '$2::int')} AS start`, [minDepth, maxDepth]);
      expect({ minDepth, maxDepth, start: row.start }).toEqual({ minDepth, maxDepth, start });
    }
  });
});
