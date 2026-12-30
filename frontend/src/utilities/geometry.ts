import { coordReduce, area, feature, geomEach } from '@turf/turf';
import { type Feature, type MultiPolygon, type Polygon, type Position } from 'geojson';

export const countCoords = (geojson: Polygon | MultiPolygon) => {
  return coordReduce(geojson, (sum: number) => sum + 1, 0);
};

/**
 * Returns the appropriate WGS84 coordinate decimal precision
 * based on the total area of a geometry (in square meters).
 */
export const getPrecisionFromArea = (areaSqMeters: number): number => {
  const km2 = areaSqMeters / 1_000_000;
  if (km2 > 100_000) return 2; // > 100,000 km²     — region
  if (km2 > 10_000) return 3; // > 10,000 km²       — city
  if (km2 > 100) return 4; // > 100 km²
  if (km2 > 0.1) return 5; // > 100,000 m²
  if (km2 > 0.001) return 6; // > 1000 m²
  return 7;
};

export const removeCollapsedPolygons = (feature: Feature) => {
  if (feature.geometry.type === 'Polygon') {
    // Convert to MultiPolygon logic for uniform handling
    const validRings = feature.geometry.coordinates.filter(ring => ring.length >= 4);
    if (validRings.length === 0) return null; // entire polygon collapsed
    return {
      ...feature,
      geometry: { ...feature.geometry, coordinates: validRings },
    };
  }

  if (feature.geometry.type === 'MultiPolygon') {
    const validPolygons = feature.geometry.coordinates
      // Each polygon is an array of rings; keep only polygons where the outer ring is valid
      .map(polygon => polygon.filter(ring => ring.length >= 4))
      .filter(polygon => polygon.length > 0); // drop polygons with no valid outer ring

    if (validPolygons.length === 0) return null; // entire multipolygon collapsed
    return {
      ...feature,
      geometry: { ...feature.geometry, coordinates: validPolygons },
    };
  }

  return feature;
};

export const removeZeroAreaPolygons = (input: Feature) => {
  if (input.geometry.type !== 'MultiPolygon') return input;

  const validPolygons = input.geometry.coordinates.filter(polygonCoords => {
    const tempFeature = feature({ type: 'Polygon', coordinates: polygonCoords });
    return area(tempFeature) > 0; // drop if collapsed to a line/point
  });

  if (validPolygons.length === 0) return null;
  return {
    ...input,
    geometry: { ...input.geometry, coordinates: validPolygons },
  };
};

export const removeDuplicateCoords = (coords: Position[]) => {
  return coords.filter((coord, i) => {
    if (i === 0) return true;
    const prev = coords[i - 1];
    return coord[0] !== prev[0] || coord[1] !== prev[1];
  });
};

export const deduplicateGeometry = (feature: Feature) => {
  const type = feature.geometry.type;

  const processRing = (ring: Position[]) => {
    const deduped = removeDuplicateCoords(ring);
    // Re-close the ring if the closing point was removed
    const first = deduped[0];
    const last = deduped[deduped.length - 1];
    if (first[0] !== last[0] || first[1] !== last[1]) {
      deduped.push([...first]);
    }
    return deduped;
  };

  if (type === 'Polygon') {
    return {
      ...feature,
      geometry: {
        ...feature.geometry,
        coordinates: feature.geometry.coordinates.map(processRing),
      },
    };
  }

  if (type === 'MultiPolygon') {
    return {
      ...feature,
      geometry: {
        ...feature.geometry,
        coordinates: feature.geometry.coordinates.map(polygon => polygon.map(processRing)),
      },
    };
  }

  return feature;
};

export const removeSmallPolygons = (input: Feature, minAreaM2: number) => {
  if (input.geometry.type !== 'MultiPolygon') return input;

  const validPolygons = input.geometry.coordinates.filter(polygonCoords => {
    const tempFeature = feature({ type: 'Polygon', coordinates: polygonCoords });
    return area(tempFeature) >= minAreaM2;
  });

  if (validPolygons.length === 0) return null;

  // Downgrade to Polygon if only one polygon remains
  if (validPolygons.length === 1) {
    return feature(
      {
        type: 'Polygon',
        coordinates: validPolygons[0],
      },
      input.properties,
    );
  }

  return feature(
    {
      type: 'MultiPolygon',
      coordinates: validPolygons,
    },
    input.properties,
  );
};

