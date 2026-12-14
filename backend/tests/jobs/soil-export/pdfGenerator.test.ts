import { afterEach, beforeEach, describe, it, expect, jest } from '@jest/globals';
import fs from 'fs';
import os from 'os';
import path from 'path';
import PDFDocument from 'pdfkit';
import {
  DatasetPdfInfo,
  generateExportPdf,
  GeneratePdfParams,
  RasterLayerPdfInfo,
  sortRasterLayers,
} from '../../../src/jobs/soil-export/pdfGenerator';
import { GISDataType } from '../../../src/types/data';

const makeLayer = (overrides: Partial<RasterLayerPdfInfo>): RasterLayerPdfInfo => ({
  layer_name: 'layer',
  description: null,
  dataset_name: 'SoilGrids 250m',
  soil_property_name: 'pH',
  min_depth: 0,
  max_depth: 5,
  reference_period_start: '2020-01-01',
  reference_period_stop: '2020-12-31',
  laboratory_method: null,
  standard_unit: null,
  crs: '4326',
  ...overrides,
});

const names = (layers: RasterLayerPdfInfo[]) => layers.map(l => l.layer_name);

describe('sortRasterLayers', () => {
  it('orders by dataset, then soil property', () => {
    const layers = [
      makeLayer({ layer_name: 'b-ph', dataset_name: 'B' }),
      makeLayer({ layer_name: 'a-soc', dataset_name: 'A', soil_property_name: 'SOC' }),
      makeLayer({ layer_name: 'a-ph', dataset_name: 'A', soil_property_name: 'pH' }),
    ];

    expect(names(sortRasterLayers(layers))).toEqual(['a-ph', 'a-soc', 'b-ph']);
  });

  it('orders by reference period start, then stop, with nulls last', () => {
    const layers = [
      makeLayer({ layer_name: 'no-start', reference_period_start: null }),
      makeLayer({ layer_name: '2021', reference_period_start: '2021-01-01' }),
      makeLayer({ layer_name: '2020-no-stop', reference_period_stop: null }),
      makeLayer({ layer_name: '2020-2022', reference_period_stop: '2022-12-31' }),
      makeLayer({ layer_name: '2020-2020' }),
    ];

    expect(names(sortRasterLayers(layers))).toEqual(['2020-2020', '2020-2022', '2020-no-stop', '2021', 'no-start']);
  });

  it('orders by min depth, then max depth, with nulls last', () => {
    const layers = [
      makeLayer({ layer_name: 'no-depth', min_depth: null, max_depth: null }),
      makeLayer({ layer_name: '15-30', min_depth: 15, max_depth: 30 }),
      makeLayer({ layer_name: '0-30', min_depth: 0, max_depth: 30 }),
      makeLayer({ layer_name: '0-5', min_depth: 0, max_depth: 5 }),
      makeLayer({ layer_name: '5-15', min_depth: 5, max_depth: 15 }),
    ];

    expect(names(sortRasterLayers(layers))).toEqual(['0-5', '0-30', '5-15', '15-30', 'no-depth']);
  });

  it('falls back to layer name when every other key is equal', () => {
    const layers = [makeLayer({ layer_name: 'ph_2' }), makeLayer({ layer_name: 'ph_1' })];

    expect(names(sortRasterLayers(layers))).toEqual(['ph_1', 'ph_2']);
  });

  it('returns a sorted copy without mutating its input', () => {
    const layers = [makeLayer({ layer_name: 'b' }), makeLayer({ layer_name: 'a' })];

    const sorted = sortRasterLayers(layers);

    expect(names(sorted)).toEqual(['a', 'b']);
    expect(names(layers)).toEqual(['b', 'a']);
  });
});

interface DrawnText {
  page: number; // 0-based index of the page the line is drawn on
  text: string;
  x: number; // left end of the line
  right: number; // right end of the line's text, without trailing spaces
  y: number; // top of the line
}

// PDFKit draws each line of text with _fragment, once the line's page and position are final
type FragmentDrawer = { _fragment: (text: string, x: number, y: number, options: object) => void };

