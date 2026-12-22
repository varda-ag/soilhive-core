import { renderHook } from '@testing-library/react';
import { useMySavedSearchRows } from 'hooks/useMySavedSearchRows';
import { useFilterNames } from 'hooks/useFilterDescription';
import { useSavedSearches } from 'hooks/useSavedSearches';
import type { SavedSearchDTO } from 'types/backend';

jest.mock('hooks/useSavedSearches', () => ({ useSavedSearches: jest.fn() }));
jest.mock('hooks/useFilterDescription', () => ({ useFilterNames: jest.fn() }));

const NAMES = {
  soilProperties: [{ id: 'ph', property_name: 'pH' }],
  rasterCategories: [{ id: 'land_cover', name: 'Land Cover', mappings: { '10': 'Trees' } }],
  licenses: [],
};

const savedSearch = (
  id: string,
  overrides: Partial<SavedSearchDTO> = {},
  mapLink: Partial<SavedSearchDTO['map_link']> = {},
): SavedSearchDTO => ({
  id,
  name: `Search ${id}`,
  show_in_filter_panel: false,
  map_link: {
    filter_id: `full-${id}`,
    coverage_filter_id: `coverage-${id}`,
    bbox: [29.3, -11.7, 40.4, -1],
    selection_type: 'country',
    location_name: 'Tanzania',
    datasets: [],
    all_datasets: true,
    search: '',
    coverage_map: null,
    ...mapLink,
  },
  area_m2: 945_087_000_000,
  parameters: { soil_properties: ['ph'], raster_filters: { land_cover: [10] } },
  created_at: '2026-11-17T12:09:21.000Z',
  updated_at: '2026-11-17T12:09:21.000Z',
  ...overrides,
});

// As React Query gives it, newest first
const mockList = (data: SavedSearchDTO[] | undefined, { isPending = false, isLoadingError = false } = {}) =>
  (useSavedSearches as jest.Mock).mockReturnValue({ data, isPending, isLoadingError });

describe('useMySavedSearchRows', () => {
  beforeEach(() => {
    (useFilterNames as jest.Mock).mockReturnValue(NAMES);
  });

  afterEach(() => {
    jest.clearAllMocks();
  });

  it('gives each Saved Search its place, area, Filter description and Map link, in the list order', () => {
    mockList([savedSearch('s2', { show_in_filter_panel: true }), savedSearch('s1')]);

    const { rows, isLoading } = renderHook(() => useMySavedSearchRows()).result.current;

    expect(isLoading).toBe(false);
    expect(rows.map(row => row.id)).toEqual(['s2', 's1']);
    expect(rows[0]).toEqual({
      id: 's2',
      name: 'Search s2',
      location: 'Tanzania',
      areaM2: 945_087_000_000,
      filtersApplied: 'pH, Trees',
      createdAt: '2026-11-17T12:09:21.000Z',
      showInFilterPanel: true,
      filterId: 'full-s2',
      mapLinkSearch:
        'filterId=full-s2&coverageFilterId=coverage-s2&bbox=29.3,-11.7,40.4,-1&selectionType=country&locationName=Tanzania&allDatasets=true',
    });
  });

  it.each([
    ['drawn-polygon', null, 'My polygon'],
    ['h3-cell', null, 'My map cell'],
    [null, null, 'Map view'],
  ] as const)('names an area of type %s with no place name as the map does: %s', (selectionType, locationName, location) => {
    mockList([savedSearch('s1', {}, { selection_type: selectionType, location_name: locationName })]);

    expect(renderHook(() => useMySavedSearchRows()).result.current.rows[0].location).toBe(location);
  });

  it('describes a search that filters nothing but its area as empty', () => {
    mockList([savedSearch('s1', { parameters: {} })]);

    expect(renderHook(() => useMySavedSearchRows()).result.current.rows[0].filtersApplied).toBe('');
  });

  it('is loading, with no rows, until the names of the filters have loaded too', () => {
    mockList([savedSearch('s1')]);
    (useFilterNames as jest.Mock).mockReturnValue(undefined);

    expect(renderHook(() => useMySavedSearchRows()).result.current).toEqual({ rows: [], isLoading: true, isError: false });
  });

  it('says the read failed without waiting for the names', () => {
    mockList(undefined, { isLoadingError: true });
    (useFilterNames as jest.Mock).mockReturnValue(undefined);

    expect(renderHook(() => useMySavedSearchRows()).result.current).toEqual({ rows: [], isLoading: false, isError: true });
  });
});