// WGS84, the ellipsoid the backend measures areas on (PostGIS ST_Area on geography)
const WGS84_A = 6_378_137;
const WGS84_F = 1 / 298.257223563;
const E2 = WGS84_F * (2 - WGS84_F);
const E = Math.sqrt(E2);

// The "q" function of the authalic latitude (Snyder, Map Projections: A Working Manual, eq. 3-12)
const authalicQ = (sinLat: number) =>
  (1 - E2) * (sinLat / (1 - E2 * sinLat * sinLat) - (1 / (2 * E)) * Math.log((1 - E * sinLat) / (1 + E * sinLat)));

const Q_POLE = authalicQ(1);
// The sphere with the same surface area as the ellipsoid
const AUTHALIC_RADIUS = WGS84_A * Math.sqrt(Q_POLE / 2);

const toRadians = (degrees: number) => (degrees * Math.PI) / 180;

// The latitude on the authalic sphere that keeps areas as on the ellipsoid, in radians
const authalicLatitude = (latDegrees: number) => Math.asin(Math.max(-1, Math.min(1, authalicQ(Math.sin(toRadians(latDegrees))) / Q_POLE)));

// The area of a ring in m², with no sign. Each edge is a great circle on the authalic
// sphere; the sum is of the signed areas between each edge and the pole.
const ringArea = (ring: Position[]) => {
  let excess = 0;
  for (let i = 0; i < ring.length - 1; i++) {
    const t1 = Math.tan(authalicLatitude(ring[i][1]) / 2);
    const t2 = Math.tan(authalicLatitude(ring[i + 1][1]) / 2);
    const halfDeltaLon = toRadians(ring[i + 1][0] - ring[i][0]) / 2;
    excess += 2 * Math.atan2(Math.tan(halfDeltaLon) * (t1 + t2), 1 + t1 * t2);
  }
  return Math.abs(excess) * AUTHALIC_RADIUS * AUTHALIC_RADIUS;
};

const polygonArea = (rings: Position[][]) => rings.reduce((sum, ring, i) => (i === 0 ? sum + ringArea(ring) : sum - ringArea(ring)), 0);

/**
 * The area of the polygons in `geojson`, in m², on the WGS84 ellipsoid rather than on
 * a sphere like Turf's `area`, so that it matches the backend's areas: to within 0.002% for
 * a country-sized area and 0.03% for a continent-sized one.
 */
export const ellipsoidalArea = (geojson: GeoJSON.GeoJSON): number => {
  let total = 0;
  geomEach(geojson as Parameters<typeof geomEach>[0], geometry => {
    if (geometry?.type === 'Polygon') total += polygonArea(geometry.coordinates);
    if (geometry?.type === 'MultiPolygon') geometry.coordinates.forEach(rings => (total += polygonArea(rings)));
  });
  return total;
};

const AREA_FORMAT = new Intl.NumberFormat('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

/**
 * An area in km² as the app writes it everywhere: commas between thousands and
 * 2 decimals, e.g. "25,276.31"; "< 0.01" for areas that would round to 0.00.
 */
export const formatAreaKm2 = (km2: number): string => (km2 > 0 && km2 < 0.005 ? '< 0.01' : AREA_FORMAT.format(km2));

/** The area all `geometries` cover, written in km² as by formatAreaKm2; PluginContext.formatArea. */
export const formatGeometriesArea = (geometries: GeoJSON.GeoJSON[]): string =>
  formatAreaKm2(geometries.reduce((sum, geometry) => sum + ellipsoidalArea(geometry), 0) / 1_000_000);

/** The area of a map selection's first feature, in km²; undefined with nothing selected. */
export const selectionAreaKm2 = (selection: { features: GeoJSON.GeoJSON[] }): number | undefined => {
  if (!selection.features.length) return undefined;
  return ellipsoidalArea(selection.features[0]) / 1_000_000;
};
