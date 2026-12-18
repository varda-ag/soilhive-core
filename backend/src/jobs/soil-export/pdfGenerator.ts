import PDFDocument from 'pdfkit';
import * as fs from 'fs';
import path from 'path';
import { GISDataType } from '../../types/data';

const COLOR = {
  teal: '#3E7F77',
  black: '#000000',
  gray: '#888888',
  rule: '#F6F7F8',
  grid: '#DDDDDD',
  header: '#EEEFF0',
};

const FONT = {
  bold: 'Inter-Bold',
  regular: 'Inter-Regular',
};

const FONT_SIZE = 12;
const PAGE_WIDTH = 595.28; // A4 pt
const PAGE_HEIGHT = 841.89; // A4 pt
const MARGIN = 60;
const COVER_HEIGHT = 84;
const LOGO_HEIGHT = 44;
const HEADER_BAND_HEIGHT = 60;
// Where the text of every page but the cover starts, below the header
const CONTENT_TOP = 125;
const CONTENT_WIDTH = PAGE_WIDTH - MARGIN * 2;
const VERTICAL_SPACE = 0.75;
const YEAR = new Date().getFullYear();

const FIELD_DESCRIPTIONS: Record<string, string> = {
  geom: 'Geometry of the sampling location in the WGS84 coordinate system',
  dataset_name: 'Name of the source dataset',
  license: 'Terms of use associated with the dataset',
  sampling_date: 'Date of sample collection (ISO format: YYYY-MM-DD)',
  min_depth: 'Minimum sampling depth (cm)',
  max_depth: 'Maximum sampling depth (cm)',
  value: 'Reported value for the soil property',
  value_label: 'Class name of the value, for categorical soil properties (e.g. USDA texture class)',
  unit: 'Harmonized unit of measurement',
  sample_pretreatment: 'Physical or chemical preparation applied prior to analysis',
  technique: 'High-level category describing how the value was obtained',
  laboratory_method: 'Named laboratory protocol or analytical method',
  extractant_concentration: 'Concentration of the extraction solution used',
  extraction_ratio: 'Soil-to-solution ratio used during extraction',
  extraction_base: 'Basis of the extraction ratio (mass/mass, volume/mass, or volume/volume)',
  measurement_procedure: 'Instrument, technique, or procedure used',
  limit_of_detection: 'Lowest detectable concentration or analyte amount',
};

export interface DatasetPdfInfo {
  slug: string;
  name: string;
  url: string | undefined;
  gis_datatype: GISDataType;
}

/** One exported Raster Layer, as the readme's layer table lists it. */
export interface RasterLayerPdfInfo {
  layer_name: string; // its file name without extension, or its GeoPackage raster table
  description: string | null;
  dataset_name: string;
  soil_property_name: string;
  min_depth: number | null;
  max_depth: number | null;
  reference_period_start: string | null;
  reference_period_stop: string | null;
  laboratory_method: string | null;
  standard_unit: string | null;
  crs: string; // an EPSG code, or `custom`
}

export interface GeneratePdfParams {
  outputPath: string;
  datasets: DatasetPdfInfo[];
  filter: string | null;
  logoBuffer: Buffer | null;
  fileFormat: string;
  exportDate: Date;
  homepageUrl: string | undefined;
  termsUrl: string | undefined;
  hasVector: boolean;
  hasRaster: boolean;
  rasterLayers?: RasterLayerPdfInfo[];
}

interface TocEntry {
  title: string;
  indent: boolean;
  indexLabel?: string;
  page: number;
}

// ─── Public helpers (exported for unit testing) ─────────────────────────────

// Nulls sort last. Reference periods are ISO dates, so string order is chronological.
const compareNullable = <T extends string | number>(a: T | null, b: T | null): number => {
  if (a === b) return 0;
  if (a === null) return 1;
  if (b === null) return -1;
  return typeof a === 'number' ? a - (b as number) : (a as string).localeCompare(b as string);
};

