import { renderHook } from '@testing-library/react';
import useAvailability from 'hooks/useAvailability';
import { usePickedFilterNames } from 'hooks/usePickedFilterNames';

jest.mock('hooks/useAvailability', () => ({
  __esModule: true,
  default: jest.fn(),
}));

const SOIL_PROPERTIES = [
  { id: 'ph', property_name: 'pH' },
  { id: 'organic-matter', property_name: 'Organic matter' },
  { id: 'clay', property_name: 'Clay' },
];

const RASTER_CATEGORIES = [
  { id: 'agro_ecological_zones', name: 'Agroecological zones', mappings: { '3': 'Tropical lowland semi-arid' } },
  { id: 'soil_groups', name: 'Soil Groups', mappings: { '1': 'Leptosols', '2': 'Planosols', '7': 'Planosols' } },
  { id: 'land_cover', name: 'Land Cover', mappings: null },
];

const mockAvailability = (picked: { soilProperties?: string[]; rasterFilters?: Record<string, number[]>; horizons?: string[] }) =>
  (useAvailability as jest.Mock).mockReturnValue({
    allSoilProperties: SOIL_PROPERTIES,
    selectedSoilProperties: picked.soilProperties ?? [],
    allRasterCategories: RASTER_CATEGORIES,
    datasetFilters: { raster_filters: picked.rasterFilters, horizons: picked.horizons },
  });

describe('usePickedFilterNames', () => {
  it('names nothing when no filter is picked', () => {
    mockAvailability({});

    expect(renderHook(() => usePickedFilterNames()).result.current).toEqual([]);
  });

  it('names the soil properties, then the raster classes, then the horizons, each once', () => {
    mockAvailability({
      soilProperties: ['organic-matter', 'ph'],
      rasterFilters: { soil_groups: [1, 2, 7], agro_ecological_zones: [3] },
      horizons: ['A'],
    });

    expect(renderHook(() => usePickedFilterNames()).result.current).toEqual([
      'pH',
      'Organic matter',
      'Tropical lowland semi-arid',
      'Leptosols',
      'Planosols',
      'A',
    ]);
  });

  it('names a raster value without a label by its filter', () => {
    mockAvailability({ rasterFilters: { land_cover: [40] } });

    expect(renderHook(() => usePickedFilterNames()).result.current).toEqual(['Land Cover 40']);
  });
});
