import { areaName, describeFilter, joinAreaAndFilter, type FilterNames } from '../../src/domain/mapDescription';
import { GISDataType } from '../../src/types/backend';

const NAMES: FilterNames = {
  soilProperties: [
    { id: 'ph', property_name: 'pH' },
    { id: 'organic-matter', property_name: 'Organic matter' },
    { id: 'clay', property_name: 'Clay' },
  ],
  rasterCategories: [
    { id: 'agro_ecological_zones', name: 'Agroecological zones', mappings: { '3': 'Tropical lowland semi-arid' } },
    { id: 'soil_groups', name: 'Soil Groups', mappings: { '1': 'Leptosols', '2': 'Planosols', '7': 'Planosols' } },
    { id: 'land_cover', name: 'Land Cover', mappings: null },
  ],
  licenses: [
    { id: 'cc-by-4-0', name: 'CC BY 4.0' },
    { id: 'odbl', name: 'ODbL' },
  ],
};

describe('areaName', () => {
  const t = (key: string) => `t:${key}`;

  it('is a searched place by its name, whatever was selected', () => {
    expect(areaName(t, 'country', 'France')).toBe('France');
    expect(areaName(t, undefined, 'Turin, Italy')).toBe('Turin, Italy');
  });

  it('names what has no name by how it was picked', () => {
    expect(areaName(t, 'drawn-polygon', undefined)).toBe('t:area_name.drawn_polygon');
    expect(areaName(t, 'h3-cell', '  ')).toBe('t:area_name.h3_cell');
    expect(areaName(t, 'continent', undefined)).toBe('t:area_name.other');
  });

  it('is the map view when nothing is selected', () => {
    expect(areaName(t, undefined, undefined)).toBe('t:area_name.map_view');
  });
});

describe('describeFilter', () => {
  it('is empty when nothing is picked', () => {
    expect(describeFilter({}, NAMES)).toBe('');
  });

  it('names soil properties, raster classes, horizons, the period and licenses, in that order and each once', () => {
    expect(
      describeFilter(
        {
          licenses: ['odbl', 'cc-by-4-0'],
          min_sampling_date: '2015-01-01',
          max_sampling_date: '2020-12-31',
          horizons: ['A'],
          raster_filters: { soil_groups: [1, 2, 7], agro_ecological_zones: [3] },
          soil_properties: ['organic-matter', 'ph'],
        },
        NAMES,
      ),
    ).toBe('pH, Organic matter, Tropical lowland semi-arid, Leptosols, Planosols, A, 2015-2020, ODbL, CC BY 4.0');
  });

  it('leaves out Data type, Data access and depth', () => {
    expect(
      describeFilter(
        { data_types: [GISDataType.POINT], visibility: 'public', min_depth: 0, max_depth: 30, soil_properties: ['clay'] },
        NAMES,
      ),
    ).toBe('Clay');
  });

  it('names a raster value without a label by its filter, and an unknown license by its id', () => {
    expect(describeFilter({ raster_filters: { land_cover: [40] }, licenses: ['gone'] }, NAMES)).toBe('Land Cover 40, gone');
  });

  it('shows a period with one bound only by that bound', () => {
    expect(describeFilter({ min_sampling_date: '2015-01-01' }, NAMES)).toBe('≥ 2015');
    expect(describeFilter({ max_sampling_date: '2020-12-31' }, NAMES)).toBe('≤ 2020');
  });
});

describe('joinAreaAndFilter', () => {
  it('puts the area first, alone when nothing is picked', () => {
    expect(joinAreaAndFilter('My polygon', 'pH, Trees')).toBe('My polygon, pH, Trees');
    expect(joinAreaAndFilter('Map view', '')).toBe('Map view');
  });
});
