import type { Polygon } from 'geojson';
import { bboxPolygon } from '@turf/turf';
import {
  buildMapLinkSearch,
  buildRequestMapLinkSearch,
  isSameFilterContent,
  savedMapLinkSearch,
  toSavedMapLink,
  parseMapLink,
  parseSelectionType,
  restoreMapLink,
  type MapLink,
  type MapLinkState,
} from '../../src/domain/mapLink';
import { GISDataType, type BackendStoredDataFilter } from '../../src/types/backend';

const nakuru: Polygon = {
  type: 'Polygon',
  coordinates: [
    [
      [36, -0.4],
      [36.2, -0.4],
      [36.2, -0.2],
      [36, -0.4],
    ],
  ],
};

const state: MapLinkState = {
  filterId: 'full-id',
  coverageFilterId: 'coverage-id',
  boundingBox: [35.123456789, -0.5, 36.75, 0.000001],
  selectionType: 'country',
  locationName: 'Nakuru, Kenya',
  selectedDatasets: ['wosis', 'lucas-2018'],
  isAllSelected: false,
  searchValue: 'soil grids',
  isDaiEnabled: true,
};

const fullFilter: BackendStoredDataFilter = {
  id: 'full-id',
  filter: {
    geometries: [nakuru],
    parameters: {
      soil_properties: ['ph'],
      data_types: [GISDataType.POINT],
      visibility: 'public',
      min_sampling_date: '2010-01-01',
      max_sampling_date: '2020-12-31',
    },
  },
};
// As the jsonb column gives it back: its keys in another order
const coverageFilter: BackendStoredDataFilter = {
  id: 'coverage-id',
  filter: {
    parameters: { max_sampling_date: '2020-12-31', min_sampling_date: '2010-01-01', soil_properties: ['ph'] },
    geometries: [nakuru],
  },
};
const link: MapLink = {
  filterId: 'full-id',
  coverageFilterId: 'coverage-id',
  bbox: [35, -1, 37, 1],
  selectionType: 'country',
  locationName: 'Nakuru, Kenya',
  datasets: ['wosis'],
  allDatasets: false,
  search: 'soil',
  coverageMap: false,
};
const daiConfig = { isEnabled: true, defaultValue: true };

describe('parseMapLink', () => {
  it('is no Map link without a Filter, whatever other params the URL has', () => {
    expect(parseMapLink('')).toBeUndefined();
    expect(parseMapLink('?utm_source=newsletter&bbox=1,2,3,4')).toBeUndefined();
  });

  it('reads every param', () => {
    expect(
      parseMapLink(
        '?filterId=f&coverageFilterId=c&bbox=1.5,-2,3,4&selectionType=h3-cell&locationName=Nakuru,%20Kenya&datasets=a,b&search=x&coverageMap=true',
      ),
    ).toEqual({
      filterId: 'f',
      coverageFilterId: 'c',
      bbox: [1.5, -2, 3, 4],
      selectionType: 'h3-cell',
      locationName: 'Nakuru, Kenya',
      datasets: ['a', 'b'],
      allDatasets: false,
      search: 'x',
      coverageMap: true,
    });
  });

  it('leaves out what it cannot read, and what the link does not say', () => {
    expect(parseMapLink('?filterId=f&bbox=1,2,3&selectionType=planet&allDatasets=true')).toEqual({
      filterId: 'f',
      coverageFilterId: undefined,
      bbox: undefined,
      selectionType: undefined,
      locationName: undefined,
      datasets: [],
      allDatasets: true,
      search: '',
      coverageMap: undefined,
    });
  });
});

describe('parseSelectionType', () => {
  it('reads a known type, and nothing selected from an absent or unknown one', () => {
    expect(parseSelectionType('h3-cell')).toBe('h3-cell');
    expect(parseSelectionType(null)).toBeUndefined();
    expect(parseSelectionType('undefined')).toBeUndefined();
  });
});

describe('buildMapLinkSearch', () => {
  it('writes the state with readable commas and the box to 5 decimals', () => {
    expect(buildMapLinkSearch(state)).toBe(
      'filterId=full-id&coverageFilterId=coverage-id&bbox=35.12346,-0.5,36.75,0&selectionType=country' +
        '&locationName=Nakuru,%20Kenya&datasets=wosis,lucas-2018&search=soil%20grids&coverageMap=true',
    );
  });

  it('leaves out the selection when nothing is selected, and the list params at their defaults', () => {
    expect(buildMapLinkSearch({ ...state, selectionType: undefined, selectedDatasets: [], searchValue: '', isDaiEnabled: false })).toBe(
      'filterId=full-id&coverageFilterId=coverage-id&bbox=35.12346,-0.5,36.75,0&coverageMap=false',
    );
  });

  it('writes "Select all" as a flag, not the Datasets it ticked', () => {
    const search = buildMapLinkSearch({ ...state, isAllSelected: true });

    expect(search).toContain('allDatasets=true');
    expect(search).not.toContain('datasets=');
  });

  it('is read back as written', () => {
    expect(parseMapLink(`?${buildMapLinkSearch(state)}`)).toEqual({
      filterId: 'full-id',
      coverageFilterId: 'coverage-id',
      bbox: [35.12346, -0.5, 36.75, 0],
      selectionType: 'country',
      locationName: 'Nakuru, Kenya',
      datasets: ['wosis', 'lucas-2018'],
      allDatasets: false,
      search: 'soil grids',
      coverageMap: true,
    });
  });
});

