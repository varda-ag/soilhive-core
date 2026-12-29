import { useState, useMemo, useCallback, useEffect } from 'react';
import { useTranslation } from 'react-i18next';
import { useApiQuery } from './useApiQuery';
import { ADMIN_PATHS } from '../configuration/admin';
import { useDatasetIngestionState } from './useDatasetIngestionState';
import { useProcedureByColumn } from './useProcedureByColumn';
import { useSoilPropertyOptions } from './useSoilPropertyOptions';
import { allInBatches } from '../utilities/inBatches';
import { GISDataType } from 'types/backend';
import type {
  FileDescriptorMetadata,
  RasterFileDescriptorMetadata,
  VectorFileDescriptorMetadata,
  VocabularyItem,
  PropertyMapping,
  DataMappingRequest,
  ProcedurePayload,
  ProcedureResponse,
} from 'types/backend';
import type { MenuOption } from 'components/UI/types';

const isRasterMetadata = (metadata?: FileDescriptorMetadata): metadata is RasterFileDescriptorMetadata =>
  !!metadata && !!metadata.is_raster;

const isVectorMetadata = (metadata?: FileDescriptorMetadata): metadata is VectorFileDescriptorMetadata =>
  !!metadata && !isRasterMetadata(metadata);

export interface RowDetails {
  samplePretreatment: string | null;
  technique: string | null;
  laboratoryMethod: string | null;
  extractantConcentration: string | null;
  extractionRatio: string | null;
  extractionBase: string | null;
  measurementProcedure: string | null;
  limitOfDetection: string | null;
}

export interface ColumnMapping {
  columnName: string;
  conceptId: string | null;
  unitId: string | null;
  details: RowDetails;
  isGeometryDetectedField: boolean;
}

export type DetailOptionMap = Record<keyof RowDetails, MenuOption[]>;

const METADATA_FIELD_OPTIONS: MenuOption[] = [
  { code: 'geometry', name: 'Geometry' },
  { code: 'latitude', name: 'Latitude' },
  { code: 'longitude', name: 'Longitude' },
  { code: 'sampling_date', name: 'Sampling date' },
  { code: 'depth', name: 'Depth' },
  { code: 'min_depth', name: 'Min depth' },
  { code: 'max_depth', name: 'Max depth' },
  { code: 'horizon', name: 'Horizon' },
  { code: 'license', name: 'License' },
];

// Exported so consumers can check whether a concept code is a metadata field
// without re-deriving it from METADATA_FIELD_OPTIONS.
export const METADATA_FIELD_CODES = new Set(METADATA_FIELD_OPTIONS.map(o => o.code));

const VOCAB_CATEGORY_TO_KEY: Record<string, keyof RowDetails> = {
  sample_pretreatment: 'samplePretreatment',
  laboratory_method: 'laboratoryMethod',
  extractant_concentration: 'extractantConcentration',
  extraction_ratio: 'extractionRatio',
  extraction_base: 'extractionBase',
  measurement_procedure: 'measurementProcedure',
  limit_of_detection: 'limitOfDetection',
};

const EMPTY_DETAILS: RowDetails = {
  samplePretreatment: null,
  technique: null,
  laboratoryMethod: null,
  extractantConcentration: null,
  extractionRatio: null,
  extractionBase: null,
  measurementProcedure: null,
  limitOfDetection: null,
};

function toProcedurePayload(details: RowDetails): ProcedurePayload {
  return {
    sample_pretreatment: details.samplePretreatment ?? undefined,
    technique: details.technique ?? undefined,
    laboratory_method: details.laboratoryMethod ?? undefined,
    extractant_concentration: details.extractantConcentration ?? undefined,
    extraction_ratio: details.extractionRatio ?? undefined,
    extraction_base: details.extractionBase ?? undefined,
    measurement_procedure: details.measurementProcedure ?? undefined,
    limit_of_detection: details.limitOfDetection ?? undefined,
  };
}

