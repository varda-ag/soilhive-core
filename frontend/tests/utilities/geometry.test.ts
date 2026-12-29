import { describe, expect, it } from '@jest/globals';
import { ellipsoidalArea, formatAreaKm2, selectionAreaKm2 } from '../../src/utilities/geometry';

const rect = (lon: number, lat: number, w: number, h: number) => [
  [
    [lon, lat],
    [lon + w, lat],
    [lon + w, lat + h],
    [lon, lat + h],
    [lon, lat],
  ],
];

// Reference areas in m² from PostGIS: ST_Area(ST_GeomFromGeoJSON(...)::geography)
describe('ellipsoidalArea', () => {
  it.each([
    ['1°x1° at the equator', rect(30, 0, 1, 1), 12308778361.469454],
    ['1°x1° at 35°N', rect(10, 35, 1, 1), 10066272985.624939],
    ['1°x1° at 52°N', rect(5, 52, 1, 1), 7556565706.233398],
    ['1°x1° at 65°N', rect(20, 65, 1, 1), 5161288900.792236],
    ['1°x1° at 40°S', rect(-65, -40, 1, 1), 9549468853.921387],
    ['a 100 m field at 50°N', rect(8, 50, 0.0014, 0.0009), 10047.967967867851],
  ])('matches PostGIS for %s', (_name, coordinates, expected) => {
    expect(ellipsoidalArea({ type: 'Polygon', coordinates }) / expected).toBeCloseTo(1, 5);
  });

  it('matches PostGIS for a continent-sized triangle to within 0.03%', () => {
    const coordinates = [
      [
        [-10, -30],
        [40, -25],
        [15, 30],
        [-10, -30],
      ],
    ];
    expect(Math.abs(ellipsoidalArea({ type: 'Polygon', coordinates }) / 18060721539009.918 - 1)).toBeLessThan(0.0003);
  });

  it('takes holes out of the area', () => {
    const coordinates = [
      ...rect(10, 45, 2, 2),
      [
        [10.5, 45.5],
        [10.5, 46.5],
        [11.5, 46.5],
        [11.5, 45.5],
        [10.5, 45.5],
      ],
    ];
    expect(ellipsoidalArea({ type: 'Polygon', coordinates }) / 25826952707.0542).toBeCloseTo(1, 5);
  });

  it('adds up the polygons of a MultiPolygon inside a Feature', () => {
    const geojson: GeoJSON.Feature = {
      type: 'Feature',
      properties: {},
      geometry: { type: 'MultiPolygon', coordinates: [rect(0, 0, 1, 1), rect(5, 52, 1, 1)] },
    };
    expect(ellipsoidalArea(geojson) / 19865344067.70285).toBeCloseTo(1, 5);
  });

  it('gives the same area whichever way the ring goes', () => {
    const ring = rect(5, 52, 1, 1)[0];
    expect(ellipsoidalArea({ type: 'Polygon', coordinates: [[...ring].reverse()] })).toBeCloseTo(
      ellipsoidalArea({ type: 'Polygon', coordinates: [ring] }),
      3,
    );
  });

  it('is 0 for geometries with no area', () => {
    expect(ellipsoidalArea({ type: 'Point', coordinates: [0, 0] })).toBe(0);
  });
});

describe('formatAreaKm2', () => {
  it.each([
    [25276.314, '25,276.31'],
    [945087.4, '945,087.40'],
    [12, '12.00'],
    [0.4, '0.40'],
    [0.005, '0.01'],
    [0.0049, '< 0.01'],
    [0, '0.00'],
  ])('writes %p km² as %p', (km2, expected) => {
    expect(formatAreaKm2(km2)).toBe(expected);
  });
});

describe('selectionAreaKm2', () => {
  it('is undefined with nothing selected', () => {
    expect(selectionAreaKm2({ features: [] })).toBeUndefined();
  });

  it('is the area of the first feature in km²', () => {
    const feature: GeoJSON.Feature = {
      type: 'Feature',
      properties: {},
      geometry: { type: 'Polygon', coordinates: rect(30, 0, 1, 1) },
    };
    expect(selectionAreaKm2({ features: [feature] })).toBeCloseTo(12308.78, 1);
  });
});