describe('buildRequestMapLinkSearch', () => {
  it("names a request's Filters and draws its area under the requester's name, which reads back", () => {
    const search = buildRequestMapLinkSearch({ filterId: 'full-1', coverageFilterId: 'coverage-1', locationName: 'Nakuru, Kenya & more' });

    expect(search).toBe(
      'filterId=full-1&coverageFilterId=coverage-1&selectionType=drawn-polygon&locationName=Nakuru,%20Kenya%20%26%20more',
    );
    expect(parseMapLink(`?${search}`)).toMatchObject({
      filterId: 'full-1',
      coverageFilterId: 'coverage-1',
      selectionType: 'drawn-polygon',
      locationName: 'Nakuru, Kenya & more',
      bbox: undefined,
    });
  });
});

describe('toSavedMapLink and savedMapLinkSearch', () => {
  const LINK =
    'filterId=full-id&coverageFilterId=coverage-id&bbox=35,-1,37,1&selectionType=country&locationName=Nakuru,%20Kenya&datasets=a,b&search=isda&coverageMap=true';

  it('keeps a Map link as a Saved Search does, each param in snake case', () => {
    expect(toSavedMapLink(LINK)).toEqual({
      filter_id: 'full-id',
      coverage_filter_id: 'coverage-id',
      bbox: [35, -1, 37, 1],
      selection_type: 'country',
      location_name: 'Nakuru, Kenya',
      datasets: ['a', 'b'],
      all_datasets: false,
      search: 'isda',
      coverage_map: true,
    });
  });

  it('turns it back into the same link', () => {
    expect(savedMapLinkSearch(toSavedMapLink(LINK)!)).toBe(LINK);
  });

  it('leaves to their defaults what the map view link does not say', () => {
    const saved = toSavedMapLink('filterId=full-id&coverageFilterId=coverage-id&bbox=0,0,1,1&allDatasets=true');

    expect(saved).toMatchObject({
      selection_type: null,
      location_name: null,
      datasets: [],
      all_datasets: true,
      search: '',
      coverage_map: null,
    });
    expect(savedMapLinkSearch(saved!)).toBe('filterId=full-id&coverageFilterId=coverage-id&bbox=0,0,1,1&allDatasets=true');
  });

  it.each([
    ['no Filter', 'utm_source=newsletter'],
    ['no coverage Filter', 'filterId=full-id&bbox=0,0,1,1'],
    ['no camera', 'filterId=full-id&coverageFilterId=coverage-id'],
  ])('has nothing to keep with %s', (_, search) => {
    expect(toSavedMapLink(search)).toBeUndefined();
  });
});

describe('isSameFilterContent', () => {
  it('ignores the order of keys and keys left undefined', () => {
    expect(
      isSameFilterContent(
        { geometries: [nakuru], parameters: { soil_properties: ['ph'], raster_filters: undefined, max_depth: 30 } },
        { parameters: { max_depth: 30, soil_properties: ['ph'] }, geometries: [nakuru] },
      ),
    ).toBe(true);
  });

  it('tells apart different criteria', () => {
    expect(isSameFilterContent({ geometries: [nakuru], parameters: { max_depth: 30 } }, { geometries: [nakuru], parameters: {} })).toBe(
      false,
    );
  });

  // The backend deduplicates Filters on these as sets and hands back the order first sent
  it('ignores the order of the values in a list criterion, and their repeats', () => {
    expect(
      isSameFilterContent(
        {
          geometries: [nakuru],
          parameters: {
            soil_properties: ['nitrogen-total', 'usda-texture'],
            data_types: [GISDataType.RASTER, GISDataType.POINT],
            raster_filters: { soil_group: [3, 1, 12] },
          },
        },
        {
          geometries: [nakuru],
          parameters: {
            soil_properties: ['usda-texture', 'nitrogen-total', 'usda-texture'],
            data_types: [GISDataType.POINT, GISDataType.RASTER],
            raster_filters: { soil_group: [1, 12, 3] },
          },
        },
      ),
    ).toBe(true);
  });

  // A Filter made through the API can list its depth ranges in any order; the backend hashes them as a set
  it('ignores the order of the depth ranges, and their repeats', () => {
    expect(
      isSameFilterContent(
        {
          geometries: [nakuru],
          parameters: { depth_ranges: [{ min_depth: 30, max_depth: 100 }, null, { min_depth: 200, max_depth: null }] },
        },
        {
          geometries: [nakuru],
          parameters: {
            depth_ranges: [{ max_depth: null, min_depth: 200 }, { min_depth: 30, max_depth: 100 }, null, { min_depth: 30, max_depth: 100 }],
          },
        },
      ),
    ).toBe(true);
  });

  it('tells apart different depth ranges, and no recorded depth from none at all', () => {
    const with30 = { geometries: [nakuru], parameters: { depth_ranges: [{ min_depth: 0, max_depth: 30 }] } };
    expect(isSameFilterContent(with30, { geometries: [nakuru], parameters: { depth_ranges: [{ min_depth: 0, max_depth: 50 }] } })).toBe(
      false,
    );
    expect(
      isSameFilterContent(with30, { geometries: [nakuru], parameters: { depth_ranges: [{ min_depth: 0, max_depth: 30 }, null] } }),
    ).toBe(false);
  });

  it('tells apart an empty list, which matches nothing, from none at all', () => {
    expect(isSameFilterContent({ geometries: [nakuru], parameters: { data_types: [] } }, { geometries: [nakuru], parameters: {} })).toBe(
      false,
    );
  });
});

