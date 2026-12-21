import {
  h3IndexesToGeoJSONPolygon,
  h3IndexesToGeoJSONPolygons,
  bBoxToH3Cells,
  bBoxToPolygon,
  boundingBoxPolygon,
  largestPolygon,
  isPointInFeatureCollection,
  areaInfoPointOf,
} from '../../src/utilities/geo';

import type { H3Index } from 'h3-js';
import type { MultiPolygon } from 'geojson';

describe('h3IndexesToGeoJSONPolygon', () => {
  const mockH3Index: H3Index = '8930548470bffff';

  it('creates polygon with normalization and lerp scaling for closed boundary', () => {
    const result = h3IndexesToGeoJSONPolygon(mockH3Index);
    expect(result).toEqual({
      type: 'Feature',
      properties: { h3Index: mockH3Index },
      geometry: { type: 'Polygon', coordinates: expect.any(Array) },
    });
    expect(result.geometry.coordinates[0]).toHaveLength(7);
  });
});

describe('h3IndexesToGeoJSONPolygons', () => {
  it('creates feature collection from multiple H3 indexes', () => {
    const indexes = ['h3-1', 'h3-2'];
    const result = h3IndexesToGeoJSONPolygons(indexes);
    expect(result.type).toBe('FeatureCollection');
    expect(result.features).toHaveLength(2);
  });
});

describe('bBoxToH3Cells', () => {
  it('returns error for zero width bbox', () => {
    expect(() => bBoxToH3Cells([0, 0, 0, 0], 5)).toThrow('bbox X validation failed: 0 < 0');
  });

  it('splits wide bbox >180', () => {
    const result = bBoxToH3Cells([-200, 0, 200, 10], 5);
    expect(result).toEqual(expect.any(Array));
  });

  it('shifts bbox < -180', () => {
    const bbox = [-200, 0, -190, 10];
    expect(bBoxToH3Cells(bbox, 5)).toEqual(expect.any(Array));
  });

  it('shifts bbox > 180', () => {
    const bbox = [170, 0, 190, 10];
    expect(bBoxToH3Cells(bbox, 5)).toEqual(expect.any(Array));
  });

  it('splits crossing 0', () => {
    const bbox = [-10, 0, 10, 10];
    expect(bBoxToH3Cells(bbox, 5)).toEqual(expect.any(Array));
  });

  it('uses polygonToCells for normal bbox', () => {
    const result = bBoxToH3Cells([0, 0, 10, 10], 5);
    expect(result).toHaveLength(5842);
  });

  it('throws on invalid bbox length', () => {
    expect(() => bBoxToH3Cells([1, 2, 3], 5)).toThrow('bbox must contain 4 values (minx, miny, maxx, maxy)');
  });

  it('throws on invalid bbox x order', () => {
    expect(() => bBoxToH3Cells([10, 0, 0, 10], 5)).toThrow('bbox X validation failed: 10 < 0');
  });

  it('throws on invalid bbox y order', () => {
    expect(() => bBoxToH3Cells([0, 10, 10, 0], 5)).toThrow('bbox Y validation failed: 10 < 0');
  });
});

describe('bBoxToPolygon', () => {
  it('converts bbox to polygon coordinates', () => {
    const bbox = [0, 0, 10, 10];
    const result = bBoxToPolygon(bbox);
    expect(result).toEqual([
      [0, 0],
      [10, 0],
      [10, 10],
      [0, 10],
      [0, 0],
    ]);
  });
});

describe('boundingBoxPolygon', () => {
  it('is the bounding box itself when it stays clear of the antimeridian', () => {
    expect(boundingBoxPolygon([-10, 40, 20, 50]).coordinates[0]).toEqual([
      [-10, 40],
      [20, 40],
      [20, 50],
      [-10, 50],
      [-10, 40],
    ]);
  });

  it('takes the east edge past 180° when the bounding box crosses the antimeridian', () => {
    const [ring] = boundingBoxPolygon([157, 49, -117.5, 71.5]).coordinates;
    expect(ring).toEqual([
      [157, 49],
      [242.5, 49],
      [242.5, 71.5],
      [157, 71.5],
      [157, 49],
    ]);
  });
});

describe('largestPolygon', () => {
  it('selects largest polygon by area in MultiPolygon', () => {
    const multi: MultiPolygon = {
      type: 'MultiPolygon',
      coordinates: [
        [
          [
            [0, 0],
            [1, 0],
            [1, 1],
            [0, 1],
            [0, 0],
          ],
        ], // small
        [
          [
            [0, 0],
            [3, 0],
            [3, 3],
            [0, 3],
            [0, 0],
          ],
        ], // large
      ],
    };
    const result = largestPolygon(multi);
    expect(result.type).toBe('Polygon');
    expect(result.coordinates).toEqual(multi.coordinates[1]);
  });

  it('throws if not MultiPolygon', () => {
    expect(() => largestPolygon({ type: 'Polygon' } as any)).toThrow('must be a GeoJSON MultiPolygon');
  });

  it('throws if no polygons found', () => {
    expect(() => largestPolygon({ type: 'MultiPolygon', coordinates: [] })).toThrow('No polygon found');
  });
});

describe('areaInfoPointOf', () => {
  const square = (west: number, south: number, size: number) => [
    [
      [west, south],
      [west + size, south],
      [west + size, south + size],
      [west, south + size],
      [west, south],
    ],
  ];

  it('is the middle of a polygon', () => {
    const [lng, lat] = areaInfoPointOf({ type: 'Polygon', coordinates: square(0, 0, 2) });

    expect(lng).toBeCloseTo(1);
    expect(lat).toBeCloseTo(1);
  });

  it('is the middle of the largest polygon of a MultiPolygon', () => {
    const [lng, lat] = areaInfoPointOf({ type: 'MultiPolygon', coordinates: [square(0, 0, 1), square(10, 10, 4)] });

    expect(lng).toBeCloseTo(12);
    expect(lat).toBeCloseTo(12);
  });
});

describe('isPointInFeatureCollection', () => {
  it('returns true if point in any feature', () => {
    const fc = {
      type: 'FeatureCollection',
      features: [
        {
          type: 'Feature',
          geometry: {
            type: 'Polygon',
            coordinates: [
              [
                [0, 0],
                [10, 0],
                [10, 10],
                [0, 10],
                [0, 0],
              ],
            ],
          },
        },
      ],
    };
    expect(isPointInFeatureCollection([5, 5], fc)).toBe(true);
  });

  it('throws if invalid feature collection', () => {
    expect(() => isPointInFeatureCollection([0, 0], { type: 'Invalid' })).toThrow('"featureCollection" must be a valid feature collection');
  });
});
