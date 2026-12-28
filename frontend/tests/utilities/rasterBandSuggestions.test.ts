import {
  depthFromName,
  nameStem,
  propertyFromName,
  referencePeriodFromName,
  seriesKey,
  suggestBandMappings,
  unitFromBand,
} from 'utilities/rasterBandSuggestions';
import type { DataMappingObject, FileDescriptor, SoilProperty } from 'types/backend';

const property = (id: string, name: string, acronym: string, extra: Partial<SoilProperty> = {}): SoilProperty => ({
  id,
  property_name: name,
  property_acronym: acronym,
  category_id: 'c1',
  original_units_of_measurement: {},
  ...extra,
});

const CLAY = property('clay', 'Clay', 'CLAY', { original_units_of_measurement: { 'clay-pct': '%', 'clay-g-kg': 'g/kg' } });
const SOC = property('soil-organic-carbon', 'Soil organic carbon', 'SOC', {
  original_units_of_measurement: { 'soc-a': 'g/kg', 'soc-b': 'G/KG' },
});
const PH = property('ph-h2o', 'pH in water', 'PHH2O');
const NITROGEN = property('total-nitrogen', 'Nitrogen', 'N');
const TEXTURE = property('texture-class', 'Texture class', 'TEXT', { classes: { '1': { label: 'Sand' } } });
const PROPERTIES = [CLAY, SOC, PH, NITROGEN, TEXTURE];

const file = (id: string, name: string, bandCount = 1, categoryLabels?: Record<string, string>): FileDescriptor => ({
  id,
  name,
  created_at: '',
  created_by: '',
  metadata: {
    is_raster: true,
    size: [1, 1],
    band_count: bandCount,
    raster_bands: Array.from({ length: bandCount }, (_, i) => ({
      band_number: i + 1,
      data_type: 'Float32',
      ...(categoryLabels && { category_labels: categoryLabels }),
    })),
  },
});

const rowsOf = (files: FileDescriptor[]) =>
  files.flatMap(f =>
    f.metadata && f.metadata.is_raster
      ? f.metadata.raster_bands.map(b => ({ rowId: `${f.name}#${b.band_number}`, fileId: f.id, bandKey: b.band_number }))
      : [],
  );

describe('nameStem and seriesKey', () => {
  it('drops the extension and lower-cases the name', () => {
    expect(nameStem('Clay_0-5cm_Mean.TIF')).toBe('clay_0-5cm_mean');
  });

  it('keeps a decimal depth that looks like an extension', () => {
    expect(nameStem('clay_0-0.3m')).toBe('clay_0-0.3m');
  });

  it('gives one key to a depth series and to tiles of one map', () => {
    expect(seriesKey('clay_0-5cm_mean.tif')).toBe(seriesKey('clay_100-200cm_mean.tif'));
    expect(seriesKey('soc_tile_03.tif')).toBe(seriesKey('soc_tile_17.tif'));
  });

  it('gives different keys to different properties', () => {
    expect(seriesKey('clay_0-5cm.tif')).not.toBe(seriesKey('sand_0-5cm.tif'));
  });
});

describe('depthFromName', () => {
  it.each([
    ['clay_0-5cm_mean', { min: '0', max: '5' }],
    ['clay_0_5cm', { min: '0', max: '5' }],
    ['clay_15-30 cm', { min: '15', max: '30' }],
    ['clay_0-0.3m', { min: '0', max: '30' }],
    ['clay_0-30', { min: '0', max: '30' }],
    ['clay_0_30', { min: '0', max: '30' }],
    ['clay_0..30', { min: '0', max: '30' }],
    ['clay_030', { min: '0', max: '30' }],
    ['clay_0100', { min: '0', max: '100' }],
    ['clay_000_005cm', { min: '0', max: '5' }],
    ['clay_2015_0-30', { min: '0', max: '30' }],
    ['phh2o_0-5cm', { min: '0', max: '5' }],
  ])('reads %s as a depth', (stem, depth) => {
    expect(depthFromName(stem)).toEqual(depth);
  });

  it.each([
    ['clay', 'no numbers'],
    ['clay_30cm', 'one depth, not a range'],
    ['clay_30-0cm', 'an inverted range'],
    ['clay_0-6000cm', 'deeper than any soil survey'],
    ['clay_0-0.005m', 'not a whole centimetre'],
    ['clay_2000_2020', 'a pair of years'],
    ['clay_0-30_30-60', 'two different depths'],
    ['tile_03_04', 'padded tile numbers'],
    ['clay_000_005', 'padded numbers with no unit'],
    ['soc_tile_01', 'a tile number starting with 0'],
    ['soc_tile_001', 'a padded tile number'],
    ['clay_05', 'a single digit after the 0'],
    ['soc_v2020', 'a number inside a word'],
  ])('reads nothing from %s (%s)', stem => {
    expect(depthFromName(stem)).toBeNull();
  });
});

