import { useState, useMemo, useCallback, useEffect } from 'react';
import { useTranslation } from 'react-i18next';
import { useApiQuery } from './useApiQuery';
import { ADMIN_PATHS } from '../configuration/admin';
import { useDatasetIngestionState } from './useDatasetIngestionState';
import { useProcedureByColumn } from './useProcedureByColumn';
import { useSoilPropertyOptions } from './useSoilPropertyOptions';
import { GISDataType } from 'types/backend';
import { type DepthErrorType, getDepthErrors, isValidDepthPair } from 'utilities/rasterDepth';
import {
  type BandSuggestion,
  type NameFacts,
  isDepthShared,
  isRasterFile,
  isSameSeriesBand,
  nameFacts,
  suggestBandMappings,
} from 'utilities/rasterBandSuggestions';
import type {
  FileDescriptor,
  VocabularyItem,
  PropertyMapping,
  DataMappingRequest,
  DataMappingObject,
  ProcedurePayload,
  ProcedureResponse,
} from 'types/backend';
import type { MenuOption } from 'components/UI/types';

export interface RowDetails {
  laboratoryMethod: string | null;
}

export interface ColumnMapping {
  columnName: string;
  fileId: string;
  bandKey: number;
  conceptId: string | null;
  unitId: string | null;
  minDepth: string | null;
  maxDepth: string | null;
  referencePeriodStart: string | null;
  referencePeriodStop: string | null;
  layerDescription: string | null;
  additionalResources: { file_id: string }[];
  details: RowDetails;
  isGeometryDetectedField: boolean;
  // The band of a loaded File: shown as it was loaded, and never saved again. Correcting it means
  // removing the File and uploading it again.
  isReadOnly: boolean;
}

// One row per raster band, named after the file it came from — a raster with multiple bands
// gets one row per band (e.g. "file_bulk_raster.tif (band 1)"), while a single-band raster is
// just named after the file, with no band number. bandKey — the key used to serialize into a
// file's data_mapping — is the band's 1-based band_number (1, 2, 3, ...), matching the backend's
// convention (GDAL band numbering; see backend/src/interfaces/RasterMapping.ts).
// Files that aren't rasters (e.g. non-spatial additional resources) are excluded.
function buildColumns(files: FileDescriptor[]): { columnName: string; fileId: string; bandKey: number }[] {
  return files.flatMap(f => {
    if (!isRasterFile(f)) return [];
    const bands = f.metadata.raster_bands;
    if (bands.length <= 1) {
      return [{ columnName: f.name, fileId: f.id, bandKey: bands[0]?.band_number ?? 1 }];
    }
    // A band the file names shows its name, as the file name says nothing about each band
    return bands.map(b => ({
      columnName: b.description ? `${f.name} (band ${b.band_number}: ${b.description})` : `${f.name} (band ${b.band_number})`,
      fileId: f.id,
      bandKey: b.band_number,
    }));
  });
}

export type DetailOptionMap = Record<keyof RowDetails, MenuOption[]>;

const VOCAB_CATEGORY_TO_KEY: Record<string, keyof RowDetails> = {
  laboratory_method: 'laboratoryMethod',
};

const EMPTY_DETAILS: RowDetails = {
  laboratoryMethod: null,
};

function toProcedurePayload(details: RowDetails): ProcedurePayload {
  return {
    laboratory_method: details.laboratoryMethod ?? undefined,
  };
}

function procedurePayloadMatches(details: RowDetails, proc: ProcedureResponse): boolean {
  const n = (v: string | null | undefined) => v ?? null;
  return n(details.laboratoryMethod) === n(proc.laboratory_method);
}

// Creates a procedure record for each mapped column that has at least one detail field filled in.
// Reuses the existing procedure when its payload matches; creates a new one only when details changed.
async function createMappingProcedures(
  mappings: ColumnMapping[],
  existingProcedures: Record<string, ProcedureResponse>,
  createProcedure: (payload: ProcedurePayload) => Promise<ProcedureResponse>,
): Promise<Record<string, string>> {
  const procedureIds: Record<string, string> = {};
  for (const mapping of mappings) {
    if (!mapping.conceptId) continue;
    if (!Object.values(mapping.details).some(v => v !== null)) continue;
    const existing = existingProcedures[mapping.columnName];
    if (existing && procedurePayloadMatches(mapping.details, existing)) {
      procedureIds[mapping.columnName] = existing.id;
      continue;
    }
    const procedure = await createProcedure(toProcedurePayload(mapping.details));
    procedureIds[mapping.columnName] = procedure.id;
  }
  return procedureIds;
}