function procedurePayloadMatches(details: RowDetails, proc: ProcedureResponse): boolean {
  const n = (v: string | null | undefined) => v ?? null;
  return (
    n(details.samplePretreatment) === n(proc.sample_pretreatment) &&
    n(details.technique) === n(proc.technique) &&
    n(details.laboratoryMethod) === n(proc.laboratory_method) &&
    n(details.extractantConcentration) === n(proc.extractant_concentration) &&
    n(details.extractionRatio) === n(proc.extraction_ratio) &&
    n(details.extractionBase) === n(proc.extraction_base) &&
    n(details.measurementProcedure) === n(proc.measurement_procedure) &&
    n(details.limitOfDetection) === n(proc.limit_of_detection)
  );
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

// Builds the mapping payload. For metadata fields, this is just the concept id. For soil properties, it's an object that may include the concept id, unit conversion id, and procedure id.
function buildDataMappingRequest(mappings: ColumnMapping[], procedureIds: Record<string, string>): DataMappingRequest {
  const request: DataMappingRequest = {};
  for (const m of mappings) {
    if (!m.conceptId) continue;
    if (METADATA_FIELD_CODES.has(m.conceptId)) {
      request[m.columnName] = m.conceptId;
    } else {
      const pm: PropertyMapping = { property_id: m.conceptId };
      if (m.unitId) pm.conversion_id = m.unitId;
      if (procedureIds[m.columnName]) pm.procedure_id = procedureIds[m.columnName];
      request[m.columnName] = pm;
    }
  }
  return request;
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function isMappingChanged(
  columnMappings: ColumnMapping[],
  existingDataMapping: DataMappingRequest | undefined,
  procedureByColumn: Record<string, ProcedureResponse>,
): boolean {
  if (!existingDataMapping) return true;

  for (const m of columnMappings) {
    const existing = existingDataMapping[m.columnName];

    if (m.conceptId === null) {
      if (existing !== undefined) return true;
      continue;
    }

    if (existing === undefined) return true;

    if (METADATA_FIELD_CODES.has(m.conceptId)) {
      if (existing !== m.conceptId) return true;
    } else {
      if (typeof existing === 'string') return true;
      if (existing.property_id !== m.conceptId) return true;
      if ((existing.conversion_id ?? null) !== m.unitId) return true;
      const proc = procedureByColumn[m.columnName];
      if (proc) {
        if (!procedurePayloadMatches(m.details, proc)) return true;
      } else {
        if (Object.values(m.details).some(v => v !== null)) return true;
      }
    }
  }

  return false;
}

// Whether a File's saved mapping maps its columns as the request does. The records marked for removal in the
// preview are kept with it, as `drop_records`: they are no column
function hasSameColumns(saved: DataMappingRequest | undefined, request: DataMappingRequest): boolean {
  if (!saved) return false;
  const columnNames = Object.keys(saved).filter(key => key !== 'drop_records');
  if (columnNames.length !== Object.keys(request).length) return false;
  return columnNames.every(columnName => {
    const before = saved[columnName];
    const after = request[columnName];
    if (typeof before === 'string' || typeof after === 'string' || !after) return before === after;
    return (['property_id', 'conversion_id', 'procedure_id'] as const).every(key => (before[key] ?? null) === (after[key] ?? null));
  });
}

// ---------------------------------------------------------------------------
// Hook
// ---------------------------------------------------------------------------

export function useMappingsStep(datasetId?: string) {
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
    jobErrors,
    setJobErrors,
    datasetName,
    datasetGisDataType,
    files,
    isLoadingFiles,
    pendingFileMappings,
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

  const mergedMappings = useMemo(() => {
    if (isLoadingFiles || isLoadingExistingMappings) {
      return [];
    }
    if (!files) return existingMappings ?? [];
    // Merge detected mappings from all files with any existing mappings from the server.
    // Deep-clone to avoid mutating the React Query cache.
    const firstMapping = existingMappings && existingMappings.length > 0 ? structuredClone(existingMappings[0].data_mapping) : {};
    for (const file of files) {
      const detectedMapping = (isVectorMetadata(file.metadata) ? file.metadata.detected_mapping : undefined) ?? {};
      for (const [columnName, obj] of Object.entries(detectedMapping)) {
        if (!(columnName in firstMapping)) firstMapping[columnName] = obj;
      }
    }
    return [{ ...existingMappings?.[0], data_mapping: firstMapping }];
  }, [existingMappings, files, isLoadingExistingMappings, isLoadingFiles]);

  // Extract procedures from existing (loaded from the server) mappings, so we can fetch them and pre-populate the details fields.
  const proceduresInMapping = useMemo(() => {
    const dataMapping = mergedMappings?.[0]?.data_mapping ?? {};
    return Object.entries(dataMapping)
      .filter((entry): entry is [string, PropertyMapping] => typeof entry[1] !== 'string') // exlude metadata fields (they are string)
      .filter(([, v]) => !!v.procedure_id) // exlude mappings that don't have an associated procedure
      .map(([columnName, v]) => ({ columnName, procedureId: v.procedure_id! }));
  }, [mergedMappings]);

  const { procedureByColumn, isLoadingProcedures } = useProcedureByColumn(proceduresInMapping);

  const { soilPropertyOptions, unitOptionsByConcept, isLoadingSoilProperties } = useSoilPropertyOptions();

  const { data: vocabularyItems, isLoading: isLoadingVocabulary } = useApiQuery<VocabularyItem[]>({
    endpoint: '/vocabulary',
    method: 'GET',
    queryKey: ['vocabulary'],
    enabled: true,
  });

  const { data: techniques, isLoading: isLoadingTechniques } = useApiQuery<string[]>({
    endpoint: '/procedures/techniques',
    method: 'GET',
    queryKey: ['procedures', 'techniques'],
    enabled: true,
  });

  const isLoading =
    isLoadingFiles ||
    isLoadingSoilProperties ||
    isLoadingVocabulary ||
    isLoadingTechniques ||
    isLoadingExistingMappings ||
    isLoadingProcedures ||
    isLoadingDatasetFileMappings;

  const geometryDetected = useMemo(() => {
    if (!files || files.length === 0) return undefined;
    return isVectorMetadata(files[0].metadata) && files[0].metadata.geometry_detected === true;
  }, [files]);

  const [columnMappings, setColumnMappings] = useState<ColumnMapping[]>([]);

  // Initialise the column mapping table from the uploaded file columns, hydrating each row
  // with any previously saved mapping and procedure details.
  useEffect(() => {
    if (!files) return;
    const columnNames = [...new Set(files.flatMap(f => (isVectorMetadata(f.metadata) ? f.metadata.field_names : undefined) ?? []))];
    const existingDataMapping = mergedMappings?.[0]?.data_mapping ?? {};

    // Invert detected_fields ({ conceptCode → columnName }) into { columnName → conceptCode }
    // so we can look up the suggested concept for any unmapped column.
    const firstFileMetadata = files[0]?.metadata;
    const detectedFields = (isVectorMetadata(firstFileMetadata) ? firstFileMetadata.detected_fields : undefined) ?? {};
    const detectedConceptByColumn: Record<string, string> = {};
    for (const [conceptCode, columnName] of Object.entries(detectedFields)) {
      if (columnName) detectedConceptByColumn[columnName] = conceptCode;
    }

    setColumnMappings(
      columnNames.map(columnName => {
        const isGeometryDetectedField =
          isVectorMetadata(firstFileMetadata) &&
          firstFileMetadata.geometry_detected === true &&
          ['geometry', 'latitude', 'longitude'].includes(detectedConceptByColumn[columnName] ?? '');
        const existing = existingDataMapping[columnName];
        if (!existing) {
          return {
            columnName,
            conceptId: detectedConceptByColumn[columnName] ?? null,
            unitId: null,
            details: { ...EMPTY_DETAILS },
            isGeometryDetectedField,
          };
        }
        if (typeof existing === 'string') {
          return { columnName, conceptId: existing, unitId: null, details: { ...EMPTY_DETAILS }, isGeometryDetectedField };
        }
        const proc = procedureByColumn[columnName];
        const details: RowDetails = proc
          ? {
              samplePretreatment: proc.sample_pretreatment ?? null,
              technique: proc.technique ?? null,
              laboratoryMethod: proc.laboratory_method ?? null,
              extractantConcentration: proc.extractant_concentration ?? null,
              extractionRatio: proc.extraction_ratio ?? null,
              extractionBase: proc.extraction_base ?? null,
              measurementProcedure: proc.measurement_procedure ?? null,
              limitOfDetection: proc.limit_of_detection ?? null,
            }
          : { ...EMPTY_DETAILS };

        return { columnName, conceptId: existing.property_id, unitId: existing.conversion_id ?? null, details, isGeometryDetectedField };
      }),
    );
  }, [files, procedureByColumn, mergedMappings]);

  const detailOptions = useMemo((): DetailOptionMap => {
    const base: DetailOptionMap = {
      samplePretreatment: [],
      technique: [],
      laboratoryMethod: [],
      extractantConcentration: [],
      extractionRatio: [],
      extractionBase: [],
      measurementProcedure: [],
      limitOfDetection: [],
    };

    for (const item of vocabularyItems ?? []) {
      const key = VOCAB_CATEGORY_TO_KEY[item.category];
      if (key) base[key] = [...base[key], { code: item.name, name: item.name }];
    }

    base.technique = (techniques ?? []).map(t => ({
      code: t,
      name: t.charAt(0).toUpperCase() + t.slice(1),
    }));

    return base;
  }, [vocabularyItems, techniques]);

  // Per-row concept options: metadata fields first (excluding those already selected by other rows),
  // then all soil properties. A row always sees its own current metadata selection so the user
  // can change or clear it. Geometry and Lat/Lon are mutually exclusive groups: picking one hides
  // the other group across all rows.
  const conceptOptionsByColumn = useMemo((): Record<string, MenuOption[]> => {
    const usedMetadataCodes = new Set(
      columnMappings.filter(m => m.conceptId && METADATA_FIELD_CODES.has(m.conceptId)).map(m => m.conceptId!),
    );

    const geometryCodesToHide = new Set<string>();
    if (geometryDetected === true) {
      geometryCodesToHide.add('latitude');
      geometryCodesToHide.add('longitude');
      geometryCodesToHide.add('geometry');
    }

    return Object.fromEntries(
      columnMappings.map(m => {
        const availableMetadata = METADATA_FIELD_OPTIONS.filter(o => {
          if (m.conceptId === o.code) return true; // keep own selection
          if (usedMetadataCodes.has(o.code)) return false; // already used elsewhere
          if (geometryCodesToHide.has(o.code)) return false; // excluded by geo-rule
          return true;
        });
        return [m.columnName, [...availableMetadata, ...soilPropertyOptions]];
      }),
    );
  }, [columnMappings, geometryDetected, soilPropertyOptions]);

  const { mappedCount, unmappedCount, soilPropertyMappedCount } = useMemo(() => {
    let mapped = 0;
    let soilPropertyMapped = 0;
    for (const m of columnMappings) {
      if (m.conceptId !== null) {
        mapped++;
        if (!METADATA_FIELD_CODES.has(m.conceptId)) soilPropertyMapped++;
      }
    }
    return { mappedCount: mapped, unmappedCount: columnMappings.length - mapped, soilPropertyMappedCount: soilPropertyMapped };
  }, [columnMappings]);

  const geometryMessage = useMemo((): { message: string; type: 'info' | 'warning' } | null => {
    if (geometryDetected === undefined) return null;
    if (geometryDetected === true) return { message: t('datasets.mappings.geometry_detected'), type: 'info' };
    const hasGeometry = columnMappings.some(m => m.conceptId === 'geometry');
    const hasLatLon = columnMappings.some(m => m.conceptId === 'latitude') && columnMappings.some(m => m.conceptId === 'longitude');
    const hasEitherLatLon = columnMappings.some(m => m.conceptId === 'latitude') || columnMappings.some(m => m.conceptId === 'longitude');
    if (hasGeometry && hasEitherLatLon) return { message: t('datasets.mappings.geometry_conflict'), type: 'warning' };
    if (hasGeometry || hasLatLon) return null;
    return { message: t('datasets.mappings.geometry_not_detected'), type: 'warning' };
  }, [geometryDetected, columnMappings, t]);

  const depthConflictMessage = useMemo((): { message: string; type: 'warning' } | null => {
    const hasDepth = columnMappings.some(m => m.conceptId === 'depth');
    const hasMinDepth = columnMappings.some(m => m.conceptId === 'min_depth');
    const hasMaxDepth = columnMappings.some(m => m.conceptId === 'max_depth');
    const hasRangeDepth = hasMinDepth || hasMaxDepth;
    const rangeDepthMissing = hasMinDepth !== hasMaxDepth;
    if (hasDepth && hasRangeDepth) return { message: t('datasets.mappings.depth_conflict'), type: 'warning' };
    if (rangeDepthMissing) return { message: t('datasets.mappings.range_depth_missing'), type: 'warning' };
    return null;
  }, [columnMappings, t]);

  // columnMappings is only populated once files/mappings/etc. finish loading, so
  // saving while isLoading is true would persist an empty mapping ({}) and
  // clobber any previously saved data.
  const isSaveEnabled = useMemo(
    () => !isLoading && geometryDetected !== undefined && geometryMessage?.type !== 'warning' && depthConflictMessage === null,
    [isLoading, geometryDetected, geometryMessage, depthConflictMessage],
  );

  const isContinueEnabled = useMemo(() => soilPropertyMappedCount > 0 && isSaveEnabled, [soilPropertyMappedCount, isSaveEnabled]);

  // An error that names a column shows on its row; any other above the table
  const { jobErrorsByColumn, bannerJobErrors } = useMemo(() => {
    const byColumn: Record<string, string[]> = {};
    const banner: { type: 'error'; message: string }[] = [];
    for (const { message, column } of jobErrors) {
      if (column && columnMappings.some(m => m.columnName === column)) {
        byColumn[column] = [...(byColumn[column] ?? []), message];
      } else {
        banner.push({ type: 'error', message });
      }
    }
    return { jobErrorsByColumn: byColumn, bannerJobErrors: banner };
  }, [jobErrors, columnMappings]);

  const handleConceptChange = useCallback(
    (columnName: string, value: string) => {
      const conceptId = value || null;
      const isStructural = conceptId !== null && METADATA_FIELD_CODES.has(conceptId);
      // The row's error was about the mapping it had
      setJobErrors(prev => prev.filter(e => e.column !== columnName));

      setColumnMappings(prev =>
        prev.map(m => {
          if (m.columnName !== columnName) return m;
          // Clear the unit whenever the concept is removed
          const unitId = conceptId === null ? null : m.unitId;
          // Clear detail fields when switching to a structural field — they don't apply
          const details = isStructural ? { ...EMPTY_DETAILS } : m.details;
          return { ...m, conceptId, unitId, details };
        }),
      );
    },
    [setJobErrors],
  );

  const handleUnitChange = useCallback((columnName: string, value: string) => {
    setColumnMappings(prev => prev.map(m => (m.columnName === columnName ? { ...m, unitId: value || null } : m)));
  }, []);

  const handleDetailChange = useCallback((columnName: string, field: keyof RowDetails, value: string) => {
    setColumnMappings(prev =>
      prev.map(m => (m.columnName === columnName ? { ...m, details: { ...m.details, [field]: value || null } } : m)),
    );
  }, []);

  const save = useCallback(async () => {
    const procedureIds = await createMappingProcedures(columnMappings, procedureByColumn, createProcedure);
    const request = buildDataMappingRequest(columnMappings, procedureIds);
    // A File already mapped this way keeps its own mapping, with the records marked for removal in the preview.
    const changedFileMappings = pendingFileMappings.filter(
      dfm => !hasSameColumns(existingMappings?.find(({ id }) => id === dfm.mappingId)?.data_mapping, request),
    );
    if (pendingFileMappings.length > 0 && changedFileMappings.length === 0) {
      resetChanges();
      return;
    }
    const mappingResponse = await createMapping(request);
    resetChanges();

    // A loaded File keeps the mapping it was loaded with; the backend refuses changing it.
    if (datasetId && changedFileMappings.length) {
      await allInBatches(changedFileMappings, dfm =>
        updateDatasetFileMapping({ datasetId, datasetFileMappingId: dfm.id, mappingId: mappingResponse.id }),
      );
    }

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
    existingMappings,
    pendingFileMappings,
    queryClient,
    resetChanges,
  ]);

  const handleSaveAndContinueLater = useCallback(() => saveAndContinueLater(save), [saveAndContinueLater, save]);

  const handleContinue = useCallback(async () => {
    const changed = isMappingChanged(columnMappings, existingMappings?.[0]?.data_mapping, procedureByColumn);

    // With no File left to load, there is nothing to stage: the mapping governs new Files only.
    if (pendingFileMappings.length === 0 || (!changed && allFilesStaged)) {
      if (datasetGisDataType === GISDataType.RASTER) {
        setShowLoadingPanel(true);
      } else {
        navigate(`${ADMIN_PATHS.DATASETS}/edit/${datasetId}/preview`);
      }
      return;
    }

    setJobErrors([]);
    setIsImportingState(true);
    try {
      await save();
      const jobs = await allInBatches(pendingFileMappings, dfm =>
        createJob({ type: 'file-to-db', file_id: dfm.fileID, dataset_id: datasetId }),
      );
      setActiveJobIds(jobs.map(j => j.id));
    } catch {
      // The request already showed the error. Back to the step, or it stays on "Mapping fields" for good:
      // only the jobs finishing clears the importing state.
      setIsImportingState(false);
    }
  }, [
    columnMappings,
    existingMappings,
    procedureByColumn,
    allFilesStaged,
    save,
    navigate,
    datasetId,
    pendingFileMappings,
    createJob,
    datasetGisDataType,
    setShowLoadingPanel,
    setIsImportingState,
    setActiveJobIds,
    setJobErrors,
  ]);

  return {
    isLoading,
    datasetName,
    datasetGisDataType,
    isImporting,
    showLoadingPanel,
    geometryMessage,
    depthConflictMessage,
    jobErrorsByColumn,
    bannerJobErrors,
    isSaveEnabled,
    isContinueEnabled,
    columnMappings,
    conceptOptionsByColumn,
    unitOptionsByConcept,
    detailOptions,
    mappedCount,
    unmappedCount,
    expandedRows,
    toggleRow,
    handleConceptChange,
    handleUnitChange,
    handleDetailChange,
    handlePrevious,
    handleSaveAndContinueLater,
    handleContinue,
  };
}