/** Spies on PDFKit to record each line of text the readme draws, with its page and position. */
function recordDrawnTexts(): { texts: DrawnText[]; pages: PDFKit.PDFPage[] } {
  const texts: DrawnText[] = [];
  const pages: PDFKit.PDFPage[] = [];
  const prototype = PDFDocument.prototype as PDFKit.PDFDocument & FragmentDrawer;
  const { addPage, _fragment } = prototype;
  // Also called by PDFKit itself, when text runs past the bottom margin
  jest.spyOn(prototype, 'addPage').mockImplementation(function (this: PDFKit.PDFDocument, options) {
    addPage.call(this, options);
    pages.push(this.page);
    return this;
  });
  jest.spyOn(prototype, '_fragment').mockImplementation(function (this: PDFKit.PDFDocument, text, x, y, options) {
    const right = x + this.widthOfString(String(text).trimEnd(), options);
    texts.push({ page: pages.indexOf(this.page), text: String(text), x, right, y });
    _fragment.call(this, text, x, y, options);
  });
  return { texts, pages };
}

const HEADER_TEXT = 'Data download summary';
const CONTENT_TOP = 125; // where the text of every page but the cover starts
const FOOTER_Y = 841.89 - 60 + 10; // drawFooter's y on an A4 page
const isPageNumber = (t: DrawnText) => /^\d+$/.test(t.text);

const makeDatasets = (count: number): DatasetPdfInfo[] =>
  Array.from({ length: count }, (_, i) => ({
    slug: `dataset-${i + 1}`,
    name: `Soil observations dataset ${i + 1}`,
    url: `https://example.org/datasets/dataset-${i + 1}`,
    gis_datatype: GISDataType.POINT,
  }));

