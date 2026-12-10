import {
  NO_CATALOGUE_FILTERS,
  catalogueFilterOptions,
  catalogueStats,
  filterCatalogue,
  filtersOf,
  formatDepthRange,
  formatObservationCount,
  normaliseSearchText,
  publishedDatasets,
  searchCatalogue,
  toCatalogueDatasets,
  updatePicks,
} from '../../src/utilities/dataCatalogue';
import { GISDataType, IngestionStatus, type Dataset, type License, type SoilProperty } from '../../src/types/backend';

const dataset = (overrides: Partial<Dataset>): Dataset =>
  ({
    id: 'slug',
    slug: 'slug',
    name: 'Name',
    status: IngestionStatus.PUBLISHED,
    visibility: 'public',
    spatial_extent: null,
    created_at: new Date(0),
    updated_at: null,
    created_by: 'someone',
    ...overrides,
  }) as Dataset;

const soilProperty = (id: string, name: string) => ({ id, property_name: name }) as SoilProperty;

// On the wire a License's id is its slug
const license = (id: string, name: string) => ({ id, name }) as License;

describe('publishedDatasets', () => {
  it('leaves out the unpublished Datasets a Privileged caller is also sent', () => {
    const result = publishedDatasets([dataset({ id: 'published' }), dataset({ id: 'loaded', status: IngestionStatus.LOADED })]);
    expect(result.map(d => d.id)).toEqual(['published']);
  });

  it('is empty without data', () => {
    expect(publishedDatasets(undefined)).toEqual([]);
  });
});

describe('toCatalogueDatasets', () => {
  it('sorts by name, ignoring case', () => {
    const result = toCatalogueDatasets([
      dataset({ id: 'c', name: 'iSDAsoil' }),
      dataset({ id: 'a', name: 'WoSIS' }),
      dataset({ id: 'b', name: 'gSSURGO' }),
    ]);
    expect(result.map(d => d.name)).toEqual(['gSSURGO', 'iSDAsoil', 'WoSIS']);
  });

  it('names each soil property once, whatever its procedures', () => {
    const [result] = toCatalogueDatasets(
      [
        dataset({
          measured_properties: [
            { soil_property_id: 'ph', procedure_id: 'water' },
            { soil_property_id: 'ph', procedure_id: 'cacl2' },
            { soil_property_id: 'clay', procedure_id: 'x' },
          ],
        }),
      ],
      [soilProperty('ph', 'pH'), soilProperty('clay', 'Clay'), soilProperty('sand', 'Sand')],
    );
    expect(result.soilProperties).toEqual([
      { id: 'ph', name: 'pH' },
      { id: 'clay', name: 'Clay' },
    ]);
  });

  it('skips the null entries some older Datasets hold', () => {
    const [result] = toCatalogueDatasets(
      [
        dataset({
          measured_properties: [null, { soil_property_id: 'ph', procedure_id: 'x' }] as unknown as Dataset['measured_properties'],
        }),
      ],
      [soilProperty('ph', 'pH')],
    );
    expect(result.soilProperties).toEqual([{ id: 'ph', name: 'pH' }]);
  });

  it('labels the data type as the map filter does, and marks private Datasets', () => {
    const [result] = toCatalogueDatasets([dataset({ gis_datatype: GISDataType.POLYGONAL, visibility: 'private' })]);
    expect(result.dataType).toBe('polygonal');
    expect(result.dataTypeLabel).toBe('Polygonal');
    expect(result.isPrivate).toBe(true);
  });

  it("keeps the Dataset's own licenses, or none, skipping null entries", () => {
    const [none, nulls, some] = toCatalogueDatasets([
      dataset({ name: 'A' }),
      dataset({ name: 'B', licenses: [null] as unknown as string[] }),
      dataset({ name: 'C', licenses: ['cc-by-4-0', 'odbl-v1-0'] }),
    ]);
    expect(none.licenses).toEqual([]);
    expect(nulls.licenses).toEqual([]);
    expect(some.licenses).toEqual(['cc-by-4-0', 'odbl-v1-0']);
  });

  it('keeps only the text of the name, full name and rich-text description, and searches that alone', () => {
    const results = toCatalogueDatasets([
      dataset({
        id: 'earthworms',
        name: 'Earthworms <b>Paraná</b>',
        full_name: '<i>Earthworms</i> of Paraná',
        description: '<p>Studies in <span style="color: red">Paraná</span>.</p><p>Chemical data: pH &gt; 5.</p>',
      }),
      dataset({ id: 'empty', description: '<p><br></p>' }),
    ]);
    const [earthworms, empty] = results;

    expect(earthworms.name).toBe('Earthworms Paraná');
    expect(earthworms.fullName).toBe('Earthworms of Paraná');
    expect(earthworms.description).toBe('Studies in Paraná. Chemical data: pH > 5.');
    expect(empty.description).toBeNull();
    expect(searchCatalogue(results, 'span')).toEqual([]);
    expect(searchCatalogue(results, 'parana data').map(d => d.id)).toEqual(['earthworms']);
  });
});