// Builds one mapping payload per file, keyed by the band's 1-based band_number within that file
// (not by column name) — a file's mapping only needs to distinguish its own bands, so the key
// is just e.g. "1", "2". The value is an object that may include the concept id, unit
// conversion id, and procedure id.
function buildDataMappingRequestsByFile(
  mappings: ColumnMapping[],
  procedureIds: Record<string, string>,
): Record<string, DataMappingRequest> {
  const requestsByFile: Record<string, DataMappingRequest> = {};
  for (const m of mappings) {
    // Seed every file with an entry (even if empty) before checking conceptId — a file with none
    // of its bands mapped must still get a request here, or save() will skip it and its
    // dataset-file-mapping will end up with no mappingId at all. RasterLoader's prepareStagedBands
    // throws RL_MAPPING_NOT_CONFIGURED (failing the whole raster-load job) for a file with no
    // data_mapping_id, but skips gracefully over one pointed at an empty mapping — and there's no
    // way to PATCH a mappingId back to "unset", so every file must always point at some mapping.
    const request = (requestsByFile[m.fileId] ??= {});
    if (!m.conceptId) continue;
    const bandKey = String(m.bandKey);
    const pm: PropertyMapping = { property_id: m.conceptId };
    if (m.unitId) pm.conversion_id = m.unitId;
    if (procedureIds[m.columnName]) pm.procedure_id = procedureIds[m.columnName];
    if (m.minDepth) pm.min_depth = Number(m.minDepth);
    if (m.maxDepth) pm.max_depth = Number(m.maxDepth);
    if (m.referencePeriodStart) pm.reference_period_start = m.referencePeriodStart;
    if (m.referencePeriodStop) pm.reference_period_stop = m.referencePeriodStop;
    if (m.layerDescription) pm.layer_description = m.layerDescription;
    if (m.additionalResources.length > 0) pm.additional_resources = m.additionalResources;
    request[bandKey] = pm;
  }
  return requestsByFile;
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/**
 * Most fundamental first, so the message names the thing to fix rather than a consequence: a
 * value that is absent cannot be judged numeric, one that is not a number cannot be judged for
 * wholeness or sign, and a pair failing any of those cannot be compared as a range.
 */
const DEPTH_ERROR_PRIORITY: DepthErrorType[] = ['missing', 'non_numeric', 'not_integer', 'negative', 'too_deep', 'range'];

const DEPTH_ERROR_MESSAGE_KEYS: Record<DepthErrorType, string> = {
  missing: 'datasets.mappings.depth_required',
  non_numeric: 'datasets.mappings.depth_must_be_numeric',
  not_integer: 'datasets.mappings.depth_must_be_integer',
  negative: 'datasets.mappings.depth_must_not_be_negative',
  too_deep: 'datasets.mappings.depth_too_deep',
  range: 'datasets.mappings.depth_range_invalid',
};

/**
 * A reference period is stored as text and rolled up into the Dataset verbatim, and both
 * `raster_layers` and `datasets` accept only a four-digit year, a year and month, or a full date.
 * The three precisions are all honoured rather than narrowing to the bare year, so a mapping
 * written through the API with month precision is not flagged for being something the database
 * would have taken.
 *
 * Unvalidated, an extra digit passed straight through: every band ingested cleanly, and the load
 * then failed writing the same value up to the Dataset, where a check constraint could name
 * neither the band nor the field that supplied it.
 */
const REFERENCE_PERIOD_FORMAT = /^(\d{4})(?:-(\d{2})(?:-(\d{2}))?)?$/;

const DAYS_IN_MONTH = [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];

const isLeapYear = (year: number): boolean => (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;

/**
 * Computed rather than taken from `Date`: `Date.UTC` maps a two-digit year into the 1900s, so a
 * four-digit year below 0100 would be measured against the wrong century's February.
 */
const daysInMonth = (year: number, month: number): number => (month === 2 && isLeapYear(year) ? 29 : DAYS_IN_MONTH[month - 1]);

/**
 * Whether a reference period names something other than a real point on the calendar.
 *
 * The shape is only half the rule: `2025-13` and `2025-02-31` satisfy the check constraint on
 * both tables — which tests the digit pattern alone — while naming no month and no day. They
 * would be stored, rolled up into the Dataset, and read back later as a date by anything that
 * parses them. So each component is range-checked at the precision the value declares, February
 * against the year's own leap rule.
 *
 * An empty value is not an error: the reference period is optional per band.
 */
function hasReferencePeriodError(value: string | null): boolean {
  const trimmed = value?.trim();
  if (!trimmed) return false;

  const match = REFERENCE_PERIOD_FORMAT.exec(trimmed);
  if (!match) return true;
  const [, yearPart, monthPart, dayPart] = match;

  // There is no year zero in the Gregorian calendar, and it is far likelier to be an unfilled
  // field than a claim about 1 BC. Years are otherwise unbounded: dating a survey to the future
  // is a different kind of mistake, and not one this field should refuse.
  const year = Number(yearPart);
  if (year === 0) return true;
  if (monthPart === undefined) return false;

  const month = Number(monthPart);
  if (month < 1 || month > 12) return true;
  if (dayPart === undefined) return false;

  const day = Number(dayPart);
  return day < 1 || day > daysInMonth(year, month);
}

function isMappingChanged(
  columnMappings: ColumnMapping[],
  dataMappingByFileId: Record<string, DataMappingObject>,
  procedureByColumn: Record<string, ProcedureResponse>,
): boolean {
  if (Object.keys(dataMappingByFileId).length === 0) return true;

  for (const m of columnMappings) {
    if (m.isReadOnly) continue;
    const existing = dataMappingByFileId[m.fileId]?.[String(m.bandKey)];

    if (m.conceptId === null) {
      if (existing !== undefined) return true;
      continue;
    }

    if (existing === undefined) return true;

    if (typeof existing === 'string') return true;
    if (existing.property_id !== m.conceptId) return true;
    if ((existing.conversion_id ?? null) !== m.unitId) return true;
    if ((existing.min_depth ?? null) !== (m.minDepth ? Number(m.minDepth) : null)) return true;
    if ((existing.max_depth ?? null) !== (m.maxDepth ? Number(m.maxDepth) : null)) return true;
    if ((existing.reference_period_start ?? null) !== m.referencePeriodStart) return true;
    if ((existing.reference_period_stop ?? null) !== m.referencePeriodStop) return true;
    if ((existing.layer_description ?? null) !== m.layerDescription) return true;
    const existingResourceIds = (existing.additional_resources ?? []).map(r => r.file_id).sort();
    const currentResourceIds = m.additionalResources.map(r => r.file_id).sort();
    if (JSON.stringify(existingResourceIds) !== JSON.stringify(currentResourceIds)) return true;
    const proc = procedureByColumn[m.columnName];
    if (proc) {
      if (!procedurePayloadMatches(m.details, proc)) return true;
    } else {
      if (Object.values(m.details).some(v => v !== null)) return true;
    }
  }

  return false;
}

// ---------------------------------------------------------------------------
// Edits that other rows follow
// ---------------------------------------------------------------------------

/**
 * The fields an edit carries to other rows. `concept` is the property together with its unit.
 *
 * - Same band of another File of the series (names that differ only in numbers): the property,
 *   laboratory method and layer description, since such Files measure the same thing.
 * - The same, for depths, only when neither name holds a depth (tiles of one map). When names do
 *   hold depths they differ on purpose.
 * - Every other row: the reference period, which usually holds for the whole Dataset.
 */
type FollowField =
  | 'concept'
  | 'laboratoryMethod'
  | 'layerDescription'
  | 'minDepth'
  | 'maxDepth'
  | 'referencePeriodStart'
  | 'referencePeriodStop';

/**
 * Per row and field, the row whose edit set it: the row's own name once the user edits it there.
 * Absent while the field is as it was when the step opened (empty, saved or suggested).
 */
type FieldOwners = Record<string, Partial<Record<FollowField, string>>>;

const DATASET_WIDE_FIELDS = new Set<FollowField>(['referencePeriodStart', 'referencePeriodStop']);
const DEPTH_FIELDS = new Set<FollowField>(['minDepth', 'maxDepth']);

function readField(m: ColumnMapping, field: FollowField): string | null {
  switch (field) {
    case 'concept':
      return m.conceptId;
    case 'laboratoryMethod':
      return m.details.laboratoryMethod;
    default:
      return m[field];
  }
}

function isEmptyField(m: ColumnMapping, field: FollowField): boolean {
  const value = readField(m, field);
  return value === null || value === '';
}

function copyField(target: ColumnMapping, source: ColumnMapping, field: FollowField): ColumnMapping {
  switch (field) {
    case 'concept':
      return { ...target, conceptId: source.conceptId, unitId: source.unitId };
    case 'laboratoryMethod':
      return { ...target, details: { ...target.details, laboratoryMethod: source.details.laboratoryMethod } };
    default:
      return { ...target, [field]: source[field] };
  }
}

function followsInScope(field: FollowField, source: ColumnMapping, target: ColumnMapping, facts: Record<string, NameFacts>): boolean {
  if (DATASET_WIDE_FIELDS.has(field)) return true;
  if (!isSameSeriesBand(source, target, facts)) return false;
  return !DEPTH_FIELDS.has(field) || isDepthShared(source, target, facts);
}

/**
 * Applies the user's edit of one field of one row, then carries it to the rows that follow it.
 *
 * A row in scope takes the new value when it already follows this row for that field, or when the
 * field is empty and nobody has edited it there. So typing updates the rows filled from the first
 * keystroke, a row the user edited keeps its own value, and a saved or suggested value is never
 * replaced.
 *
 * Clearing a field clears it on its followers too, except the property: clearing one row's
 * property is how a band is kept out of the load, so its followers keep theirs.
 *
 * A property is only carried to a row whose depth is valid, or will follow this row's depth, so an
 * edit never leaves another row blocking Continue.
 */
function followEdit(
  mappings: ColumnMapping[],
  owners: FieldOwners,
  columnName: string,
  field: FollowField,
  apply: (m: ColumnMapping) => ColumnMapping,
  facts: Record<string, NameFacts>,
): { mappings: ColumnMapping[]; owners: FieldOwners } {
  const before = mappings.find(m => m.columnName === columnName);
  if (!before) return { mappings, owners };
  const source = apply(before);
  const cleared = isEmptyField(source, field);
  const nextOwners: FieldOwners = { ...owners, [columnName]: { ...owners[columnName], [field]: columnName } };

  const nextMappings = mappings.map(target => {
    if (target.columnName === columnName) return source;
    if (target.isReadOnly || !followsInScope(field, source, target, facts)) return target;
    const owner = owners[target.columnName]?.[field];
    const follows = owner === columnName;

    if (cleared) {
      if (!follows) return target;
      if (field === 'concept') {
        nextOwners[target.columnName] = { ...nextOwners[target.columnName], [field]: target.columnName };
        return target;
      }
      return copyField(target, source, field);
    }

    if (!follows && (owner !== undefined || !isEmptyField(target, field))) return target;
    const next = copyField(target, source, field);
    if (field === 'concept' && !isValidDepthPair(next.minDepth, next.maxDepth) && !isDepthShared(source, target, facts)) {
      return target;
    }
    nextOwners[target.columnName] = { ...nextOwners[target.columnName], [field]: columnName };
    return next;
  });

  return { mappings: nextMappings, owners: nextOwners };
}

const fromSuggestion = (s: BandSuggestion | undefined) => ({
  conceptId: s?.conceptId ?? null,
  unitId: s?.unitId ?? null,
  minDepth: s?.minDepth ?? null,
  maxDepth: s?.maxDepth ?? null,
  referencePeriodStart: s?.referencePeriodStart ?? null,
  referencePeriodStop: s?.referencePeriodStop ?? null,
  layerDescription: s?.layerDescription ?? null,
  additionalResources: [],
});

// ---------------------------------------------------------------------------
// Hook
// ---------------------------------------------------------------------------

export function useRasterMappingStep(datasetId?: string) {
  const { t } = useTranslation('admin');
  const {
    navigate,
    queryClient,
    resetChanges,
    showLoadingPanel,
    setShowLoadingPanel,
    createProcedure,
    createMapping,
    updateDatasetFileMapping,
    createJob,
    setIsImportingState,
    setActiveJobIds,
    datasetName,
    datasetGisDataType,
    files,
    isLoadingFiles,
    datasetFileMappings,
    loadedFileIds,
    isLoadingDatasetFileMappings,
    isImporting,
    allFilesStaged,
    existingMappings,
    isLoadingExistingMappings,
    expandedRows,
    toggleRow,
    handlePrevious,
    saveAndContinueLater,
  } = useDatasetIngestionState(datasetId);

  // One raster file gets its own mapping (each keyed by band number, not by column name), so
  // there's one DataMappingResponse per file rather than a single mapping for the whole dataset.
  // dataset-file-mapping links each file to its mapping id; cross-reference the two to find the
  // data_mapping that belongs to a given file.
  const dataMappingById = useMemo(() => {
    const map: Record<string, DataMappingObject> = {};
    for (const dm of existingMappings ?? []) map[dm.id] = dm.data_mapping;
    return map;
  }, [existingMappings]);

  const dataMappingByFileId = useMemo(() => {
    if (isLoadingFiles || isLoadingExistingMappings || isLoadingDatasetFileMappings) return {};
    const map: Record<string, DataMappingObject> = {};
    for (const dfm of datasetFileMappings ?? []) {
      const dataMapping = dataMappingById[dfm.mappingId];
      if (dataMapping) map[dfm.fileID] = dataMapping;
    }
    return map;
  }, [datasetFileMappings, dataMappingById, isLoadingFiles, isLoadingExistingMappings, isLoadingDatasetFileMappings]);

  const columns = useMemo(() => buildColumns(files ?? []), [files]);

  const { soilPropertyOptions, isLoadingSoilProperties, unitOptionsByConcept, selectableProperties } = useSoilPropertyOptions();

  // What each raster File's name says: its series, depth and reference period.
  const nameFactsByFileId = useMemo(
    (): Record<string, NameFacts> => Object.fromEntries((files ?? []).filter(isRasterFile).map(f => [f.id, nameFacts(f)])),
    [files],
  );

  // Values for the rows with nothing saved, from the File names and the Dataset's other Band Mappings
  const suggestions = useMemo(
    () =>
      suggestBandMappings({
        rows: columns,
        files: files ?? [],
        savedByFileId: dataMappingByFileId,
        readOnlyFileIds: loadedFileIds,
        properties: selectableProperties,
      }),
    [columns, files, dataMappingByFileId, loadedFileIds, selectableProperties],
  );

  // The procedures of saved mappings, and of suggestions copied from another File, so their details
  // show and saving reuses the procedure instead of creating one.
  const proceduresInMapping = useMemo(() => {
    const result: { columnName: string; procedureId: string }[] = [];
    for (const { columnName, fileId, bandKey } of columns) {
      const entry = dataMappingByFileId[fileId]?.[String(bandKey)];
      const procedureId = entry && typeof entry !== 'string' ? entry.procedure_id : suggestions[columnName]?.procedureId;
      if (procedureId) result.push({ columnName, procedureId });
    }
    return result;
  }, [columns, dataMappingByFileId, suggestions]);

  const { procedureByColumn, isLoadingProcedures } = useProcedureByColumn(proceduresInMapping);

  const { data: vocabularyItems, isLoading: isLoadingVocabulary } = useApiQuery<VocabularyItem[]>({
    endpoint: '/vocabulary',
    method: 'GET',
    queryKey: ['vocabulary'],
    enabled: true,
  });

  const isLoading =
    isLoadingFiles ||
    isLoadingSoilProperties ||
    isLoadingVocabulary ||
    isLoadingExistingMappings ||
    isLoadingProcedures ||
    isLoadingDatasetFileMappings;

  // The rows, with who set each field that follows edits (see followEdit), kept in one state so an
  // edit updates both at once.
  const [{ mappings: columnMappings }, setTable] = useState<{ mappings: ColumnMapping[]; owners: FieldOwners }>({
    mappings: [],
    owners: {},
  });

  // Initialise the mapping table from the raster bands detected on the uploaded file(s),
  // hydrating each row with any previously saved mapping (looked up per file/band via
  // dataMappingByFileId) and procedure details. A row of a File with nothing saved starts from its
  // suggestion, if it has one.
  useEffect(() => {
    if (!files) return;

    const mappings = columns.map(({ columnName, fileId, bandKey }): ColumnMapping => {
      const isGeometryDetectedField = false;
      const isReadOnly = loadedFileIds.has(fileId);
      const existing = dataMappingByFileId[fileId]?.[String(bandKey)];
      if (!existing) {
        const proc = procedureByColumn[columnName];
        return {
          columnName,
          fileId,
          bandKey,
          ...fromSuggestion(suggestions[columnName]),
          details: proc ? { laboratoryMethod: proc.laboratory_method ?? null } : { ...EMPTY_DETAILS },
          isGeometryDetectedField,
          isReadOnly,
        };
      }
      if (typeof existing === 'string') {
        return {
          columnName,
          fileId,
          bandKey,
          conceptId: existing,
          unitId: null,
          minDepth: null,
          maxDepth: null,
          referencePeriodStart: null,
          referencePeriodStop: null,
          layerDescription: null,
          additionalResources: [],
          details: { ...EMPTY_DETAILS },
          isGeometryDetectedField,
          isReadOnly,
        };
      }
      const proc = procedureByColumn[columnName];
      const details: RowDetails = proc ? { laboratoryMethod: proc.laboratory_method ?? null } : { ...EMPTY_DETAILS };

      return {
        columnName,
        fileId,
        bandKey,
        conceptId: existing.property_id,
        unitId: existing.conversion_id ?? null,
        minDepth: existing.min_depth != null ? String(existing.min_depth) : null,
        maxDepth: existing.max_depth != null ? String(existing.max_depth) : null,
        referencePeriodStart: existing.reference_period_start ?? null,
        referencePeriodStop: existing.reference_period_stop ?? null,
        layerDescription: existing.layer_description ?? null,
        additionalResources: existing.additional_resources ?? [],
        details,
        isGeometryDetectedField,
        isReadOnly,
      };
    });
    setTable({ mappings, owners: {} });
  }, [files, columns, procedureByColumn, dataMappingByFileId, loadedFileIds, suggestions]);

  // Applies an edit to one row and carries it to the rows that follow it.
  const editRow = useCallback(
    (columnName: string, field: FollowField, apply: (m: ColumnMapping) => ColumnMapping) =>
      setTable(prev => followEdit(prev.mappings, prev.owners, columnName, field, apply, nameFactsByFileId)),
    [nameFactsByFileId],
  );

  const detailOptions = useMemo((): DetailOptionMap => {
    const base: DetailOptionMap = {
      laboratoryMethod: [],
    };

    for (const item of vocabularyItems ?? []) {
      const key = VOCAB_CATEGORY_TO_KEY[item.category];
      if (key) base[key] = [...base[key], { code: item.name, name: item.name }];
    }

    return base;
  }, [vocabularyItems]);

  // Per-row concept options: every row offers the same list of soil properties.
  const conceptOptionsByColumn = useMemo((): Record<string, MenuOption[]> => {
    return Object.fromEntries(columnMappings.map(m => [m.columnName, soilPropertyOptions]));
  }, [columnMappings, soilPropertyOptions]);

  const { mappedCount, unmappedCount } = useMemo(() => {
    const mapped = columnMappings.filter(m => m.conceptId !== null).length;
    return { mappedCount: mapped, unmappedCount: columnMappings.length - mapped };
  }, [columnMappings]);

  // Keyed per row and per field so the offending input is the one that turns red: a row giving a
  // min but no max has only its max flagged. Unmapped rows are skipped — their depths are never
  // written to the Band Mapping.
  const depthErrors = useMemo((): Record<string, { min: boolean; max: boolean }> => {
    return Object.fromEntries(
      columnMappings.map(m => {
        if (m.conceptId === null) return [m.columnName, { min: false, max: false }];
        const { min, max } = getDepthErrors(m.minDepth, m.maxDepth);
        return [m.columnName, { min: min !== null, max: max !== null }];
      }),
    );
  }, [columnMappings]);

  const hasInvalidDepth = useMemo(() => Object.values(depthErrors).some(({ min, max }) => min || max), [depthErrors]);

  // Keyed per row and per field for the same reason depthErrors is, and skipping unmapped rows
  // for the same reason: their details are never written to the Band Mapping.
  const referencePeriodErrors = useMemo((): Record<string, { start: boolean; stop: boolean }> => {
    return Object.fromEntries(
      columnMappings.map(m => [
        m.columnName,
        m.conceptId === null
          ? { start: false, stop: false }
          : { start: hasReferencePeriodError(m.referencePeriodStart), stop: hasReferencePeriodError(m.referencePeriodStop) },
      ]),
    );
  }, [columnMappings]);

  const hasInvalidReferencePeriod = useMemo(
    () => Object.values(referencePeriodErrors).some(({ start, stop }) => start || stop),
    [referencePeriodErrors],
  );

  const referencePeriodValidationMessage = useMemo(
    (): { message: string; type: 'error' } | null =>
      hasInvalidReferencePeriod ? { message: t('datasets.mappings.reference_period_invalid'), type: 'error' } : null,
    [hasInvalidReferencePeriod, t],
  );

  // One message for the whole table, so with several rows wrong it reports the most fundamental
  // problem present rather than whichever row happens to come first.
  const depthValidationMessage = useMemo((): { message: string; type: 'error' } | null => {
    const errors = new Set<DepthErrorType>();
    for (const m of columnMappings) {
      if (m.conceptId === null) continue;
      const { min, max } = getDepthErrors(m.minDepth, m.maxDepth);
      if (min !== null) errors.add(min);
      if (max !== null) errors.add(max);
    }

    const worstError = DEPTH_ERROR_PRIORITY.find(error => errors.has(error));
    return worstError ? { message: t(DEPTH_ERROR_MESSAGE_KEYS[worstError]), type: 'error' } : null;
  }, [columnMappings, t]);

  const isContinueEnabled = useMemo(
    () => mappedCount > 0 && !hasInvalidDepth && !hasInvalidReferencePeriod,
    [mappedCount, hasInvalidDepth, hasInvalidReferencePeriod],
  );

  // Disabled while loading: columnMappings is empty until the initial fetches
  // resolve, so saving early would persist an empty mapping over any saved data.
  const isSaveEnabled = useMemo(() => !isLoading, [isLoading]);

  const handleConceptChange = useCallback(
    (columnName: string, value: string) => {
      const conceptId = value || null;
      // Clear the unit whenever the concept is removed
      editRow(columnName, 'concept', m => ({ ...m, conceptId, unitId: conceptId === null ? null : m.unitId }));
    },
    [editRow],
  );

  const handleUnitChange = useCallback(
    (columnName: string, value: string) => editRow(columnName, 'concept', m => ({ ...m, unitId: value || null })),
    [editRow],
  );

  const handleMinDepthChange = useCallback(
    (columnName: string, value: string) => editRow(columnName, 'minDepth', m => ({ ...m, minDepth: value || null })),
    [editRow],
  );

  const handleMaxDepthChange = useCallback(
    (columnName: string, value: string) => editRow(columnName, 'maxDepth', m => ({ ...m, maxDepth: value || null })),
    [editRow],
  );

  const handleDetailChange = useCallback(
    (columnName: string, field: keyof RowDetails, value: string) =>
      editRow(columnName, field, m => ({ ...m, details: { ...m.details, [field]: value || null } })),
    [editRow],
  );

  const handleReferencePeriodStartChange = useCallback(
    (columnName: string, value: string) =>
      editRow(columnName, 'referencePeriodStart', m => ({ ...m, referencePeriodStart: value || null })),
    [editRow],
  );

  const handleReferencePeriodStopChange = useCallback(
    (columnName: string, value: string) => editRow(columnName, 'referencePeriodStop', m => ({ ...m, referencePeriodStop: value || null })),
    [editRow],
  );

  const handleLayerDescriptionChange = useCallback(
    (columnName: string, value: string) => editRow(columnName, 'layerDescription', m => ({ ...m, layerDescription: value || null })),
    [editRow],
  );

  const handleAdditionalResourcesChange = useCallback(
    (columnName: string, value: { file_id: string }[]) =>
      setTable(prev => ({
        ...prev,
        mappings: prev.mappings.map(m => (m.columnName === columnName ? { ...m, additionalResources: value } : m)),
      })),
    [],
  );

  const save = useCallback(async () => {
    // A loaded File keeps the mapping it was loaded with: the backend refuses changing it.
    const editableMappings = columnMappings.filter(m => !m.isReadOnly);
    const procedureIds = await createMappingProcedures(editableMappings, procedureByColumn, createProcedure);
    const requestsByFile = buildDataMappingRequestsByFile(editableMappings, procedureIds);

    // One mapping per file — each keyed by band number — linked to that file via dataset-file-mapping.
    await Promise.all(
      Object.entries(requestsByFile).map(async ([fileId, request]) => {
        const mappingResponse = await createMapping(request);
        const dfm = datasetFileMappings?.find(d => d.fileID === fileId);
        if (datasetId && dfm) {
          await updateDatasetFileMapping({ datasetId, datasetFileMappingId: dfm.id, mappingId: mappingResponse.id });
        }
      }),
    );

    resetChanges();

    await Promise.all([
      queryClient.invalidateQueries({ queryKey: ['datasets', datasetId, 'mappings'] }),
      queryClient.invalidateQueries({ queryKey: ['datasets', datasetId, 'dataset-file-mapping'] }),
    ]);
  }, [
    columnMappings,
    procedureByColumn,
    createProcedure,
    createMapping,
    updateDatasetFileMapping,
    datasetId,
    datasetFileMappings,
    queryClient,
    resetChanges,
  ]);

  const handleSaveAndContinueLater = useCallback(() => saveAndContinueLater(save), [saveAndContinueLater, save]);

  const handleContinue = useCallback(async () => {
    const changed = isMappingChanged(columnMappings, dataMappingByFileId, procedureByColumn);
    const isRaster = datasetGisDataType === GISDataType.RASTER;

    // Always reconcile mappingId/data_mapping the same way handleSaveAndContinueLater does —
    // an unmapped file must still end up pointed at an empty mapping (see save()'s seeding
    // logic), even on the "nothing changed" path below. "Changed" only decides whether it's
    // worth kicking off a new raster-load job.
    setIsImportingState(true);
    // Raster loading happens as a background job, so tell the user it has started right away
    // instead of showing the "mapping fields" spinner for the whole save + job duration.
    if (isRaster) setShowLoadingPanel(true);
    try {
      await save();

      // Only Files not yet loaded go through a Raster Load, so with none of them there is no load
      // to start, and the "loading started" panel would be misleading.
      const hasPendingFile = (files ?? []).some(f => isRasterFile(f) && !loadedFileIds.has(f.id));
      if (!hasPendingFile || (!changed && allFilesStaged)) {
        setIsImportingState(false);
        setShowLoadingPanel(false);
        navigate(isRaster ? ADMIN_PATHS.DATASETS : `${ADMIN_PATHS.DATASETS}/edit/${datasetId}/preview`);
        return;
      }

      // Unlike the vector flow's file-to-db job, raster-load is scoped to the whole dataset
      // (not per file), so we fire a single job and track it as the sole active job id.
      const job = await createJob({ type: 'raster-load', dataset_id: datasetId });
      setActiveJobIds([job.id]);
    } catch {
      // The request already showed the error. Back to the step, or it stays on the loading panel for
      // good: only the job finishing clears the importing state.
      setIsImportingState(false);
      setShowLoadingPanel(false);
    }
  }, [
    columnMappings,
    dataMappingByFileId,
    procedureByColumn,
    allFilesStaged,
    files,
    loadedFileIds,
    save,
    navigate,
    datasetId,
    createJob,
    datasetGisDataType,
    setShowLoadingPanel,
    setIsImportingState,
    setActiveJobIds,
  ]);

  return {
    isLoading,
    datasetName,
    datasetGisDataType,
    isImporting,
    showLoadingPanel,
    isSaveEnabled,
    isContinueEnabled,
    columnMappings,
    conceptOptionsByColumn,
    unitOptionsByConcept,
    detailOptions,
    mappedCount,
    unmappedCount,
    depthErrors,
    depthValidationMessage,
    referencePeriodErrors,
    referencePeriodValidationMessage,
    expandedRows,
    toggleRow,
    handleConceptChange,
    handleUnitChange,
    handleMinDepthChange,
    handleMaxDepthChange,
    handleDetailChange,
    handleReferencePeriodStartChange,
    handleReferencePeriodStopChange,
    handleLayerDescriptionChange,
    handleAdditionalResourcesChange,
    handlePrevious,
    handleSaveAndContinueLater,
    handleContinue,
  };
}