describe('generateExportPdf', () => {
  let outputDir: string;

  const makeParams = (overrides: Partial<GeneratePdfParams>): GeneratePdfParams => ({
    outputPath: path.join(outputDir, 'Readme.pdf'),
    datasets: makeDatasets(1),
    filter: null,
    logoBuffer: null,
    fileFormat: 'csv',
    exportDate: new Date('2026-12-10T00:00:00Z'),
    homepageUrl: 'https://example.org',
    termsUrl: 'https://example.org/terms',
    hasVector: true,
    hasRaster: false,
    ...overrides,
  });

  beforeEach(() => {
    outputDir = fs.mkdtempSync(path.join(os.tmpdir(), 'readme-pdf-'));
  });

  afterEach(() => {
    jest.restoreAllMocks();
    fs.rmSync(outputDir, { recursive: true, force: true });
  });

  it.each<[string, number, Partial<GeneratePdfParams>]>([
    ['one dataset', 4, {}],
    ['so many datasets that page 2 runs onto a page of its own', 5, { datasets: makeDatasets(16) }],
    [
      'a raster layers table over several pages',
      9,
      {
        hasRaster: true,
        rasterLayers: Array.from({ length: 80 }, (_, i) => makeLayer({ layer_name: `layer_${String(i).padStart(2, '0')}` })),
      },
    ],
  ])('draws the header and a footer with its own page number on every page, with %s', async (_, pageCount, overrides) => {
    const { texts, pages } = recordDrawnTexts();

    await generateExportPdf(makeParams(overrides));

    expect(pages).toHaveLength(pageCount);
    const headersAndFooters = pages.map((_page, i) => ({
      page: i + 1,
      headers: texts.filter(t => t.page === i && t.text === HEADER_TEXT).length,
      footers: texts.filter(t => t.page === i && t.y === FOOTER_Y && isPageNumber(t)).map(t => t.text),
    }));
    // The cover has no header
    expect(headersAndFooters).toEqual(pages.map((_page, i) => ({ page: i + 1, headers: i === 0 ? 0 : 1, footers: [String(i + 1)] })));
    // The rest of the text is below the header, also on a page PDFKit added by itself
    expect(texts.filter(t => t.page > 0 && t.text !== HEADER_TEXT && t.y < CONTENT_TOP)).toEqual([]);
  });

  it('gives the page Data structure starts on in the summary, when the data request fills page 2', async () => {
    const { texts } = recordDrawnTexts();

    await generateExportPdf(makeParams({ datasets: makeDatasets(40) }));

    const heading = texts.find(t => t.page > 0 && t.text === 'Data structure');
    const summaryRow = texts.find(t => t.page === 0 && t.text === 'Data structure');
    const summaryPage = texts.find(t => t.page === 0 && t.y === summaryRow?.y && isPageNumber(t));
    expect(heading?.page).toBe(2);
    expect(summaryPage?.text).toBe('3');
  });

  describe('Applied filters', () => {
    const RIGHT_MARGIN = 595.28 - 60; // where the text of an A4 page ends
    const landCover = (year: number) =>
      `Land cover ${year}: Shrubs, Herbaceous vegetation, Cultivated and managed vegetation / agriculture, Urban / built up, ` +
      'Herbaceous wetland, Closed forest, evergreen broad leaf, Closed forest, not matching any of the other definitions, ' +
      'Open forest, evergreen broad leaf, Open forest, not matching any of the other definitions';
    // One line per filter, as getFilterString in exportHelpers.ts writes them
    const LONG_FILTER = [
      landCover(2019),
      'Soil Groups: Acrisols, Andosols, Cambisols, Ferralsols, Gleysols, Leptosols, Luvisols, Nitisols, Phaeozems, Planosols, ' +
        'Solonchaks, Technosols, Vertisols',
      'Land cover 2024: Water, Trees, Flooded Vegetation, Crops, Built Area, Bare ground, Rangeland',
    ].join('\n');

    /** The bullet's label, and the lines its value is drawn on: up to the next bullet's "• " and label. */
    const appliedFilters = (texts: DrawnText[]) => {
      const labelIndex = texts.findIndex(t => t.text === 'Applied filters: ');
      const nextLabelIndex = texts.findIndex(t => t.text === 'File format: ');
      return { label: texts[labelIndex], valueLines: texts.slice(labelIndex + 1, nextLabelIndex - 1) };
    };

    it('wraps a long value inside the right margin, every line under the start of the value', async () => {
      const { texts } = recordDrawnTexts();

      await generateExportPdf(makeParams({ filter: LONG_FILTER }));

      const { label, valueLines } = appliedFilters(texts);
      expect(valueLines.filter(t => t.right > RIGHT_MARGIN)).toEqual([]);
      expect(valueLines[0].y).toBe(label.y);
      expect(new Set(valueLines.map(t => t.x)).size).toBe(1);
      expect(valueLines[0].x).toBeGreaterThan(label.right);
      // No word is lost in the wrapping
      expect(valueLines.map(t => t.text.trim()).join(' ')).toBe(LONG_FILTER.replace(/\n/g, ' '));
    });

    it('keeps a value that runs onto the next page inside the right margin, under the start of the value', async () => {
      const { texts } = recordDrawnTexts();
      // More lines than page 2 holds below the section's heading
      const filter = Array.from({ length: 12 }, (_, i) => landCover(2019 + i)).join('\n');

      await generateExportPdf(makeParams({ filter }));

      const { valueLines } = appliedFilters(texts);
      expect([...new Set(valueLines.map(t => t.page))]).toEqual([1, 2]);
      expect(valueLines.filter(t => t.right > RIGHT_MARGIN)).toEqual([]);
      expect(new Set(valueLines.map(t => t.x)).size).toBe(1);
      // On page 3 the value goes on below the header
      expect(Math.min(...valueLines.filter(t => t.page === 2).map(t => t.y))).toBeGreaterThanOrEqual(CONTENT_TOP);
    });

    it.each([
      ['no filters', null, 'No filters applied'],
      ['one short filter', 'Horizons: A, B', 'Horizons: A, B'],
    ])('draws %s on one line after the label, as before', async (_, filter, expected) => {
      const { texts } = recordDrawnTexts();

      await generateExportPdf(makeParams({ filter }));

      const { label, valueLines } = appliedFilters(texts);
      expect(valueLines.map(({ text, y }) => ({ text, y }))).toEqual([{ text: expected, y: label.y }]);
      expect(valueLines[0].x).toBeGreaterThan(label.right);
    });
  });
});