describe('searchCatalogue', () => {
  const datasets = toCatalogueDatasets(
    [
      dataset({
        id: 'afsis',
        name: 'AfSIS Nutrient',
        full_name: 'Africa SoilGrids nutrients',
        measured_properties: [{ soil_property_id: 'n', procedure_id: 'x' }],
      }),
      dataset({ id: 'lucas', name: 'LUCAS 2018', description: 'Topsoil survey across Europe, Österreich included' }),
    ],
    [soilProperty('n', 'Nitrogen')],
  );

  it('returns everything for an empty query', () => {
    expect(searchCatalogue(datasets, '  ')).toHaveLength(2);
  });

  it('needs every word, found in any field the card shows', () => {
    expect(searchCatalogue(datasets, 'nitrogen africa').map(d => d.id)).toEqual(['afsis']);
    expect(searchCatalogue(datasets, 'nitrogen europe')).toEqual([]);
  });

  it('ignores case and accents', () => {
    expect(searchCatalogue(datasets, 'OSTERREICH').map(d => d.id)).toEqual(['lucas']);
  });
});

describe('filterCatalogue', () => {
  const datasets = toCatalogueDatasets(
    [
      dataset({
        id: 'afsis',
        name: 'AfSIS',
        gis_datatype: GISDataType.RASTER,
        measured_properties: [
          { soil_property_id: 'n', procedure_id: 'x' },
          { soil_property_id: 'p', procedure_id: 'x' },
        ],
        licenses: ['cc-by-4-0'],
      }),
      dataset({
        id: 'lucas',
        name: 'LUCAS',
        gis_datatype: GISDataType.POINT,
        visibility: 'private',
        measured_properties: [{ soil_property_id: 'ph', procedure_id: 'x' }],
        licenses: ['cc-by-4-0', 'odbl-v1-0'],
      }),
      dataset({
        id: 'wosis',
        name: 'WoSIS',
        gis_datatype: GISDataType.POINT,
        measured_properties: [{ soil_property_id: 'n', procedure_id: 'x' }],
      }),
    ],
    [soilProperty('n', 'Nitrogen'), soilProperty('p', 'Phosphorus'), soilProperty('ph', 'pH')],
  );
  const ids = (filters: Partial<typeof NO_CATALOGUE_FILTERS>) =>
    filterCatalogue(datasets, { ...NO_CATALOGUE_FILTERS, ...filters }).map(d => d.id);

  it('keeps everything with no filter used', () => {
    expect(ids({})).toEqual(['afsis', 'lucas', 'wosis']);
  });

  it('matches any of the values selected in one filter', () => {
    expect(ids({ soilProperties: ['p', 'ph'] })).toEqual(['afsis', 'lucas']);
    expect(ids({ dataTypes: ['raster', 'point'] })).toEqual(['afsis', 'lucas', 'wosis']);
  });

  it('needs every filter used to match', () => {
    expect(ids({ soilProperties: ['n'], dataTypes: ['point'] })).toEqual(['wosis']);
    expect(ids({ dataTypes: ['point'], access: ['private'] })).toEqual(['lucas']);
    expect(ids({ soilProperties: ['ph'], access: ['public'] })).toEqual([]);
    expect(ids({ dataTypes: ['raster'], licenses: ['odbl-v1-0'] })).toEqual([]);
  });

  it('matches a Dataset whose own list has any license picked, and never one with no license', () => {
    expect(ids({ licenses: ['odbl-v1-0'] })).toEqual(['lucas']);
    expect(ids({ licenses: ['cc-by-4-0', 'odbl-v1-0'] })).toEqual(['afsis', 'lucas']);
  });
});

describe('updatePicks', () => {
  it('adds new values last, after picks in other filters', () => {
    const picks = updatePicks([{ filter: 'soilProperties', code: 'ph' }], 'dataTypes', ['raster']);

    expect(updatePicks(picks, 'soilProperties', ['clay', 'ph'])).toEqual([
      { filter: 'soilProperties', code: 'ph' },
      { filter: 'dataTypes', code: 'raster' },
      { filter: 'soilProperties', code: 'clay' },
    ]);
  });

  it('drops the values no longer held, from that filter only', () => {
    const picks = [
      { filter: 'access' as const, code: 'private' },
      { filter: 'dataTypes' as const, code: 'private' },
    ];

    expect(updatePicks(picks, 'access', [])).toEqual([{ filter: 'dataTypes', code: 'private' }]);
  });
});