/**
 * Orders the raster layers table by dataset, soil property, reference period and depth, then by
 * layer name so the order is fully deterministic. Returns a copy; the input is left untouched.
 */
export function sortRasterLayers(rasterLayers: RasterLayerPdfInfo[]): RasterLayerPdfInfo[] {
  return [...rasterLayers].sort(
    (a, b) =>
      a.dataset_name.localeCompare(b.dataset_name) ||
      a.soil_property_name.localeCompare(b.soil_property_name) ||
      compareNullable(a.reference_period_start, b.reference_period_start) ||
      compareNullable(a.reference_period_stop, b.reference_period_stop) ||
      compareNullable(a.min_depth, b.min_depth) ||
      compareNullable(a.max_depth, b.max_depth) ||
      a.layer_name.localeCompare(b.layer_name),
  );
}

export function drawHeader(doc: PDFKit.PDFDocument, logoBuffer: Buffer | null): void {
  const y = MARGIN - 20;
  doc.font(FONT.regular).fontSize(14).fillColor(COLOR.gray).text('Data download summary', y, y, { lineBreak: false });

  if (logoBuffer) {
    doc.image(logoBuffer, PAGE_WIDTH - MARGIN - 60, y - 10, { height: 28 });
  }

  doc
    .moveTo(MARGIN, y + 16)
    .lineTo(PAGE_WIDTH - MARGIN, y + 16)
    .strokeColor(COLOR.rule)
    .lineWidth(0.5)
    .stroke();
}

export function drawFooter(doc: PDFKit.PDFDocument, pageNumber: number, homepageUrl?: string): void {
  const y = PAGE_HEIGHT - MARGIN + 10;
  const copyrightText = `© ${YEAR} SoilHive is a Varda Foundation service. `;

  // y is past page maxY — using `width` here would trigger LineWrapper's overflow check
  // and auto-add pages.  Use lineBreak:false without width to bypass LineWrapper entirely.
  // URL is rendered as teal text only (no link annotation) to avoid the NaN that pdfkit
  // produces when `link` is combined with lineBreak:false and no width (textWidth unset).
  doc.font(FONT.regular).fontSize(8);
  const copyrightWidth = doc.widthOfString(copyrightText);
  const pageStr = String(pageNumber);
  const pageNumWidth = doc.widthOfString(pageStr);

  doc.fillColor(COLOR.gray).text(copyrightText, MARGIN, y, { lineBreak: false });
  if (homepageUrl) {
    doc.fillColor(COLOR.teal).text(homepageUrl, MARGIN + copyrightWidth, y, { lineBreak: false });
  }
  doc.fillColor(COLOR.gray).text(pageStr, PAGE_WIDTH - MARGIN - pageNumWidth, y, { lineBreak: false });
}

// ─── Private section renderers ───────────────────────────────────────────────

// The 1-based number of the page being laid out. Until drawHeadersAndFooters goes back over the
// pages, it is always the last one.
const currentPageNumber = (doc: PDFKit.PDFDocument): number => doc.bufferedPageRange().count;

/** Draws a section title and its rule, and returns the number of the page the title is on. */
function sectionHeading(doc: PDFKit.PDFDocument, title: string, y?: number): number {
  const startY = (y ?? doc.y) + 6;
  doc.font(FONT.regular).fontSize(18).fillColor(COLOR.teal).text(title, MARGIN, startY);
  const page = currentPageNumber(doc);
  const ruleY = doc.y + 2;
  // save/restore keeps the thick rule's line width from carrying over to what is drawn next
  doc
    .save()
    .moveTo(MARGIN, ruleY)
    .lineTo(PAGE_WIDTH - MARGIN, ruleY)
    .strokeColor(COLOR.rule)
    .lineWidth(5.0)
    .stroke()
    .restore();
  doc.moveDown(1.2);
  return page;
}

