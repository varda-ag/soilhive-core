import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import { parse } from 'csv-parse/sync';
import { EntityManager } from 'typeorm';
import { getDataSource } from '../utils/data-source';
import { log } from '../utils/logger';
import { JsonStorage } from '../entities/JsonStorage';
import ConfigService from '../services/ConfigService';
import { UnitConversionType, VocabularyType } from '../types/data';
import {
  FormulaError,
  formulaReferences,
  formulaType,
  parseFormula,
  validateReferences,
  type FormulaNode,
} from '../utils/conversionFormula';
import { CSV_HASHES_CONFIG_ID } from '../constants/constants';
import { RequestData } from '../interfaces/RequestData';
import { SoilPropertyClasses } from '../interfaces/SoilProperty';
import { normalizeClassLabel } from '../utils/soilPropertyClasses';

/**
 * Syncs vocabulary tables from the CSVs in backend/docs/data-model/, automatically on every boot (app.ts).
 *
 * Upserts by natural key so ids/slugs of existing rows never change (both are referenced by FK
 * from datasets/observations, and slugs feed slug_history). A row that exists in the DB but is no
 * longer present in the CSV is never deleted automatically — it's only logged as an orphan, since
 * removal is a decision a human should make deliberately, not an accident of a stale/incomplete
 * CSV export.
 *
 * Each file is skipped entirely — no per-row queries at all, not even the orphan check — when its
 * content hash matches the one stored from the last successful sync (jsonstorage, keyed
 * CSV_HASHES_CONFIG_ID), since most boots run against the exact same image as the one before. A
 * dry run makes the same skip decision as a real run (so it previews truthfully) but never
 * persists the new hash, matching its no-writes contract.
 */

const DEFAULT_DATA_MODEL_DIR = path.join(__dirname, '../../docs/data-model');
// Arbitrary but stable key for the boot-time sync's advisory lock —
// chosen so a multi-pod deploy has exactly one pod doing the sync instead of every pod
// redoing the same upserts concurrently at once.
export const ADVISORY_LOCK_KEY = 727_501_001;
const LICENSES_CSV = '6-license_options.csv';
const CATEGORIES_CSV = '4f-soil-property-category-table.csv';
const SOIL_PROPERTIES_CSV = '4c-soil-property-vocabulary-table.csv';
const PROCEDURES_CSV = '4e-analytical-methodology-table.csv';
const UNIT_CONVERSIONS_CSV = '5b-conversion-rules-table.csv';
const SOIL_PROPERTY_CLASSES_CSV = '4g-soil-property-classes-table.csv';

interface SyncResult {
  inserted: number;
  updated: number;
  orphaned: string[];
  skipped: boolean;
}

interface FileSyncResult extends SyncResult {
  hash: string;
  /** Some rows were not written because they were invalid: the hash must not be stored, so they are retried. */
  invalidRows?: boolean;
}

// Read live rather than cached at module load, same as LOCAL_STORAGE_ROOT_FOLDER elsewhere — lets
// tests point this at a scratch directory of controlled fixtures instead of the real CSVs.
function dataModelDir(): string {
  return process.env['VOCAB_DATA_MODEL_DIR'] ? path.resolve(process.env['VOCAB_DATA_MODEL_DIR']) : DEFAULT_DATA_MODEL_DIR;
}

function readRawCsv(fileName: string): string {
  return fs.readFileSync(path.join(dataModelDir(), fileName), 'utf8');
}

function hashContent(content: string): string {
  return crypto.createHash('sha256').update(content).digest('hex');
}

function parseCsv<T>(raw: string): T[] {
  return parse(raw, { columns: true, skip_empty_lines: true, trim: true }) as T[];
}

interface csvHashes {
  licenses?: string;
  soil_property_categories?: string;
  soil_properties?: string;
  unit_converisons?: string;
  analytical_methodologies?: string;
  soil_property_classes?: string;
}

interface LicenseRow {
  License: string;
  'License full name': string;
  Description: string;
  Documentation: string;
}