describe('referencePeriodFromName', () => {
  it('reads one year as start and stop', () => {
    expect(referencePeriodFromName('soc_2020')).toEqual({ start: '2020', stop: '2020' });
  });

  it('reads two years as start and stop, earliest first', () => {
    expect(referencePeriodFromName('soc_2020_2000')).toEqual({ start: '2000', stop: '2020' });
  });

  it('reads a year next to a depth', () => {
    expect(referencePeriodFromName('soc_0-30_2015')).toEqual({ start: '2015', stop: '2015' });
  });

  it('never reads a depth as a year', () => {
    expect(referencePeriodFromName('soc_1950-2000cm')).toBeNull();
  });

  it.each(['soc_20201', 'soc_1850', 'soc_2000_2010_2020', 'soc_0-30'])('reads nothing from %s', stem => {
    expect(referencePeriodFromName(stem)).toBeNull();
  });
});

describe('propertyFromName', () => {
  it('finds a property by its acronym, slug or name', () => {
    expect(propertyFromName('soc_0-30', PROPERTIES, false)).toBe(SOC.id);
    expect(propertyFromName('soil-organic-carbon_0-30', PROPERTIES, false)).toBe(SOC.id);
    expect(propertyFromName('soil_organic_carbon_0-30', PROPERTIES, false)).toBe(SOC.id);
    expect(propertyFromName('soilorganiccarbon_0-30', PROPERTIES, false)).toBe(SOC.id);
    expect(propertyFromName('phh2o_0-5cm_mean', PROPERTIES, false)).toBe(PH.id);
    expect(propertyFromName('clay_0-5cm_mean', PROPERTIES, false)).toBe(CLAY.id);
  });

  it('does not match a one-letter acronym, but does match the name', () => {
    expect(propertyFromName('n_0-30', PROPERTIES, false)).toBeNull();
    expect(propertyFromName('nitrogen_0-30', PROPERTIES, false)).toBe(NITROGEN.id);
  });

  it('does not match part of a word', () => {
    expect(propertyFromName('claystone_0-30', PROPERTIES, false)).toBeNull();
  });

  it('takes the longer name when one is found inside the other', () => {
    const carbon = property('carbon', 'Carbon', 'CARB');
    expect(propertyFromName('soil_organic_carbon', [...PROPERTIES, carbon], false)).toBe(SOC.id);
  });

  it('finds nothing when two properties are named in different words', () => {
    expect(propertyFromName('clay_soc', PROPERTIES, false)).toBeNull();
  });

  it.each(['clay_0-5cm_sd', 'clay_0-5cm_uncertainty', 'clay_0-5cm_q0.05', 'clay_0-5cm_q95', 'clay_count'])(
    'suggests nothing for the uncertainty band %s',
    stem => {
      expect(propertyFromName(stem, PROPERTIES, false)).toBeNull();
    },
  );

  it('keeps the median quantile', () => {
    expect(propertyFromName('clay_0-5cm_q0.5', PROPERTIES, false)).toBe(CLAY.id);
  });

  it('only matches properties with classes for a band with class labels', () => {
    expect(propertyFromName('clay_0-30', PROPERTIES, true)).toBeNull();
    expect(propertyFromName('text_0-30', PROPERTIES, true)).toBe(TEXTURE.id);
  });
});

