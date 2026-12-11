import { describe, it, expect } from '@jest/globals';
import { binDaiCells } from '../../src/services/FilterService';
import { DaiPointRow } from '../../src/data-layer/DaiStats';

const row = (lat: number, lon: number, score: number): DaiPointRow => ({
  lat,
  lon,
  num_soil_properties: score,
  num_props_below_30: 0,
  num_dated_layers: 0,
  num_distinct_years: 0,
});

describe('binDaiCells', () => {
  it('returns an empty index for no rows', () => {
    expect(binDaiCells([], 5)).toEqual({ resolution: 5, min: 0, max: 0, cells: {} });
  });

  it('sums the scores of points in one cell', () => {
    const result = binDaiCells([row(45, 9, 2), row(45, 9, 3), row(10, 10, 1)], 5);
    expect(Object.keys(result.cells)).toHaveLength(2);
    expect(result.min).toBe(1);
    expect(result.max).toBe(5);
  });

  // Regression: Math.min(...values) threw "Maximum call stack size exceeded" on a World viewport at res 7.
  it('handles more cells than fit in a spread call', () => {
    const rows: DaiPointRow[] = [];
    // 0.05° apart: every point lands in its own res-7 cell.
    for (let i = 0; i < 1000; i++) {
      for (let j = 0; j < 500; j++) {
        rows.push(row(j * 0.05, i * 0.05, 1 + ((i + j) % 7)));
      }
    }
    const result = binDaiCells(rows, 7);
    expect(Object.keys(result.cells).length).toBe(rows.length);
    expect(result.min).toBe(1);
    expect(result.max).toBe(7);
  });
});