async function syncLicenses(manager: EntityManager, dryRun: boolean, storedHash: string | undefined): Promise<FileSyncResult> {
  const raw = readRawCsv(LICENSES_CSV);
  const hash = hashContent(raw);
  if (hash === storedHash) {
    return { inserted: 0, updated: 0, orphaned: [], skipped: true, hash };
  }

  const rows = parseCsv<LicenseRow>(raw);
  const names = new Set<string>();
  let inserted = 0;
  let updated = 0;

  for (const row of rows) {
    const name = row.License?.trim();
    const fullName = row['License full name']?.trim() || null;
    const url = row.Documentation?.trim() || null;
    if (!name) continue;
    names.add(name);

    try {
      if (dryRun) {
        // Read-only classification: does this name already exist? No write happens either way.
        const [existingRow] = await manager.query(`SELECT 1 FROM licenses WHERE name = $1`, [name]);
        if (existingRow) updated++;
        else inserted++;
        continue;
      }
      const [result] = await manager.query(
        `INSERT INTO licenses (name, full_name, url) VALUES ($1, $2, $3)
         ON CONFLICT (name) DO UPDATE SET full_name = EXCLUDED.full_name, url = EXCLUDED.url
         RETURNING (xmax = 0) AS inserted`,
        [name, fullName, url],
      );
      if (result?.inserted) inserted++;
      else updated++;
    } catch (error) {
      log.error('Failed to sync license', { name, error: error instanceof Error ? error.message : String(error) });
    }
  }

  const existing: { name: string }[] = await manager.query(`SELECT name FROM licenses`);
  const orphaned = existing.map(r => r.name).filter(name => !names.has(name));

  return { inserted, updated, orphaned, skipped: false, hash };
}

interface CategoryRow {
  category_name: string;
  category_acronym: string;
  description?: string;
}

async function syncCategories(manager: EntityManager, dryRun: boolean, storedHash: string | undefined): Promise<FileSyncResult> {
  const raw = readRawCsv(CATEGORIES_CSV);
  const hash = hashContent(raw);
  if (hash === storedHash) {
    return { inserted: 0, updated: 0, orphaned: [], skipped: true, hash };
  }

  const rows = parseCsv<CategoryRow>(raw);
  const names = new Set<string>();
  let inserted = 0;
  let updated = 0;

  for (const row of rows) {
    const categoryName = row.category_name.trim();
    const categoryAcronym = row.category_acronym.trim();
    const description = row.description?.trim() || null;
    if (!categoryName) continue;
    names.add(categoryName);

    try {
      if (dryRun) {
        const [existingRow] = await manager.query(`SELECT 1 FROM soil_property_categories WHERE category_name = $1`, [categoryName]);
        if (existingRow) updated++;
        else inserted++;
        continue;
      }
      const [result] = await manager.query(
        `INSERT INTO soil_property_categories (category_name, category_acronym, description) VALUES ($1, $2, $3)
         ON CONFLICT (category_name) DO UPDATE SET category_acronym = EXCLUDED.category_acronym, description = EXCLUDED.description
         RETURNING (xmax = 0) AS inserted`,
        [categoryName, categoryAcronym, description],
      );
      if (result?.inserted) inserted++;
      else updated++;
    } catch (error) {
      log.error('Failed to sync soil property category', { categoryName, error: error instanceof Error ? error.message : String(error) });
    }
  }

  const existing: { category_name: string }[] = await manager.query(`SELECT category_name FROM soil_property_categories`);
  const orphaned = existing.map(r => r.category_name).filter(name => !names.has(name));

  return { inserted, updated, orphaned, skipped: false, hash };
}

interface SoilPropertyRow {
  Property: string;
  property_Code: string;
  subproperty?: string;
  subproperty_code?: string;
  standard_unit?: string;
  Classification: string;
  Description: string;
}

/**
 * Each CSV row carries a level-1 Property and, when it has a subproperty, a level-2 child that
 * narrows it, so the parent is upserted once per row it
 * appears on (idempotent, if redundant) and only the child row carries this row's own
 * description/standard_unit — the parent's own values, if any, come from wherever they were first
 * set, not from whichever sibling row happened to sync last.
 *
 * category_id is resolved from soil_property_categories.category_name = CSV.Classification. A row
 * naming a category that isn't there yet is skipped and warned about, the same way
 * syncUnitConversions treats a missing property.
 */