function subHeading(doc: PDFKit.PDFDocument, title: string): void {
  doc.moveDown(VERTICAL_SPACE).font(FONT.regular).fontSize(FONT_SIZE).fillColor(COLOR.teal).text(title, MARGIN);
  doc.moveDown(0.3);
}

function bodyText(doc: PDFKit.PDFDocument, text: string, continued?: boolean): void {
  doc.font(FONT.regular).fontSize(FONT_SIZE).fillColor(COLOR.black).text(text, MARGIN, doc.y, { width: CONTENT_WIDTH, continued });
  if (!continued) {
    doc.moveDown(VERTICAL_SPACE);
  }
}

function bullet(doc: PDFKit.PDFDocument, label: string, value?: string): void {
  const bx = MARGIN + 10;
  doc.font(FONT.regular).fontSize(FONT_SIZE).fillColor(COLOR.black);
  if (value !== undefined) {
    doc.text('• ', bx, doc.y, { continued: true, lineBreak: false });
    doc.font(FONT.bold).text(`${label}: `, { continued: true, lineBreak: false });
    // The value starts after the label, at doc.x, and so do its wrapped lines: wrap them at the right margin
    doc.font(FONT.regular).text(value, { width: PAGE_WIDTH - MARGIN - doc.x });
  } else {
    doc.text(`• ${label}`, bx, doc.y, { width: CONTENT_WIDTH - 20 });
  }
}

function drawCoverTitle(doc: PDFKit.PDFDocument, logoBuffer: Buffer | null): void {
  if (logoBuffer) {
    doc.image(logoBuffer, PAGE_WIDTH - MARGIN - 90, COVER_HEIGHT - LOGO_HEIGHT / 2, { height: LOGO_HEIGHT });
  }
  doc
    .font(FONT.bold)
    .fontSize(32)
    .fillColor(COLOR.black)
    .text('Data download', MARGIN, MARGIN - 16, { align: 'right', width: CONTENT_WIDTH / 2 });
  doc
    .font(FONT.regular)
    .fontSize(24)
    .fillColor(COLOR.black)
    .text('summary', MARGIN, undefined, { align: 'right', width: CONTENT_WIDTH / 2 });
  doc.moveDown(3);
}

function drawToc(doc: PDFKit.PDFDocument, entries: TocEntry[], startY: number): void {
  doc.switchToPage(0);
  doc.y = startY;

  for (const entry of entries) {
    const x = entry.indent ? MARGIN + 20 : MARGIN;
    const bulletStr = entry.indent ? '' : '● ';
    const label = `${bulletStr}${entry.indexLabel ? entry.indexLabel + '. ' : ''}${entry.title}`;
    const pageStr = String(entry.page);

    doc.font(FONT.regular).fontSize(FONT_SIZE);
    const labelWidth = doc.widthOfString(label);
    const pageWidth = doc.widthOfString(pageStr);
    const rowY = doc.y;
    const lineHeight = doc.currentLineHeight(true);
    const dotY = rowY + lineHeight / 2;
    const dotsAreaStart = x + labelWidth + 4;
    const dotsAreaEnd = PAGE_WIDTH - MARGIN - pageWidth - 4;

    // Bullet + label
    if (!entry.indent) {
      doc.fillColor(COLOR.teal).text('• ', x, rowY, { continued: true, lineBreak: false });
      doc.fillColor(COLOR.black).text(`${entry.indexLabel ? entry.indexLabel + '. ' : ''}${entry.title}`, {
        continued: false,
        lineBreak: false,
      });
    } else {
      doc.fillColor(COLOR.black).text(label, x, rowY, { continued: false, lineBreak: false });
    }

    // Dotted leader
    if (dotsAreaEnd > dotsAreaStart + 10) {
      doc.fillColor(COLOR.gray);
      for (let dx = dotsAreaStart; dx < dotsAreaEnd; dx += 5) {
        doc.circle(dx, dotY, 0.7).fill();
      }
    }

    // Page number
    doc.fillColor(COLOR.black).text(pageStr, PAGE_WIDTH - MARGIN - pageWidth, rowY, { lineBreak: false });

    // Advance past the row since lineBreak:false leaves doc.y unchanged
    doc.y = rowY + lineHeight;
    doc.moveDown(0.65);
  }
}