describe('suggestBandMappings', () => {
  const suggest = (files: FileDescriptor[], saved: Record<string, DataMappingObject> = {}, readOnly: string[] = []) =>
    suggestBandMappings({
      rows: rowsOf(files),
      files,
      savedByFileId: saved,
      readOnlyFileIds: new Set(readOnly),
      properties: PROPERTIES,
    });

  it('fills property, depth and reference period from the name', () => {
    expect(suggest([file('f1', 'clay_0-30_2015.tif')])).toEqual({
      'clay_0-30_2015.tif#1': {
        conceptId: CLAY.id,
        minDepth: '0',
        maxDepth: '30',
        referencePeriodStart: '2015',
        referencePeriodStop: '2015',
      },
    });
  });

  // A File from a ZIP is named after its path in it
  it.each<[string, string, { conceptId?: string; minDepth: string; maxDepth: string; year?: string } | undefined]>([
    ['the file name before its folder', 'soc_2019/clay_0-5cm_2017.tif', { conceptId: CLAY.id, minDepth: '0', maxDepth: '5', year: '2017' }],
    ['the folder for what the file name leaves out', 'clay/0-5cm.tif', { conceptId: CLAY.id, minDepth: '0', maxDepth: '5' }],
    ['the nearest folder first', 'soc_maps/clay/2015/0-5cm.tif', { conceptId: CLAY.id, minDepth: '0', maxDepth: '5', year: '2015' }],
    ['no folder when the file name names two properties', 'clay/clay_soc_0-5cm.tif', { minDepth: '0', maxDepth: '5' }],
    ['no folder when the file name holds two depths', 'clay_0-30cm/0-5cm_5-15cm.tif', undefined],
    ['no property for an uncertainty', 'clay/0-5cm_sd.tif', { minDepth: '0', maxDepth: '5' }],
    ['no property in a folder of uncertainties', 'uncertainty/clay_0-5cm.tif', { minDepth: '0', maxDepth: '5' }],
  ])('reads %s', (_, name, expected) => {
    const { year, ...values } = expected ?? { year: undefined };
    const suggested = { ...values, ...(year && { referencePeriodStart: year, referencePeriodStop: year }) };
    expect(suggest([file('f1', name)])).toEqual(expected ? { [`${name}#1`]: suggested } : {});
  });

  it('does not take the files of two folders for one series', () => {
    const saved = { f1: { '1': { property_id: SOC.id, min_depth: 0, max_depth: 5 } } };
    const result = suggest([file('f1', 'soc/0-5cm.tif'), file('f2', 'clay/5-15cm.tif')], saved);
    expect(result['clay/5-15cm.tif#1']).toEqual({ conceptId: CLAY.id, minDepth: '5', maxDepth: '15' });
  });

  it('suggests no property without a depth, so the row never blocks Continue', () => {
    expect(suggest([file('f1', 'clay_2015.tif')])).toEqual({
      'clay_2015.tif#1': { referencePeriodStart: '2015', referencePeriodStop: '2015' },
    });
  });

  it('reads no property from the name of a multi-band file, but its depth and years', () => {
    expect(suggest([file('f1', 'clay_0-30.tif', 2)])).toEqual({
      'clay_0-30.tif#1': { minDepth: '0', maxDepth: '30' },
      'clay_0-30.tif#2': { minDepth: '0', maxDepth: '30' },
    });
  });

  it('copies the same band of a saved File of the series, with the depth from its own name, but not its resources', () => {
    const saved = {
      f1: {
        '1': {
          property_id: 'other-clay',
          conversion_id: 'pct',
          procedure_id: 'proc-1',
          min_depth: 0,
          max_depth: 5,
          reference_period_start: '2010',
          reference_period_stop: '2012',
          layer_description: 'Clay content',
          additional_resources: [{ file_id: 'manual' }],
        },
      },
    };
    const result = suggest([file('f1', 'clay_0-5cm.tif'), file('f2', 'clay_5-15cm.tif')], saved);
    expect(result).toEqual({
      'clay_5-15cm.tif#1': {
        conceptId: 'other-clay',
        unitId: 'pct',
        procedureId: 'proc-1',
        minDepth: '5',
        maxDepth: '15',
        referencePeriodStart: '2010',
        referencePeriodStop: '2012',
        layerDescription: 'Clay content',
      },
    });
  });

  it('copies the depth of a saved tile when neither name holds one', () => {
    const saved = { f1: { '1': { property_id: 'soc', min_depth: 0, max_depth: 30 } } };
    expect(suggest([file('f1', 'soc_tile_01.tif'), file('f2', 'soc_tile_02.tif')], saved)['soc_tile_02.tif#1']).toEqual({
      conceptId: 'soc',
      minDepth: '0',
      maxDepth: '30',
    });
  });

  it('ignores a File of the series with a different band count', () => {
    const saved = { f1: { '1': { property_id: 'soc', min_depth: 0, max_depth: 30 } } };
    expect(suggest([file('f1', 'soc_tile_01.tif', 2), file('f2', 'soc_tile_02.tif')], saved)).toEqual({});
  });

  it('suggests nothing for a band with a saved entry or for a loaded File', () => {
    const files = [file('f1', 'clay_0-30.tif'), file('f2', 'clay_30-60.tif')];
    expect(suggest(files, { f1: { '1': { property_id: 'clay' } } }, ['f2'])).toEqual({});
  });

  it('suggests nothing for a band a saved Band Mapping leaves out, even an empty one', () => {
    expect(suggest([file('f1', 'clay_0-30.tif')], { f1: {} })).toEqual({});
    expect(suggest([file('f1', 'stack_0-30.tif', 2)], { f1: { '1': { property_id: 'clay' } } })).toEqual({});
  });

  describe('from another Dataset (detected_band_mapping)', () => {
    const detected = (
      f: FileDescriptor,
      mapping: Record<string, { property_id: string; conversion_id: string | null; procedure_id: string | null }>,
    ) => {
      if (f.metadata?.is_raster) f.metadata.detected_band_mapping = mapping;
      return f;
    };

    it('fills the property, unit and laboratory method of each band of a multi-band File', () => {
      const f = detected(file('f1', 'stack_0-30cm.tif', 2), {
        '1': { property_id: 'clay', conversion_id: 'pct', procedure_id: 'proc-1' },
        '2': { property_id: 'soil-organic-carbon', conversion_id: null, procedure_id: null },
      });
      expect(suggest([f])).toEqual({
        'stack_0-30cm.tif#1': { conceptId: 'clay', unitId: 'pct', procedureId: 'proc-1', minDepth: '0', maxDepth: '30' },
        'stack_0-30cm.tif#2': { conceptId: 'soil-organic-carbon', minDepth: '0', maxDepth: '30' },
      });
    });

    it('comes after this Dataset, and the unit and method come with the property', () => {
      const saved = { f1: { '1': { property_id: 'soil-organic-carbon' } } };
      const f2 = detected(file('f2', 'clay_5-15cm.tif'), { '1': { property_id: 'clay', conversion_id: 'pct', procedure_id: 'proc-1' } });
      expect(suggest([file('f1', 'clay_0-5cm.tif'), f2], saved)['clay_5-15cm.tif#1']).toEqual({
        conceptId: 'soil-organic-carbon',
        minDepth: '5',
        maxDepth: '15',
      });
    });

    it('comes before the name', () => {
      const f = detected(file('f1', 'clay_0-5cm.tif'), { '1': { property_id: 'ph-h2o', conversion_id: null, procedure_id: null } });
      expect(suggest([f])['clay_0-5cm.tif#1']).toMatchObject({ conceptId: 'ph-h2o' });
    });

    it('is passed over for a property the step does not offer', () => {
      const f = detected(file('f1', 'clay_0-5cm.tif'), {
        '1': { property_id: 'parent-property', conversion_id: 'pct', procedure_id: null },
      });
      expect(suggest([f])['clay_0-5cm.tif#1']).toEqual({ conceptId: 'clay', minDepth: '0', maxDepth: '5' });
    });

    it('gives no property without a valid depth', () => {
      const f = detected(file('f1', 'stack.tif'), { '1': { property_id: 'clay', conversion_id: null, procedure_id: null } });
      expect(suggest([f])).toEqual({});
    });
  });

  describe('from band descriptions', () => {
    /** The File with each band's description and unit, in band order. */
    const described = (f: FileDescriptor, bands: { description?: string; unit?: string }[]) => {
      if (f.metadata?.is_raster) f.metadata.raster_bands = f.metadata.raster_bands.map((b, i) => ({ ...b, ...bands[i] }));
      return f;
    };

    it('fills a property and depth per band of a multi-band File, and leaves an uncertainty band without a property', () => {
      const f = described(file('f1', 'soilgrids.nc', 3), [
        { description: 'Clay 0–5 cm' },
        { description: 'Soil organic carbon 5-15 cm' },
        { description: 'Clay 0-5 cm uncertainty' },
      ]);
      expect(suggest([f])).toEqual({
        'soilgrids.nc#1': { conceptId: 'clay', minDepth: '0', maxDepth: '5' },
        'soilgrids.nc#2': { conceptId: 'soil-organic-carbon', minDepth: '5', maxDepth: '15' },
        'soilgrids.nc#3': { minDepth: '0', maxDepth: '5' },
      });
    });

    it("reads a multi-band File's description before its name, and a single-band File's name before its description", () => {
      const multi = described(file('f1', 'stack_0-30cm_2015.tif', 2), [{ description: 'Clay 0-5 cm 2020' }, {}]);
      expect(suggest([multi])).toEqual({
        'stack_0-30cm_2015.tif#1': {
          conceptId: 'clay',
          minDepth: '0',
          maxDepth: '5',
          referencePeriodStart: '2020',
          referencePeriodStop: '2020',
        },
        'stack_0-30cm_2015.tif#2': { minDepth: '0', maxDepth: '30', referencePeriodStart: '2015', referencePeriodStop: '2015' },
      });

      const single = described(file('f2', 'clay_0-30.tif'), [{ description: 'Soil organic carbon 5-15 cm' }]);
      expect(suggest([single])['clay_0-30.tif#1']).toEqual({ conceptId: 'clay', minDepth: '0', maxDepth: '30' });

      const unnamed = described(file('f3', 'layer.tif'), [{ description: 'Clay 0-5 cm' }]);
      expect(suggest([unnamed])['layer.tif#1']).toEqual({ conceptId: 'clay', minDepth: '0', maxDepth: '5' });
    });

    it("picks the property's unit named as the band's unit, unless a mapping gave one", () => {
      const f = described(file('f1', 'clay_0-5cm.tif'), [{ unit: 'G / kg' }]);
      expect(suggest([f])['clay_0-5cm.tif#1']).toMatchObject({ conceptId: 'clay', unitId: 'clay-g-kg' });

      const saved = { f2: { '1': { property_id: 'clay', conversion_id: 'clay-pct' } } };
      const g = described(file('f3', 'clay_5-15cm.tif'), [{ unit: 'g/kg' }]);
      expect(suggest([file('f2', 'clay_0-5cm.tif'), g], saved)['clay_5-15cm.tif#1']).toMatchObject({ unitId: 'clay-pct' });
    });
  });
});

describe('unitFromBand', () => {
  it('picks the one option of the same name, whatever its case and spaces', () => {
    expect(unitFromBand(' % ', CLAY)).toBe('clay-pct');
    expect(unitFromBand('g/kg', CLAY)).toBe('clay-g-kg');
  });

  it('picks nothing when no option or two options match, or the property is unknown', () => {
    expect(unitFromBand('mg/kg', CLAY)).toBeNull();
    expect(unitFromBand('g/kg', SOC)).toBeNull();
    expect(unitFromBand('g/kg', undefined)).toBeNull();
  });
});