async function syncSoilProperties(manager: EntityManager, dryRun: boolean, storedHash: string | undefined): Promise<FileSyncResult> {
  const raw = readRawCsv(SOIL_PROPERTIES_CSV);
  const hash = hashContent(raw);
  if (hash === storedHash) {
    return { inserted: 0, updated: 0, orphaned: [], skipped: true, hash };
  }

  const rows = parseCsv<SoilPropertyRow>(raw);
  const names = new Set<string>();
  const missingCategories = new Set<string>();
  let inserted = 0;
  let updated = 0;

  const categoryRows: { id: string; category_name: string }[] = await manager.query(
    `SELECT id, category_name FROM soil_property_categories`,
  );
  const categoryIdByName = new Map(categoryRows.map(row => [row.category_name, row.id]));

  for (const row of rows) {
    const propertyName = row.Property?.trim();
    const propertyAcronym = row.property_Code?.trim();
    if (!propertyName || !propertyAcronym) continue;

    const subpropertyName = row.subproperty?.trim();
    const subpropertyCode = row.subproperty_code?.trim();
    if (Boolean(subpropertyName) !== Boolean(subpropertyCode)) {
      log.warn('Soil property sync: row has only one of subproperty/subproperty_code — skipped', {
        property: propertyName,
        subproperty: row.subproperty,
        subproperty_code: row.subproperty_code,
      });
      continue;
    }
    const hasSubproperty = Boolean(subpropertyName) && Boolean(subpropertyCode);

    const category = row.Classification?.trim();
    if (!category) continue;
    const categoryId = categoryIdByName.get(category);
    if (!categoryId) {
      missingCategories.add(category);
      continue;
    }

    const description = row.Description?.trim() || null;
    const standardUnit = row.standard_unit?.trim() || null;

    try {
      if (dryRun) {
        const [existingParent] = await manager.query(`SELECT 1 FROM soil_properties WHERE property_name = $1`, [propertyName]);
        if (existingParent) updated++;
        else inserted++;
        names.add(propertyName);

        if (hasSubproperty) {
          const [existingChild] = await manager.query(`SELECT 1 FROM soil_properties WHERE property_name = $1`, [subpropertyName]);
          if (existingChild) updated++;
          else inserted++;
          names.add(subpropertyName!);
        }
        continue;
      }

      if (!hasSubproperty) {
        const [result] = await manager.query(
          `INSERT INTO soil_properties (property_name, property_acronym, description, standard_unit, property_level, category_id)
           VALUES ($1, $2, $3, $4, 1, $5)
           ON CONFLICT (property_name) DO UPDATE SET
             property_acronym = EXCLUDED.property_acronym,
             description = EXCLUDED.description,
             standard_unit = EXCLUDED.standard_unit,
             property_level = EXCLUDED.property_level,
             category_id = EXCLUDED.category_id
           RETURNING (xmax = 0) AS inserted`,
          [propertyName, propertyAcronym, description, standardUnit, categoryId],
        );
        if (result?.inserted) inserted++;
        else updated++;
        names.add(propertyName);
      } else {
        // Parent excludes description/standard_unit deliberately: those columns describe this
        // row's subproperty, not the parent grouping it repeats alongside on every sibling row.
        const [parentResult] = await manager.query(
          `INSERT INTO soil_properties (property_name, property_acronym, property_level, category_id)
           VALUES ($1, $2, 1, $3)
           ON CONFLICT (property_name) DO UPDATE SET
             property_acronym = EXCLUDED.property_acronym,
             property_level = EXCLUDED.property_level,
             category_id = EXCLUDED.category_id
           RETURNING id, (xmax = 0) AS inserted`,
          [propertyName, propertyAcronym, categoryId],
        );
        if (parentResult?.inserted) inserted++;
        else updated++;
        names.add(propertyName);

        const [childResult] = await manager.query(
          `INSERT INTO soil_properties (property_name, property_acronym, description, standard_unit, property_level, category_id, parent_property_id)
           VALUES ($1, $2, $3, $4, 2, $5, $6)
           ON CONFLICT (property_name) DO UPDATE SET
             property_acronym = EXCLUDED.property_acronym,
             description = EXCLUDED.description,
             standard_unit = EXCLUDED.standard_unit,
             property_level = EXCLUDED.property_level,
             category_id = EXCLUDED.category_id,
             parent_property_id = EXCLUDED.parent_property_id
           RETURNING (xmax = 0) AS inserted`,
          [subpropertyName, subpropertyCode, description, standardUnit, categoryId, parentResult.id],
        );
        if (childResult?.inserted) inserted++;
        else updated++;
        names.add(subpropertyName!);
      }
    } catch (error) {
      log.error('Failed to sync soil property', {
        property: propertyName,
        subproperty: subpropertyName,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  if (missingCategories.size > 0) {
    log.warn('Soil property sync: no soil_property_categories row for these classifications', { categories: [...missingCategories] });
  }

  const existing: { property_name: string }[] = await manager.query(`SELECT property_name FROM soil_properties`);
  const orphaned = existing.map(r => r.property_name).filter(name => !names.has(name));

  return { inserted, updated, orphaned, skipped: false, hash };
}

interface ProcedureRow {
  sample_pretreatment?: string;
  laboratory_method?: string;
  extractant_concentration?: string;
  extraction_ratio?: string;
  extraction_base?: string;
  measurement_procedure?: string;
  limit_of_detection?: string;
}

// One column of the CSV per VocabularyType category — the header names match the enum values exactly
const PROCEDURE_COLUMN_CATEGORIES: Record<keyof ProcedureRow, VocabularyType> = {
  sample_pretreatment: VocabularyType.SAMPLE_PRETREATMENT,
  laboratory_method: VocabularyType.LABORATORY_METHOD,
  extractant_concentration: VocabularyType.EXTRACTANT_CONCENTRATION,
  extraction_ratio: VocabularyType.EXTRACTION_RATIO,
  extraction_base: VocabularyType.EXTRACTION_BASE,
  measurement_procedure: VocabularyType.MEASUREMENT_PROCEDURE,
  limit_of_detection: VocabularyType.LIMIT_OF_DETECTION,
};

async function syncProcedures(manager: EntityManager, dryRun: boolean, storedHash: string | undefined): Promise<FileSyncResult> {
  const raw = readRawCsv(PROCEDURES_CSV);
  const hash = hashContent(raw);
  if (hash === storedHash) {
    return { inserted: 0, updated: 0, orphaned: [], skipped: true, hash };
  }

  const rows = parseCsv<ProcedureRow>(raw);
  const seen = new Set<string>();
  let inserted = 0;
  let updated = 0;

  for (const row of rows) {
    for (const column of Object.keys(PROCEDURE_COLUMN_CATEGORIES) as (keyof ProcedureRow)[]) {
      const name = row[column]?.trim();
      if (!name) continue;
      const category = PROCEDURE_COLUMN_CATEGORIES[column];
      const key = `${category}::${name}`;
      if (seen.has(key)) continue;
      seen.add(key);

      try {
        if (dryRun) {
          const [existingRow] = await manager.query(`SELECT 1 FROM vocabulary WHERE category = $1 AND name = $2`, [category, name]);
          if (existingRow) updated++;
          else inserted++;
          continue;
        }
        const [result] = await manager.query(
          `INSERT INTO vocabulary (category, name) VALUES ($1, $2)
           ON CONFLICT (category, name) WHERE "deleted_at" IS NULL DO UPDATE SET category = EXCLUDED.category
           RETURNING (xmax = 0) AS inserted`,
          [category, name],
        );
        if (result?.inserted) inserted++;
        else updated++;
      } catch (error) {
        log.error('Failed to sync vocabulary term', { category, name, error: error instanceof Error ? error.message : String(error) });
      }
    }
  }

  const existing: { category: string; name: string }[] = await manager.query(`SELECT category, name FROM vocabulary`);
  const orphaned = existing.filter(row => !seen.has(`${row.category}::${row.name}`)).map(row => `${row.category} / ${row.name}`);

  return { inserted, updated, orphaned, skipped: false, hash };
}

interface ConversionRow {
  property_name: string;
  subproperty_code: string;
  original_unit: string;
  original_unit_QUDT_URI: string;
  standard_unit_QUDT_URI: string;
  conversion_type: string;
  formula: string;
  notes: string;
}

async function syncUnitConversions(manager: EntityManager, dryRun: boolean, storedHash: string | undefined): Promise<FileSyncResult> {
  const raw = readRawCsv(UNIT_CONVERSIONS_CSV);
  const hash = hashContent(raw);
  if (hash === storedHash) {
    return { inserted: 0, updated: 0, orphaned: [], skipped: true, hash };
  }

  const rows = parseCsv<ConversionRow>(raw);
  const seen = new Set<string>();
  const missingAcronyms = new Set<string>();
  const invalidRows: { acronym: string; originalUnit: string; problems: string[] }[] = [];
  let inserted = 0;
  let updated = 0;

  const propertyRows: { id: string; property_acronym: string }[] = await manager.query(`SELECT id, property_acronym FROM soil_properties`);
  const propertyIdByAcronym = new Map(propertyRows.map(row => [row.property_acronym, row.id]));

  for (const row of rows) {
    const acronym = row.subproperty_code?.trim();
    const originalUnit = row.original_unit?.trim();
    if (!acronym || !originalUnit) continue;

    const propertyId = propertyIdByAcronym.get(acronym);
    if (!propertyId) {
      missingAcronyms.add(acronym);
      continue;
    }
    seen.add(`${propertyId}::${originalUnit}`);

    // A row whose formula is not valid, or whose type disagrees with it, is left as it is in the DB
    // (or absent) rather than written, and keeps the hash from being stored so the next run retries.
    const problems = conversionRowProblems(row, code => propertyIdByAcronym.has(code));
    if (problems.length > 0) {
      invalidRows.push({ acronym, originalUnit, problems });
      continue;
    }

    try {
      if (dryRun) {
        const [existingRow] = await manager.query(
          `SELECT 1 FROM unit_conversions WHERE property_id = $1 AND original_unit_of_measurement = $2`,
          [propertyId, originalUnit],
        );
        if (existingRow) updated++;
        else inserted++;
        continue;
      }

      const metadata: Record<string, string> = {};
      if (row.original_unit_QUDT_URI?.trim()) metadata['original_unit_QUDT_URI'] = row.original_unit_QUDT_URI.trim();
      if (row.standard_unit_QUDT_URI?.trim()) metadata['standard_unit_QUDT_URI'] = row.standard_unit_QUDT_URI.trim();
      if (row.notes?.trim()) metadata['notes'] = row.notes.trim();

      const [result] = await manager.query(
        `INSERT INTO unit_conversions (property_id, original_unit_of_measurement, conversion_formula, type, metadata)
         VALUES ($1, $2, $3, $4, $5)
         ON CONFLICT (property_id, original_unit_of_measurement)
         DO UPDATE SET conversion_formula = EXCLUDED.conversion_formula, type = EXCLUDED.type, metadata = EXCLUDED.metadata
         RETURNING (xmax = 0) AS inserted`,
        [propertyId, originalUnit, row.formula?.trim() || null, row.conversion_type?.trim(), JSON.stringify(metadata)],
      );
      if (result?.inserted) inserted++;
      else updated++;
    } catch (error) {
      log.error('Failed to sync unit conversion', {
        acronym,
        originalUnit,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  if (missingAcronyms.size > 0) {
    log.warn('Unit conversion sync: no soil_properties row for these acronyms', { acronyms: [...missingAcronyms] });
  }
  if (invalidRows.length > 0) {
    log.error('Unit conversions not synced — fix the CSV rows', { rows: invalidRows });
  }

  const existing: { property_id: string; original_unit_of_measurement: string; property_acronym: string }[] = await manager.query(
    `SELECT uc.property_id, uc.original_unit_of_measurement, sp.property_acronym
     FROM unit_conversions uc JOIN soil_properties sp ON sp.id = uc.property_id`,
  );
  const orphaned = existing
    .filter(row => !seen.has(`${row.property_id}::${row.original_unit_of_measurement}`))
    .map(row => `${row.property_acronym} / ${row.original_unit_of_measurement}`);

  return { inserted, updated, orphaned, skipped: false, hash, invalidRows: invalidRows.length > 0 };
}

/**
 * What is wrong with one conversion row's formula: text outside the formula grammar, references to
 * unknown names, or a conversion_type the formula does not imply.
 * CATEGORY_MAPPING rows are not checked. A CONDITIONAL or COMPLEX row may have no formula yet (not yet
 * supported): it is synced with none, and never offered for mapping until one
 * is written. An IDENTITY or SIMPLE row always needs one: its formula is trivial, so a missing one is
 * a mistake in the CSV.
 */
export function conversionRowProblems(
  row: Pick<ConversionRow, 'conversion_type' | 'formula'>,
  knownSoilProperty: (code: string) => boolean,
): string[] {
  const type = row.conversion_type?.trim();
  const formula = row.formula?.trim();
  if (type === UnitConversionType.CATEGORY_MAPPING) return [];
  if (!formula) {
    return type === UnitConversionType.CONDITIONAL || type === UnitConversionType.COMPLEX ? [] : [`${type} needs a formula`];
  }

  let tree: FormulaNode;
  try {
    tree = parseFormula(formula);
  } catch (error) {
    return [error instanceof FormulaError ? error.message : String(error)];
  }
  const problems = validateReferences(formulaReferences(tree), knownSoilProperty);
  const implied = formulaType(tree);
  if (implied !== type) problems.push(`conversion_type is ${type} but the formula is ${implied}`);
  return problems;
}

interface SoilPropertyClassRow {
  property_code: string;
  code: string;
  label: string;
  aliases?: string;
}

interface ClassesSyncResult extends FileSyncResult {
  // Rows named a property that doesn't exist yet. The hash must not be stored then: the file
  // itself won't change when the property is added later, so a stored hash would skip it for good.
  missingProperties: boolean;
}

const INTEGER_RE = /^-?\d+$/;
const NUMERIC_RE = /^-?\d+(\.\d+)?$/;

/**
 * Validates one property's rows and builds its classes object, or returns the problems found.
 * Labels and aliases must be unique per property once normalized, so that a raw label resolves
 * to exactly one code, and must not be numbers, so that they can't be mistaken for a code.
 */
function buildClasses(rows: SoilPropertyClassRow[]): { classes: SoilPropertyClasses } | { issues: string[] } {
  const classes: SoilPropertyClasses = {};
  const codeByName = new Map<string, string>();
  const issues: string[] = [];

  for (const row of rows) {
    const code = row.code?.trim();
    const label = row.label?.trim();
    if (!code || !INTEGER_RE.test(code)) {
      issues.push(`code "${row.code}" is not an integer`);
      continue;
    }
    const key = String(Number(code));
    if (classes[key]) {
      issues.push(`code ${key} appears more than once`);
      continue;
    }
    if (!label) {
      issues.push(`code ${key} has no label`);
      continue;
    }
    const aliases = (row.aliases ?? '')
      .split(';')
      .map(alias => alias.trim())
      .filter(Boolean);

    for (const name of [label, ...aliases]) {
      const normalized = normalizeClassLabel(name);
      if (NUMERIC_RE.test(normalized)) {
        issues.push(`"${name}" (code ${key}) is a number`);
        continue;
      }
      const existing = codeByName.get(normalized);
      if (existing !== undefined && existing !== key) {
        issues.push(`"${name}" is used by codes ${existing} and ${key}`);
      }
      codeByName.set(normalized, key);
    }
    classes[key] = aliases.length > 0 ? { label, aliases } : { label };
  }

  return issues.length > 0 ? { issues } : { classes };
}

/**
 * Sets soil_properties.classes for each property in the CSV, matched by property_acronym the same
 * way unit conversions are. A property whose rows don't validate keeps its current classes; one
 * that has classes but is no longer in the CSV is left untouched and reported as an orphan.
 */
async function syncSoilPropertyClasses(
  manager: EntityManager,
  dryRun: boolean,
  storedHash: string | undefined,
): Promise<ClassesSyncResult> {
  const raw = readRawCsv(SOIL_PROPERTY_CLASSES_CSV);
  const hash = hashContent(raw);
  if (hash === storedHash) {
    return { inserted: 0, updated: 0, orphaned: [], skipped: true, hash, missingProperties: false };
  }

  const rowsByAcronym = new Map<string, SoilPropertyClassRow[]>();
  for (const row of parseCsv<SoilPropertyClassRow>(raw)) {
    const acronym = row.property_code?.trim();
    if (!acronym) continue;
    rowsByAcronym.set(acronym, [...(rowsByAcronym.get(acronym) ?? []), row]);
  }

  const propertyRows: { id: string; property_acronym: string }[] = await manager.query(`SELECT id, property_acronym FROM soil_properties`);
  const propertyIdByAcronym = new Map(propertyRows.map(row => [row.property_acronym, row.id]));
  const missingAcronyms: string[] = [];
  const seen = new Set<string>();
  let updated = 0;

  for (const [acronym, rows] of rowsByAcronym) {
    const propertyId = propertyIdByAcronym.get(acronym);
    if (!propertyId) {
      missingAcronyms.push(acronym);
      continue;
    }
    seen.add(propertyId);

    const result = buildClasses(rows);
    if ('issues' in result) {
      log.error('Soil property classes not synced — fix the CSV rows', { acronym, issues: result.issues });
      continue;
    }
    if (!dryRun) {
      await manager.query(`UPDATE soil_properties SET classes = $2 WHERE id = $1`, [propertyId, JSON.stringify(result.classes)]);
    }
    updated++;
  }

  if (missingAcronyms.length > 0) {
    log.warn('Soil property classes sync: no soil_properties row for these acronyms', { acronyms: missingAcronyms });
  }

  const withClasses: { id: string; property_acronym: string }[] = await manager.query(
    `SELECT id, property_acronym FROM soil_properties WHERE classes IS NOT NULL`,
  );
  const orphaned = withClasses.filter(row => !seen.has(row.id)).map(row => row.property_acronym);

  return { inserted: 0, updated, orphaned, skipped: false, hash, missingProperties: missingAcronyms.length > 0 };
}

export async function syncVocabularies(dryRun: boolean = false): Promise<void> {
  const dataSource = await getDataSource();
  // Advisory locks are session-scoped, so acquiring and releasing one needs a single pinned connection.
  const queryRunner = dataSource.createQueryRunner();
  await queryRunner.connect();
  try {
    const [{ locked }] = await queryRunner.query('SELECT pg_try_advisory_lock($1) AS locked', [ADVISORY_LOCK_KEY]);
    if (!locked) {
      log.info('Vocabulary sync already running on another connection — skipping');
      return;
    }
    try {
      await runSync(queryRunner.manager, dryRun);
    } finally {
      await queryRunner.query('SELECT pg_advisory_unlock($1)', [ADVISORY_LOCK_KEY]);
    }
  } finally {
    await queryRunner.release();
  }
}

async function runSync(manager: EntityManager, dryRun: boolean): Promise<void> {
  const label = dryRun ? 'would sync' : 'synced';
  const configService = new ConfigService();
  // This script runs outside any HTTP request (cron/manual), so it builds its own Token by hand
  // rather than deriving one from a request — same pattern background jobs use (see JobService).
  // isInternalRequest: true makes it a privileged caller, bypassing the CONFIGS entitlement gate
  // now on ConfigService.putConfig.
  const requestData: RequestData = {
    entityManager: manager,
    token: { sub: 'sync-vocabularies-script', raw: '', scope: '', isSuperAdmin: false, isDataAdmin: false, isInternalRequest: true },
    entitlements: {},
  };

  const hashRepo = manager.getRepository(JsonStorage);
  const storedHashesRow = await hashRepo.findOneBy({ id: CSV_HASHES_CONFIG_ID });
  const storedHashes = (storedHashesRow?.data as csvHashes | undefined) ?? {};
  const currentHashes: csvHashes = { ...storedHashes };
  const persistHash = async (key: keyof csvHashes, hash: string): Promise<void> => {
    currentHashes[key] = hash;
    if (!dryRun) {
      await configService.putConfig(requestData, CSV_HASHES_CONFIG_ID, currentHashes);
    }
  };

  const licenses = await syncLicenses(manager, dryRun, storedHashes.licenses);
  if (licenses.skipped) {
    log.info('Licenses unchanged since last sync — skipped');
  } else {
    log.info(`Licenses ${label}`, { inserted: licenses.inserted, updated: licenses.updated });
    if (licenses.orphaned.length > 0) {
      log.warn('Licenses in the DB but no longer in the CSV — left untouched', { names: licenses.orphaned });
    }
    await persistHash('licenses', licenses.hash);
  }

  const categories = await syncCategories(manager, dryRun, storedHashes.soil_property_categories);
  if (categories.skipped) {
    log.info('Soil property categories unchanged since last sync — skipped');
  } else {
    log.info(`Soil property categories ${label}`, { inserted: categories.inserted, updated: categories.updated });
    if (categories.orphaned.length > 0) {
      log.warn('Soil property categories in the DB but no longer in the CSV — left untouched', { entries: categories.orphaned });
    }
    await persistHash('soil_property_categories', categories.hash);
  }

  const soilProperties = await syncSoilProperties(manager, dryRun, storedHashes.soil_properties);
  if (soilProperties.skipped) {
    log.info('Soil properties unchanged since last sync — skipped');
  } else {
    log.info(`Soil properties ${label}`, { inserted: soilProperties.inserted, updated: soilProperties.updated });
    if (soilProperties.orphaned.length > 0) {
      log.warn('Soil properties in the DB but no longer in the CSV — left untouched', { entries: soilProperties.orphaned });
    }
    await persistHash('soil_properties', soilProperties.hash);
  }

  const procedureTerms = await syncProcedures(manager, dryRun, storedHashes.analytical_methodologies);
  if (procedureTerms.skipped) {
    log.info('Vocabulary terms unchanged since last sync — skipped');
  } else {
    log.info(`Vocabulary terms ${label}`, { inserted: procedureTerms.inserted, updated: procedureTerms.updated });
    if (procedureTerms.orphaned.length > 0) {
      log.warn('Vocabulary terms in the DB but no longer in the CSV — left untouched', { entries: procedureTerms.orphaned });
    }
    await persistHash('analytical_methodologies', procedureTerms.hash);
  }

  const unitConversions = await syncUnitConversions(manager, dryRun, storedHashes.unit_converisons);
  if (unitConversions.skipped) {
    log.info('Unit conversions unchanged since last sync — skipped');
  } else {
    log.info(`Unit conversions ${label}`, { inserted: unitConversions.inserted, updated: unitConversions.updated });
    if (unitConversions.orphaned.length > 0) {
      log.warn('Unit conversions in the DB but no longer in the CSV — left untouched', { entries: unitConversions.orphaned });
    }
    if (!unitConversions.invalidRows) {
      await persistHash('unit_converisons', unitConversions.hash);
    }
  }

  const classes = await syncSoilPropertyClasses(manager, dryRun, storedHashes.soil_property_classes);
  if (classes.skipped) {
    log.info('Soil property classes unchanged since last sync — skipped');
  } else {
    log.info(`Soil property classes ${label}`, { updated: classes.updated });
    if (classes.orphaned.length > 0) {
      log.warn('Soil properties with classes but no longer in the classes CSV — left untouched', { entries: classes.orphaned });
    }
    if (!classes.missingProperties) {
      await persistHash('soil_property_classes', classes.hash);
    }
  }

  // Only when either file changed, so an unchanged boot still costs nothing but hash comparisons.
  if (!unitConversions.skipped || !classes.skipped) {
    await warnCategoricalMismatches(manager);
  }
}

/**
 * Warns about soil properties where the CATEGORY_MAPPING conversion type and classes disagree.
 * Classes alone decide whether a property is categorical; the conversion type is kept only as a
 * description of the conversion, so a mismatch changes no behaviour — but it most likely means one
 * of the two CSVs was updated without the other.
 */
async function warnCategoricalMismatches(manager: EntityManager): Promise<void> {
  const rows: { property_acronym: string; has_category_mapping: boolean }[] = await manager.query(
    `SELECT property_acronym, has_category_mapping
     FROM (
       SELECT sp.property_acronym,
              sp.classes IS NOT NULL AS has_classes,
              EXISTS (
                SELECT 1 FROM unit_conversions uc
                WHERE uc.property_id = sp.id AND uc.type = 'CATEGORY_MAPPING' AND uc.deleted_at IS NULL
              ) AS has_category_mapping
       FROM soil_properties sp
       WHERE sp.deleted_at IS NULL
     ) p
     WHERE has_classes <> has_category_mapping
     ORDER BY property_acronym`,
  );
  const withoutClasses = rows.filter(r => r.has_category_mapping).map(r => r.property_acronym);
  const withoutCategoryMapping = rows.filter(r => !r.has_category_mapping).map(r => r.property_acronym);
  if (withoutClasses.length > 0) {
    log.warn('Soil properties with a CATEGORY_MAPPING conversion but no classes — treated as continuous', {
      acronyms: withoutClasses,
    });
  }
  if (withoutCategoryMapping.length > 0) {
    log.warn('Soil properties with classes but no CATEGORY_MAPPING conversion — treated as categorical', {
      acronyms: withoutCategoryMapping,
    });
  }
}