function getFormatString(format: string): string {
  switch (format.toLowerCase()) {
    case 'csv':
      return 'CSV';
    case 'xlsx':
      return 'XLSX';
    case 'shp':
      return 'Shapefile';
    case 'geojson':
      return 'GeoJSON';
    case 'gpkg':
      return 'GPKG';
    default:
      return format.toUpperCase();
  }
}

function getFilterString(params: GeneratePdfParams): string {
  return params.filter ?? 'No filters applied';
}

function drawDataRequestSection(doc: PDFKit.PDFDocument, params: GeneratePdfParams): void {
  sectionHeading(doc, 'Data request summary and data');

  bodyText(doc, 'This section summarizes the parameters used to generate this data download.');
  bodyText(doc, 'The request includes:');

  //bullet(doc, 'Area of interest', ''); // TODO: add AOI description when available
  bullet(doc, 'Applied filters', getFilterString(params));
  if (params.hasVector && params.hasRaster) {
    bullet(doc, 'File format', getFormatString(params.fileFormat) + ' + GeoTIFF');
  } else if (params.hasVector) {
    bullet(doc, 'File format', getFormatString(params.fileFormat));
  } else if (params.hasRaster) {
    bullet(doc, 'File format', 'GeoTIFF');
  }
  bullet(doc, 'Date of extraction', params.exportDate.toISOString().split('T')[0]);

  doc.moveDown(VERTICAL_SPACE);
  bodyText(doc, 'The downloaded files contain soil observations matching the criteria specified above.');
  bodyText(doc, 'For each dataset included in this data package, links to the metadata page are provided below.');

  for (const { name, url } of params.datasets) {
    const bx = MARGIN + 10;
    doc
      .font(FONT.regular)
      .fontSize(FONT_SIZE)
      .fillColor(COLOR.teal)
      .text(`• ${name}`, bx, doc.y, {
        link: url,
        width: CONTENT_WIDTH - 20,
      });
  }
  doc.moveDown(VERTICAL_SPACE);
}

/** Returns the number of the page the section starts on: page 2 may be full before it. */
function drawDataStructureSection(doc: PDFKit.PDFDocument, hasVector: boolean, hasRaster: boolean, fileFormat: string): number {
  const page = sectionHeading(doc, 'Data structure');

  const fmt = fileFormat.toLowerCase();

  let message = '';
  if (hasVector && hasRaster) {
    if (fmt === 'gpkg') {
      message = 'The downloaded GeoPackage is organized to support both raster maps and vector observations within a single file.';
    } else {
      message = 'The downloaded data package is organized into two file formats depending on the data type selected.';
    }
  } else if (hasRaster) {
    message = '';
  } else if (hasVector) {
    message =
      'The downloaded data package is organized as one file per soil property. Each file contains observations from multiple datasets that have been harmonized and structured using a common schema.';
  }

  if (message) {
    bodyText(doc, message);
  }
  bodyText(doc, 'Data is structured as follows:');
  doc.moveDown(VERTICAL_SPACE);

  if (hasRaster) {
    bullet(
      doc,
      `Raster maps (GeoTIFF) are delivered as one single-band layer per raster layer, following the naming convention: [dataset_name]_[property_name]_[laboratory_method]_[standard_unit]_[depth_range_cm]_[year]_[crs](.tif). Layers sharing all of these are numbered with a suffix (_1, _2, ...). Each layer is described in the raster layers table.`,
    );
    if (!hasVector) {
      return page;
    }
    doc.moveDown(VERTICAL_SPACE);
  }

  switch (fmt) {
    case 'csv':
    case 'shp':
    case 'geojson':
      bullet(doc, `One ${getFormatString(fileFormat)} file per soil property`);
      break;
    case 'xlsx':
      bullet(doc, `One ${getFormatString(fileFormat)} file with one sheet per soil property`);
      break;
    case 'gpkg':
      bullet(doc, `One ${getFormatString(fileFormat)} file with one layer per soil property`);
      break;
    default:
      break;
  }

  doc.moveDown(VERTICAL_SPACE);
  bodyText(
    doc,
    'Each record represents a single soil observation, including contextual information on sampling depth, analytical procedures, and dataset provenance.',
  );
  return page;
}

