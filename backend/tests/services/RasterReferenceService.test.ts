import { describe, it, expect } from '@jest/globals';
import type { RasterReferenceCandidate } from '../../src/data-layer/ReferenceLayers';
import { overlapTies, rankRasterReferences, type ScoredCandidate } from '../../src/services/RasterReferenceService';
import { dateSpan } from '../../src/services/ReferenceValueService';
import { rasterCleaningReport } from '../../src/jobs/raster-load/RasterLoader';
import { CellDeleteReason, CellModifyReason } from '../../src/interfaces/CleaningReport';
import { GISDataType } from '../../src/types/data';

const candidate = (id: string, overrides: Partial<RasterReferenceCandidate> = {}): RasterReferenceCandidate => ({
  rasterLayerId: id,
  datasetId: `${id}-dataset`,
  datasetSlug: `${id}-dataset`,
  datasetName: `${id} map`,
  soilPropertyCode: 'BulDfine',
  filePath: `${id}.tif`,
  wkt: null,
  band: 1,
  nodata: -9999,
  resolutionM: 250,
  minDepth: 0,
  maxDepth: 5,
  depthRange: 0,
  periodStart: null,
  periodStop: null,
  createdAt: new Date('2024-01-01'),
  ...overrides,
});

const scored = (id: string, validPixels: number, overrides: Partial<RasterReferenceCandidate> = {}): ScoredCandidate => ({
  candidate: candidate(id, overrides),
  validPixels,
});

const ranked = (list: ScoredCandidate[], bandPeriod: string | null = null, overlaps: Record<string, number> = {}): string[] =>
  rankRasterReferences(list, dateSpan(bandPeriod), new Map(Object.entries(overlaps))).map(s => s.candidate.rasterLayerId);

describe('rankRasterReferences', () => {
  it('prefers the map that lies most within the Band when both cover it, at the same resolution', () => {
    const global = scored('global', 1000);
    const national = scored('national', 990);
    expect(ranked([global, national], null, { global: 0.01, national: 0.9 })).toEqual(['national', 'global']);
  });

  it('leaves out a map with fewer than 95% of the best valid pixels, however well it fits', () => {
    const global = scored('global', 1000);
    const national = scored('national', 900, { resolutionM: 100 });
    expect(ranked([national, global], null, { global: 0.01, national: 0.9 })).toEqual(['global']);
  });

  it('keeps a map at exactly 95% of the best', () => {
    expect(ranked([scored('a', 1000), scored('b', 950, { resolutionM: 100 })])).toEqual(['b', 'a']);
  });

  it('prefers the finer map before anything else', () => {
    const coarse = scored('coarse', 1000, { resolutionM: 1000 });
    const fine = scored('fine', 1000, { resolutionM: 250 });
    expect(ranked([coarse, fine], null, { coarse: 1, fine: 0.1 })).toEqual(['fine', 'coarse']);
  });

  it('then the period: overlapping the Band, then the nearest, a map with none last', () => {
    const none = scored('none', 1000);
    const far = scored('far', 1000, { periodStart: '2000', periodStop: '2001' });
    const near = scored('near', 1000, { periodStart: '2015', periodStop: '2017' });
    const overlapping = scored('overlapping', 1000, { periodStart: '2019', periodStop: '2021' });
    expect(ranked([none, far, near, overlapping], '2020')).toEqual(['overlapping', 'near', 'far', 'none']);
  });

  it('takes the latest period when the Band has none', () => {
    const older = scored('older', 1000, { periodStart: '2010' });
    const newer = scored('newer', 1000, { periodStart: '2020' });
    expect(ranked([older, newer])).toEqual(['newer', 'older']);
  });

  it('then the oldest map', () => {
    const newer = scored('newer', 1000, { createdAt: new Date('2025-01-01') });
    const older = scored('older', 1000, { createdAt: new Date('2023-01-01') });
    expect(ranked([newer, older])).toEqual(['older', 'newer']);
  });

  it('counts a map with no overlap ratio as 0', () => {
    expect(ranked([scored('unknown', 1000), scored('known', 1000)], null, { known: 0.2 })).toEqual(['known', 'unknown']);
  });

  it('gives nothing when no map has a single valid pixel over the Band', () => {
    expect(ranked([scored('a', 0), scored('b', 0)])).toEqual([]);
    expect(ranked([])).toEqual([]);
  });
});

describe('overlapTies', () => {
  it('names the maps above the floor at the finest resolution when two or more are there', () => {
    const list = [scored('a', 1000), scored('b', 990), scored('coarse', 1000, { resolutionM: 1000 }), scored('below', 900)];
    expect(overlapTies(list).sort()).toEqual(['a', 'b']);
  });

  it('names none when one map is finest, or the finest tie is only below the floor', () => {
    expect(overlapTies([scored('fine', 1000, { resolutionM: 100 }), scored('a', 1000), scored('b', 1000)])).toEqual([]);
    expect(overlapTies([scored('a', 1000), scored('below', 900), scored('coarse', 1000, { resolutionM: 1000 })])).toEqual([]);
    expect(overlapTies([scored('a', 0), scored('b', 0)])).toEqual([]);
    expect(overlapTies([])).toEqual([]);
  });
});

describe('rasterCleaningReport', () => {
  it('counts converted and lost pixels per Band, with the map of each Reference value, as estimates', () => {
    const map = candidate('national');
    const report = rasterCleaningReport([
      { band: 1, validBefore: 1000, validAfter: 900, references: [{ property: 'BulDfine', candidate: map }] },
      { band: 2, validBefore: 500, validAfter: 500, references: [{ property: 'BulDfine', candidate: map }] },
    ]);

    expect(report.gis_datatype).toBe(GISDataType.RASTER);
    expect(report.summary).toEqual({ values_modified: 1400, rows_deleted: 0, cells_deleted: 100 });
    expect(report.row_deletions).toEqual([]);
    // A Band that lost nothing has no entry
    expect(report.cell_deletions).toEqual([{ reason: CellDeleteReason.NOT_CONVERTIBLE, count: 100, property: 'band 1', estimate: true }]);
    expect(report.modifications[0]).toEqual({
      reason: CellModifyReason.UNIT_CONVERTED,
      count: 900,
      property: 'band 1',
      estimate: true,
      references: [
        {
          property: 'BulDfine',
          source: { raster_layer_id: 'national', dataset: 'national-dataset', dataset_name: 'national map' },
          count: 900,
        },
      ],
    });
  });

  it('never counts a negative loss when the rounded counts come out the other way', () => {
    const report = rasterCleaningReport([
      { band: 1, validBefore: 999, validAfter: 1000, references: [{ property: 'BulDfine', candidate: candidate('a') }] },
    ]);
    expect(report.summary.cells_deleted).toBe(0);
    expect(report.cell_deletions).toEqual([]);
  });
});