describe('restoreMapLink', () => {
  it("puts back the selection, the panel and the list, on the link's own Filters", () => {
    const restored = restoreMapLink(link, fullFilter, coverageFilter, daiConfig);

    expect(restored).toEqual({
      map: {
        selection: { type: 'FeatureCollection', features: [{ type: 'Feature', geometry: nakuru, properties: {} }] },
        geometryFilter: [nakuru],
        boundingBox: [35, -1, 37, 1],
        selectionType: 'country',
        locationName: 'Nakuru, Kenya',
        showSelectionToolbar: true,
        isDaiEnabled: false,
      },
      availability: {
        selectedDatasets: ['wosis'],
        isAllSelected: false,
        searchValue: 'soil',
        datasetFrontendFilters: { type: ['point'], visibility: ['public'] },
        datasetFilters: fullFilter.filter.parameters,
        selectedSoilProperties: ['ph'],
        selectedTimeFilter: { min: 2010, max: 2020 },
      },
      filters: { full: fullFilter, coverage: coverageFilter },
    });
  });

  it("with nothing selected, keeps the Filter's box as the AOI and draws no selection", () => {
    const box = bboxPolygon([30, -5, 40, 5]).geometry;
    const full = { id: 'f', filter: { geometries: [box], parameters: {} } };
    const coverage = { id: 'c', filter: { geometries: [box], parameters: {} } };

    const restored = restoreMapLink({ ...link, selectionType: undefined, bbox: undefined }, full, coverage, daiConfig)!;

    expect(restored.map).toMatchObject({
      selection: { type: 'FeatureCollection', features: [] },
      geometryFilter: [box],
      // The camera falls back to the AOI's box when the link has none
      boundingBox: [30, -5, 40, 5],
      selectionType: 'drawn-polygon',
      locationName: undefined,
      showSelectionToolbar: false,
    });
  });

  it("turns the Coverage map off where administrators have since turned it off, and on by the theme's default when unsaid", () => {
    expect(restoreMapLink({ ...link, coverageMap: true }, fullFilter, coverageFilter, { isEnabled: false })!.map.isDaiEnabled).toBe(false);
    expect(restoreMapLink({ ...link, coverageMap: undefined }, fullFilter, coverageFilter, daiConfig)!.map.isDaiEnabled).toBe(true);
  });

  it('ticks nothing yet for "Select all": the provider ticks what this visitor may', () => {
    const restored = restoreMapLink({ ...link, allDatasets: true, datasets: [] }, fullFilter, coverageFilter, daiConfig)!;

    expect(restored.availability).toMatchObject({ selectedDatasets: [], isAllSelected: true });
  });

  // A visitor ticked them in another order than whoever first sent the coverage Filter's content
  it('uses a coverage Filter that came back with its soil properties in another order', () => {
    const full = {
      id: 'full-id',
      filter: { geometries: [nakuru], parameters: { soil_properties: ['nitrogen-total', 'usda-texture'], visibility: 'public' as const } },
    };
    const coverage = {
      id: 'coverage-id',
      filter: { geometries: [nakuru], parameters: { soil_properties: ['usda-texture', 'nitrogen-total'] } },
    };

    const restored = restoreMapLink(link, full, coverage, daiConfig);

    expect(restored?.filters).toEqual({ full, coverage });
    expect(restored?.availability.datasetFilters).toEqual(full.filter.parameters);
  });

  it('cannot use a coverage Filter that is not the full one without Data type and Data access', () => {
    const otherCoverage = { ...coverageFilter, filter: { ...coverageFilter.filter, parameters: { soil_properties: ['oc'] } } };

    expect(restoreMapLink(link, fullFilter, otherCoverage, daiConfig)).toBeUndefined();
  });

  it('cannot use a Filter with no geometries', () => {
    const empty = { id: 'f', filter: { geometries: [], parameters: {} } };

    expect(restoreMapLink(link, empty, { id: 'c', filter: { geometries: [], parameters: {} } }, daiConfig)).toBeUndefined();
  });
});