function drawFieldDictionarySection(doc: PDFKit.PDFDocument): void {
  const COL1 = 160;
  const COL2 = CONTENT_WIDTH - COL1;
  const ROW_H = 20;
  const TABLE_X = MARGIN;

  // Set here, not inherited: nothing else is stroked before the table on its page
  doc.lineWidth(0.5);

  // Header row
  let ty = doc.y;
  doc.rect(TABLE_X, ty, COL1, ROW_H).fillAndStroke('#F5F5F5', COLOR.rule);
  doc.rect(TABLE_X + COL1, ty, COL2, ROW_H).fillAndStroke('#F5F5F5', COLOR.rule);
  doc.font(FONT.bold).fontSize(9).fillColor(COLOR.black);
  doc.text('Field', TABLE_X + 6, ty + 6, { width: COL1 - 10, lineBreak: false });
  doc.text('Description', TABLE_X + COL1 + 6, ty + 6, { width: COL2 - 10, lineBreak: false });
  ty += ROW_H;

  for (const [field, desc] of Object.entries(FIELD_DESCRIPTIONS)) {
    // measure description height
    const descHeight = Math.max(
      ROW_H,
      doc
        .font(FONT.regular)
        .fontSize(9)
        .heightOfString(desc, { width: COL2 - 12 }) + 8,
    );
    const rowH = Math.max(ROW_H, descHeight);

    doc.rect(TABLE_X, ty, COL1, rowH).stroke(COLOR.grid);
    doc.rect(TABLE_X + COL1, ty, COL2, rowH).stroke(COLOR.grid);
    doc.font(FONT.regular).fontSize(9).fillColor(COLOR.black);
    doc.text(field, TABLE_X + 6, ty + 6, { width: COL1 - 10, lineBreak: false });
    doc.text(desc, TABLE_X + COL1 + 6, ty + 6, { width: COL2 - 12 });
    ty += rowH;
  }

  doc.y = ty + 10;
  doc.moveDown(VERTICAL_SPACE);

  bodyText(
    doc,
    'Not all methodological fields are systematically populated, as their availability depends on the metadata provided in the original datasets.',
  );

  bodyText(doc, 'Technique Classification: The technique field provides a general classification of how the reported value was derived:');
  bullet(doc, 'Lab Procedure: measured using a laboratory analytical protocol');
  bullet(doc, 'Spectral: derived from spectral measurements (e.g., NIR or MIR spectroscopy) using calibration models');
  bullet(doc, 'Calculated: computed from other variables using formulas, statistical models, or process-based models');
}

// Where table rows stop, clear of the footer drawn at PAGE_HEIGHT - MARGIN + 10
const TABLE_BOTTOM = PAGE_HEIGHT - MARGIN - 10;

interface TableColumn<T> {
  header: string;
  width: number;
  value: (row: T) => string;
}

const range = (start: string | number | null, stop: string | number | null, unit = ''): string => {
  if (start === null && stop === null) return '';
  if (start === null || stop === null || start === stop) return `${start ?? stop}${unit}`;
  return `${start}–${stop}${unit}`;
};

