import { describe, it, expect, beforeAll } from '@jest/globals';
import { EntityManager } from 'typeorm';
import { detectBandMapping } from '../../src/data-layer/BandMappingSuggestions';
import { getEntityManager } from '../../src/utils/data-source';
import {
  addCategory,
  addDataMapping,
  addDataset,
  addDatasetFileMapping,
  addFile,
  addProcedure,
  addSoilProperty,
  addUnitConversion,
} from '../../src/utils/mock';
import { GISDataType } from '../../src/types/data';
import FileEntity from '../../src/entities/File';
import DatasetEntity from '../../src/entities/Dataset';
import DatasetFileMappingEntity from '../../src/entities/DatasetFileMapping';
import SoilPropertyEntity from '../../src/entities/SoilProperty';
import { RasterBandMetadata, RasterFileMetadata } from '../../src/interfaces/File';

/** `count` bands, named by `descriptions` in order where given. */
const bands = (count: number, descriptions: (string | undefined)[] = []): RasterBandMetadata[] =>
  Array.from({ length: count }, (_, i) => ({
    band_number: i + 1,
    data_type: 'Float32',
    ...(descriptions[i] && { description: descriptions[i] }),
  }));

const rasterMetadata = (bandCount: number, descriptions?: (string | undefined)[]): RasterFileMetadata => ({
  is_raster: true,
  size: [10, 10],
  band_count: bandCount,
  raster_bands: bands(bandCount, descriptions),
});