describe('filtersOf', () => {
  it('groups the picks by filter', () => {
    expect(
      filtersOf([
        { filter: 'soilProperties', code: 'ph' },
        { filter: 'access', code: 'public' },
        { filter: 'soilProperties', code: 'clay' },
      ]),
    ).toEqual({ soilProperties: ['ph', 'clay'], dataTypes: [], access: ['public'], licenses: [] });
  });

  it('is no filter at all with no picks', () => {
    expect(filtersOf([])).toEqual(NO_CATALOGUE_FILTERS);
  });
});

describe('catalogueFilterOptions', () => {
  it('offers only the values some Dataset has, soil properties by name', () => {
    const options = catalogueFilterOptions(
      toCatalogueDatasets(
        [
          dataset({
            id: 'a',
            gis_datatype: GISDataType.POINT,
            measured_properties: [
              { soil_property_id: 'ph', procedure_id: 'x' },
              { soil_property_id: 'clay', procedure_id: 'x' },
            ],
          }),
          dataset({ id: 'b', gis_datatype: GISDataType.POINT, measured_properties: [{ soil_property_id: 'clay', procedure_id: 'x' }] }),
        ],
        [soilProperty('ph', 'pH'), soilProperty('clay', 'Clay'), soilProperty('sand', 'Sand')],
      ),
    );

    expect(options).toEqual({
      soilProperties: [
        { code: 'clay', name: 'Clay' },
        { code: 'ph', name: 'pH' },
      ],
      dataTypes: [{ code: 'point', name: 'Point' }],
      access: [{ code: 'public', name: 'Public' }],
      licenses: [],
    });
  });

  it('offers each license some Dataset lists once, by short name A–Z, or by slug when unknown', () => {
    const options = catalogueFilterOptions(
      toCatalogueDatasets([
        dataset({ id: 'a', licenses: ['odbl-v1-0', 'cc-by-4-0'] }),
        dataset({ id: 'b', licenses: ['cc-by-4-0', 'gone'] }),
        dataset({ id: 'c' }),
      ]),
      [license('cc-by-4-0', 'CC BY 4.0'), license('odbl-v1-0', 'ODbL v1.0'), license('cc0-1-0', 'CC0 1.0')],
    );

    expect(options.licenses).toEqual([
      { code: 'cc-by-4-0', name: 'CC BY 4.0' },
      { code: 'gone', name: 'gone' },
      { code: 'odbl-v1-0', name: 'ODbL v1.0' },
    ]);
  });

  it('lists data types and access in the map filter order', () => {
    const options = catalogueFilterOptions(
      toCatalogueDatasets([
        dataset({ id: 'a', gis_datatype: GISDataType.POLYGONAL, visibility: 'public' }),
        dataset({ id: 'b', gis_datatype: GISDataType.POINT, visibility: 'private' }),
      ]),
    );

    expect(options.dataTypes.map(option => option.code)).toEqual(['point', 'polygonal']);
    expect(options.access.map(option => option.code)).toEqual(['private', 'public']);
  });
});

describe('normaliseSearchText', () => {
  it('lowercases and drops accents', () => {
    expect(normaliseSearchText('Paraná Ö')).toBe('parana o');
  });
});

describe('formatObservationCount', () => {
  it.each([
    [999, '999'],
    [418_000, '418,000'],
    [418_312, '418,000+'],
    [1_234_567, '1,230,000+'],
  ])('shows %d as %s', (count, expected) => {
    expect(formatObservationCount(count)).toBe(expected);
  });
});

describe('formatDepthRange', () => {
  it.each([
    [0, 200, '0-2m'],
    [5, 150, '0.05-1.5m'],
    [0, 30, '0-30cm'],
  ])('shows %d-%d cm as %s', (min, max, expected) => {
    expect(formatDepthRange(min, max)).toBe(expected);
  });
});

describe('catalogueStats', () => {
  it('works out the four figures over the given Datasets', () => {
    const stats = catalogueStats([
      dataset({
        n_observations: '300000',
        reference_period_start: '1918',
        reference_period_stop: '2000-06',
        soil_depth: { min: 0, max: 30 },
      }),
      dataset({
        n_observations: '118312',
        reference_period_start: '2015-01-01',
        reference_period_stop: '2025-12-31',
        soil_depth: { min: 0, max: 200 },
      }),
      dataset({ n_raster_layers: 1200, reference_period_start: '2020', reference_period_stop: null }),
      dataset({ n_raster_layers: 79 }),
    ]);
    expect(stats).toEqual({
      observations: '418,000+',
      years: { range: '1918-2025', first: 1918 },
      rasterLayers: '1,279',
      depth: '0-2m',
    });
  });

  it('leaves out a figure with no data behind it', () => {
    expect(catalogueStats([dataset({ n_observations: null, n_raster_layers: 0 })])).toEqual({});
  });

  it('shows a single year once', () => {
    expect(catalogueStats([dataset({ reference_period_start: '2020', reference_period_stop: '2020-12' })]).years).toEqual({
      range: '2020',
      first: 2020,
    });
  });
});