// Widths add up to CONTENT_WIDTH
const RASTER_LAYER_COLUMNS: TableColumn<RasterLayerPdfInfo>[] = [
  { header: 'Layer', width: 105, value: l => l.layer_name },
  { header: 'Description', width: 75, value: l => l.description ?? '' },
  { header: 'Dataset', width: 55, value: l => l.dataset_name },
  { header: 'Soil property', width: 50, value: l => l.soil_property_name },
  { header: 'Depth (cm)', width: 34, value: l => range(l.min_depth, l.max_depth) },
  { header: 'Period', width: 40, value: l => range(l.reference_period_start, l.reference_period_stop) },
  { header: 'Laboratory method', width: 42, value: l => l.laboratory_method ?? '' },
  { header: 'Unit', width: 34, value: l => l.standard_unit ?? '' },
  { header: 'CRS', width: CONTENT_WIDTH - 435, value: l => (l.crs === 'custom' ? 'custom' : `EPSG:${l.crs}`) },
];

// A page PDFKit adds by itself, when text runs past the bottom margin, takes the options of the
// page before it: with this top margin, its text starts below the header too.
const CONTENT_PAGE: PDFKit.PDFDocumentOptions = {
  size: 'A4',
  margins: { top: CONTENT_TOP, bottom: MARGIN, left: MARGIN, right: MARGIN },
};

/** Adds a page after the cover, with doc.y at CONTENT_TOP, and returns its 1-based number. */
function addContentPage(doc: PDFKit.PDFDocument): number {
  doc.addPage(CONTENT_PAGE);
  return currentPageNumber(doc);
}

/**
 * Draws the header of every page but the cover, and the footer of every page, once all the content
 * is laid out. Any page PDFKit added by itself then gets them too, with its own page number.
 */
function drawHeadersAndFooters(doc: PDFKit.PDFDocument, params: GeneratePdfParams): void {
  const { count } = doc.bufferedPageRange();
  for (let i = 0; i < count; i++) {
    doc.switchToPage(i);
    if (i > 0) {
      doc.rect(0, 0, PAGE_WIDTH, HEADER_BAND_HEIGHT).fill(COLOR.header);
      drawHeader(doc, params.logoBuffer);
    }
    drawFooter(doc, i + 1, params.homepageUrl);
  }
}

/**
 * A table styled as the field dictionary's, with every cell wrapped to its column. A row that
 * doesn't fit above the footer moves to a new page, where the header row is repeated.
 */
function drawTable<T>(doc: PDFKit.PDFDocument, columns: TableColumn<T>[], rows: T[]): void {
  const FONT_SIZE_TABLE = 7;
  const PAD = 4;
  const MIN_ROW_H = 16;

  const rowHeight = (cells: string[], font: string): number =>
    Math.max(
      MIN_ROW_H,
      ...cells.map(
        (text, i) =>
          doc
            .font(font)
            .fontSize(FONT_SIZE_TABLE)
            .heightOfString(text, { width: columns[i]!.width - PAD * 2 }) +
          PAD * 2,
      ),
    );

  const drawRow = (cells: string[], y: number, height: number, header: boolean): void => {
    let x = MARGIN;
    // Set here, not inherited: the line width left by what was drawn before the table differs by page
    doc.lineWidth(0.5);
    cells.forEach((text, i) => {
      const width = columns[i]!.width;
      if (header) doc.rect(x, y, width, height).fillAndStroke('#F5F5F5', COLOR.rule);
      else doc.rect(x, y, width, height).stroke(COLOR.grid);
      doc
        .font(header ? FONT.bold : FONT.regular)
        .fontSize(FONT_SIZE_TABLE)
        .fillColor(COLOR.black)
        .text(text, x + PAD, y + PAD, { width: width - PAD * 2 });
      x += width;
    });
  };

  const headerCells = columns.map(c => c.header);
  const headerHeight = rowHeight(headerCells, FONT.bold);
  let y = doc.y;
  drawRow(headerCells, y, headerHeight, true);
  y += headerHeight;

  for (const row of rows) {
    const cells = columns.map(c => c.value(row));
    const height = rowHeight(cells, FONT.regular);
    if (y + height > TABLE_BOTTOM) {
      addContentPage(doc);
      y = doc.y;
      drawRow(headerCells, y, headerHeight, true);
      y += headerHeight;
    }
    drawRow(cells, y, height, false);
    y += height;
  }

  doc.y = y + 10;
}