describe('detectBandMapping', () => {
  let em: EntityManager;

  beforeAll(async () => {
    em = await getEntityManager();
  });

  const property = async (name: string) => addSoilProperty(`${name} ${Date.now()}`, (await addCategory(`cat_${name.toLowerCase()}`)).id);

  /** A raster File already mapped in a Dataset; returns its Dataset File Mapping. */
  const mapped = async (
    name: string,
    mapping: object,
    {
      bandCount = 1,
      gisDatatype = GISDataType.RASTER,
      updatedAt,
      descriptions,
    }: { bandCount?: number; gisDatatype?: GISDataType; updatedAt?: string; descriptions?: (string | undefined)[] } = {},
  ): Promise<DatasetFileMappingEntity> => {
    const file = await addFile(name);
    await em.update(FileEntity, file.id, { metadata: rasterMetadata(bandCount, descriptions) });
    const dataset = await addDataset(`ds-${name}-${Date.now()}`, [0, 0, 30, 60], gisDatatype);
    const dataMapping = await addDataMapping(mapping);
    const dfm = await addDatasetFileMapping(dataset.id, dataMapping.id);
    dfm.file_id = file.id;
    await dfm.save();
    if (updatedAt) await em.query(`UPDATE dataset_file_mappings SET updated_at = $1 WHERE id = $2`, [updatedAt, dfm.id]);
    return dfm;
  };

  it('suggests the property, conversion and procedure of the same band of an earlier File of the series, and nothing else', async () => {
    const clay = await property('Clay');
    const conversion = await addUnitConversion(clay.id, 'g/kg');
    const procedure = await addProcedure();
    await mapped('clay_0-5cm_mean.tif', {
      '1': {
        property_id: clay.slug,
        conversion_id: conversion.slug,
        procedure_id: procedure.slug,
        min_depth: 0,
        max_depth: 5,
        reference_period_start: '2010',
        layer_description: 'Clay',
        additional_resources: [{ file_id: 'manual' }],
      },
    });

    expect(await detectBandMapping(em, 'clay_5-15cm_mean.tif', bands(1))).toEqual({
      '1': { property_id: clay.slug, conversion_id: conversion.slug, procedure_id: procedure.slug },
    });
  });

  it('matches names that differ only in numbers, whatever their case and extension', async () => {
    const soc = await property('SOC');
    await mapped('SOC_Tile_03.TIF', { '1': { property_id: soc.slug, conversion_id: null, min_depth: 0, max_depth: 30 } });

    expect(await detectBandMapping(em, 'soc_tile_17.tiff', bands(1))).toEqual({
      '1': { property_id: soc.slug, conversion_id: null, procedure_id: null },
    });
    expect(await detectBandMapping(em, 'soc_tile_17_extra.tif', bands(1))).toEqual({});
    expect(await detectBandMapping(em, 'clay_tile_17.tif', bands(1))).toEqual({});
  });

  describe('for a File from a ZIP, named after its path in it', () => {
    it('matches a File with the same name and no folders, both ways', async () => {
      const clay = await property('Clay');
      const silt = await property('Silt');
      await mapped('clay_0-5cm.tif', { '1': { property_id: clay.slug, conversion_id: null } });
      await mapped('maps_2020/silt_0-5cm.tif', { '1': { property_id: silt.slug, conversion_id: null } });

      const suggested = (slug: string) => ({ '1': { property_id: slug, conversion_id: null, procedure_id: null } });
      expect(await detectBandMapping(em, 'maps_2024/clay_5-15cm.tif', bands(1))).toEqual(suggested(clay.slug));
      expect(await detectBandMapping(em, 'all/maps_2024/silt_5-15cm.tif', bands(1))).toEqual(suggested(silt.slug));
      expect(await detectBandMapping(em, 'silt_5-15cm.tif', bands(1))).toEqual(suggested(silt.slug));
      // The end of a name is not the end of a path
      expect(await detectBandMapping(em, 'maps/fine_silt_5-15cm.tif', bands(1))).toEqual({});
    });

    it('does not match one in another folder, nor a name of only a depth', async () => {
      const sand = await property('Sand');
      await mapped('sand/mean_0-5cm.tif', { '1': { property_id: sand.slug, conversion_id: null } });
      await mapped('0-5cm.tif', { '1': { property_id: sand.slug, conversion_id: null } });

      expect(await detectBandMapping(em, 'clay/mean_0-5cm.tif', bands(1))).toEqual({});
      expect(await detectBandMapping(em, 'clay/5-15cm.tif', bands(1))).toEqual({});
    });

    it('prefers one with the same folders to a newer one without', async () => {
      const clay = await property('Clay');
      const other = await property('Other');
      await mapped('maps/clay_0-5cm.tif', { '1': { property_id: clay.slug, conversion_id: null } }, { updatedAt: '2020-01-01' });
      await mapped('clay_0-5cm.tif', { '1': { property_id: other.slug, conversion_id: null } }, { updatedAt: '2024-01-01' });

      expect(await detectBandMapping(em, 'maps/clay_5-15cm.tif', bands(1))).toMatchObject({ '1': { property_id: clay.slug } });
    });
  });

  it('takes each band from the newest mapping that names it', async () => {
    const ph = await property('pH');
    const sd = await property('SD');
    const clay = await property('Clay');
    await mapped(
      'ph_2010.tif',
      { '1': { property_id: clay.slug, conversion_id: null }, '2': { property_id: sd.slug, conversion_id: null } },
      {
        bandCount: 2,
        updatedAt: '2020-01-01',
      },
    );
    await mapped('ph_2015.tif', { '1': { property_id: ph.slug, conversion_id: null } }, { bandCount: 2, updatedAt: '2024-01-01' });

    expect(await detectBandMapping(em, 'ph_2020.tif', bands(2))).toEqual({
      '1': { property_id: ph.slug, conversion_id: null, procedure_id: null },
      '2': { property_id: sd.slug, conversion_id: null, procedure_id: null },
    });
  });

  it('only reads a File with the same number of bands', async () => {
    const clay = await property('Clay');
    await mapped('clay_0-5cm.tif', { '1': { property_id: clay.slug, conversion_id: null } }, { bandCount: 2 });

    expect(await detectBandMapping(em, 'clay_5-15cm.tif', bands(1))).toEqual({});
  });

  it('only reads raster Datasets', async () => {
    const clay = await property('Clay');
    await mapped('clay_0-5cm.tif', { '1': { property_id: clay.slug, conversion_id: null } }, { gisDatatype: GISDataType.POINT });

    expect(await detectBandMapping(em, 'clay_5-15cm.tif', bands(1))).toEqual({});
  });

  it('leaves out a deleted File or Dataset', async () => {
    const clay = await property('Clay');
    const deletedFile = await mapped('clay_0-5cm.tif', { '1': { property_id: clay.slug, conversion_id: null } });
    await em.softDelete(FileEntity, deletedFile.file_id!);
    const deletedDataset = await mapped('clay_5-15cm.tif', { '1': { property_id: clay.slug, conversion_id: null, min_depth: 5 } });
    await em.softDelete(DatasetEntity, deletedDataset.dataset_id!);

    expect(await detectBandMapping(em, 'clay_15-30cm.tif', bands(1))).toEqual({});
  });

  it("only reads a File's Current Dataset File Mapping", async () => {
    const clay = await property('Clay');
    const sand = await property('Sand');
    const superseded = await mapped(
      'clay_0-5cm.tif',
      { '1': { property_id: sand.slug, conversion_id: null } },
      { updatedAt: '2020-01-01' },
    );
    const current = await addDatasetFileMapping(
      superseded.dataset_id!,
      (await addDataMapping({ '1': { property_id: clay.slug, conversion_id: null } })).id,
    );
    current.file_id = superseded.file_id!;
    await current.save();

    expect(await detectBandMapping(em, 'clay_5-15cm.tif', bands(1))).toEqual({
      '1': { property_id: clay.slug, conversion_id: null, procedure_id: null },
    });
  });

  it('gives a renamed property its current slug, and passes over a deleted one for an older mapping', async () => {
    const renamed = await property('Silt');
    const deleted = await property('Loam');
    await mapped('silt_0-5cm.tif', { '1': { property_id: renamed.slug, conversion_id: null } }, { updatedAt: '2020-01-01' });
    await mapped('silt_5-15cm.tif', { '1': { property_id: deleted.slug, conversion_id: null } }, { updatedAt: '2024-01-01' });
    await em.update(SoilPropertyEntity, renamed.id, { property_name: `Silt renamed ${Date.now()}` });
    await em.softDelete(SoilPropertyEntity, deleted.id);
    const current = await em.findOneByOrFail(SoilPropertyEntity, { id: renamed.id });
    expect(current.slug).not.toBe(renamed.slug);

    expect(await detectBandMapping(em, 'silt_15-30cm.tif', bands(1))).toEqual({
      '1': { property_id: current.slug, conversion_id: null, procedure_id: null },
    });
  });

  describe('bands with a description', () => {
    it('match an earlier band with a description of the same series, whatever its File and position', async () => {
      const clay = await property('Clay');
      const ph = await property('pH');
      await mapped(
        'soilgrids_stack.tif',
        { '1': { property_id: ph.slug, conversion_id: null }, '2': { property_id: clay.slug, conversion_id: null } },
        { bandCount: 3, descriptions: ['pH water 0-5 cm', 'Clay 0-5 cm', undefined] },
      );

      expect(await detectBandMapping(em, 'my_upload.nc', bands(2, ['clay 15-30 cm ', 'pH water 15-30 cm']))).toEqual({
        '1': { property_id: clay.slug, conversion_id: null, procedure_id: null },
        '2': { property_id: ph.slug, conversion_id: null, procedure_id: null },
      });
    });

    it('come before the same band of the series, and fall back to it when no description matches', async () => {
      const clay = await property('Clay');
      const sand = await property('Sand');
      await mapped(
        'stack_2010.tif',
        { '1': { property_id: sand.slug, conversion_id: null }, '2': { property_id: sand.slug, conversion_id: null } },
        {
          bandCount: 2,
        },
      );
      await mapped('other.tif', { '1': { property_id: clay.slug, conversion_id: null } }, { descriptions: ['Clay content'] });

      expect(await detectBandMapping(em, 'stack_2020.tif', bands(2, ['Clay content', 'Silt content']))).toEqual({
        '1': { property_id: clay.slug, conversion_id: null, procedure_id: null },
        '2': { property_id: sand.slug, conversion_id: null, procedure_id: null },
      });
    });

    it('skip an earlier band its mapping leaves out', async () => {
      const clay = await property('Clay');
      await mapped(
        'stack.tif',
        { '1': { property_id: clay.slug, conversion_id: null } },
        {
          bandCount: 2,
          descriptions: ['Clay 0-5 cm', 'Clay 0-5 cm uncertainty'],
        },
      );

      expect(await detectBandMapping(em, 'new.tif', bands(1, ['Clay 0-5 cm uncertainty']))).toEqual({});
    });
  });
});