function drawRasterLayersSection(doc: PDFKit.PDFDocument, rasterLayers: RasterLayerPdfInfo[]): void {
  sectionHeading(doc, 'Raster layers');
  bodyText(
    doc,
    'Each raster layer in this data package, by the name it is delivered under: its file name without extension (GeoTIFF), or its raster table (GeoPackage).',
  );
  drawTable(doc, RASTER_LAYER_COLUMNS, sortRasterLayers(rasterLayers));
}

function drawStandardsSection(doc: PDFKit.PDFDocument): void {
  sectionHeading(doc, 'Data and metadata standards');

  subHeading(doc, 'Metadata framework');
  bodyText(
    doc,
    'The SoilHive metadata model aligns with established international standards, including ISO 19115, the INSPIRE Directive, Dublin Core.',
  );
  doc.moveDown(VERTICAL_SPACE);

  subHeading(doc, 'Data model');
  bodyText(
    doc,
    'The SoilHive data model defines the structure and relationships used to organize soil data and associated metadata across datasets.',
  );
  doc
    .font(FONT.regular)
    .fontSize(FONT_SIZE)
    .fillColor(COLOR.teal)
    .text('Data model', MARGIN, doc.y - 6, {
      link: 'https://github.com/varda-ag/soilhive-core/tree/main/docs/data-model/4a-soil-data-model.md',
      width: CONTENT_WIDTH,
    });
  doc.moveDown(VERTICAL_SPACE);

  subHeading(doc, 'SoilHive vocabulary');
  bodyText(
    doc,
    'All soil properties are standardized using a controlled vocabulary aligned, where possible, with the GLOSIS ontology developed by FAO. Each property corresponds to a unique concept with a clear definition and a standardized unit of measurement.',
  );
  bodyText(doc, 'This approach supports semantic consistency across datasets and interoperability with external systems.');
  doc
    .font(FONT.regular)
    .fontSize(FONT_SIZE)
    .fillColor(COLOR.teal)
    .text('SoilHive soil data vocabulary', MARGIN, doc.y - 6, {
      link: 'https://github.com/varda-ag/soilhive-core/tree/main/docs/data-model/4b-soil-property-vocabulary.md',
      width: CONTENT_WIDTH,
    });
  doc.moveDown(0.8);
}

function drawTermsSection(doc: PDFKit.PDFDocument, termsUrl?: string, _homepageUrl?: string): void {
  sectionHeading(doc, 'Terms and conditions');

  if (termsUrl) {
    bodyText(doc, 'Use of data is subject to the platform\u2019s terms and conditions, which can be consulted here: ', true);
    doc
      .font(FONT.regular)
      .fontSize(FONT_SIZE)
      .fillColor(COLOR.teal)
      .text('Terms and Conditions', { continued: false, link: termsUrl, width: CONTENT_WIDTH });
    doc.moveDown(VERTICAL_SPACE);
  } else {
    bodyText(doc, 'Use of data is subject to the platform\u2019s terms and conditions, which can be consulted on the platform website.');
  }

  bodyText(doc, 'Users must review the license associated with each dataset prior to reuse or redistribution.');

  // TODO: add citation info when available
  // bodyText(doc, 'When using data in publications or derived products, please cite the platform as follows:');

  // doc
  //   .font(FONT.regular)
  //   .fontSize(FONT_SIZE)
  //   .fillColor(COLOR.black)
  //   .text('Varda Foundation. (Year). SoilHive soil data platform [Data platform]. ', MARGIN, doc.y, {
  //     continued: true,
  //     width: CONTENT_WIDTH,
  //   })
  //   .fillColor(COLOR.teal)
  //   .text(homepageUrl ?? '', { link: homepageUrl, lineBreak: false });
}

// ─── Main entry point ────────────────────────────────────────────────────────

export async function generateExportPdf(params: GeneratePdfParams): Promise<void> {
  const doc = new PDFDocument({ size: 'A4', margins: { top: MARGIN, bottom: MARGIN, left: MARGIN, right: MARGIN }, bufferPages: true });
  doc.registerFont(FONT.regular, path.join(__dirname, '../../assets/fonts/Inter-VariableFont_opsz.ttf'));
  doc.registerFont(FONT.bold, path.join(__dirname, '../../assets/fonts/Inter-Bold.ttf'));

  const stream = fs.createWriteStream(params.outputPath);
  doc.pipe(stream);

  // Track page indices when sections begin (0-based internally, displayed 1-based)
  const tocEntries: TocEntry[] = [];
  let tocStartY = 0;

  // ── PAGE 1: Cover ──────────────────────────────────────────────────────────
  doc.rect(0, 0, PAGE_WIDTH, COVER_HEIGHT).fill(COLOR.header);
  drawCoverTitle(doc, params.logoBuffer);

  sectionHeading(doc, 'Intro');
  bodyText(
    doc,
    'This data package contains soil property data distributed through the platform. Platform aggregates datasets from multiple sources and applies a harmonization workflow to ensure consistency in terminology, data structure, and measurement units across datasets, enabling reliable comparison and integration.',
  );
  bodyText(
    doc,
    'Each dataset included in this package is accompanied by harmonized metadata describing its origin, spatial and temporal coverage, and licensing conditions. This ensures traceability, interoperability, and appropriate reuse.',
  );

  doc.moveDown(VERTICAL_SPACE);
  sectionHeading(doc, 'Summary');
  tocStartY = doc.y + 4;
  // Reserve space for TOC (filled in after all pages are rendered)
  doc.moveDown(8);

  // ── PAGE 2: Data request + Data structure, over more pages with many datasets
  const p2 = addContentPage(doc);
  drawDataRequestSection(doc, params);
  doc.moveDown(3);
  const pDataStructure = drawDataStructureSection(doc, params.hasVector, params.hasRaster, params.fileFormat);
  tocEntries.push({ title: 'Data request summary and data', indent: false, page: p2 });
  tocEntries.push({ title: 'Data structure', indent: false, page: pDataStructure });

  if (params.rasterLayers?.length) {
    // ── Raster layers table, over as many pages as it needs ──────────────────
    const pRaster = addContentPage(doc);
    tocEntries.push({ title: 'Raster layers', indent: false, page: pRaster });
    drawRasterLayersSection(doc, params.rasterLayers);
  }

  if (params.hasVector) {
    // ── PAGE 3: Field dictionary ───────────────────────────────────────────────
    addContentPage(doc);
    drawFieldDictionarySection(doc);
  }

  // ── PAGE 4: Standards + Terms ──────────────────────────────────────────────
  const p4 = addContentPage(doc);
  tocEntries.push({ title: 'Data and metadata standards', indent: false, page: p4 });
  tocEntries.push({ title: 'Metadata framework', indent: true, indexLabel: '1', page: p4 });
  tocEntries.push({ title: 'Data model', indent: true, indexLabel: '2', page: p4 });
  tocEntries.push({ title: 'SoilHive vocabulary', indent: true, indexLabel: '3', page: p4 });
  tocEntries.push({ title: 'Terms and conditions', indent: false, page: p4 });
  drawStandardsSection(doc);
  drawTermsSection(doc, params.termsUrl, params.homepageUrl);

  drawHeadersAndFooters(doc, params);

  // ── Back to page 1: fill TOC (drawToc calls switchToPage(0) internally) ───
  drawToc(doc, tocEntries, tocStartY);

  doc.end();

  await new Promise<void>((resolve, reject) => {
    stream.on('finish', resolve);
    stream.on('error', reject);
  });
}
