import { useState, useMemo, useCallback, useEffect, useRef } from 'react';
import { useNavigate } from 'react-router';
import { useQueryClient } from '@tanstack/react-query';
import { useApiQuery } from './useApiQuery';
import { useApiMutation } from './useApiMutation';
import { useCreateJobMutation } from './useJobsApi';
import type {
  CleaningReport,
  DataMappingRequestWithDrop,
  DataMappingResponse,
  DatasetFileMappingRequest,
  DatasetFileMappingResponse,
  FileDescriptor,
  SoilRecord,
} from 'types/backend';
import { CellDeleteReason, CellModifyReason, RowDeleteReason } from 'types/backend';
import { useSoilProperties } from './useSoilProperties';
import { ADMIN_PATHS } from '../configuration/admin';
import { sanitizeField } from '../utilities/dataMapping';
import useIngestionFlow from './useIngestionFlow';
import { useDataset } from './useDatasets';

export const SOIL_DATA_LIMIT = 12;

const EMPTY_SOIL_DATA_SUMMARY = {
  summary: { values_modified: 0, rows_deleted: 0, cells_deleted: 0 },
  modifications: Object.fromEntries(Object.values(CellModifyReason).map(r => [r, 0])) as Record<CellModifyReason, number>,
  row_deletions: Object.fromEntries(Object.values(RowDeleteReason).map(r => [r, 0])) as Record<RowDeleteReason, number>,
  cell_deletions: Object.fromEntries(Object.values(CellDeleteReason).map(r => [r, 0])) as Record<CellDeleteReason, number>,
  conversion_references: [],
  gis_datatype: '',
};

export function useDatasetPreview(datasetId?: string) {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { markAsChanged, resetChanges } = useIngestionFlow();

  useEffect(() => {
    markAsChanged();
  }, [markAsChanged]);

  useEffect(() => {
    return () => {
      queryClient.invalidateQueries({ queryKey: ['datasets', datasetId, 'mappings'] });
      queryClient.invalidateQueries({ queryKey: ['datasets', datasetId, 'dataset-file-mapping'] });
      queryClient.invalidateQueries({ queryKey: ['datasets', datasetId, 'files'] });
      queryClient.removeQueries({ queryKey: ['datasets', datasetId, 'mapping-soil-data'], exact: false });
    };
  }, [queryClient, datasetId]);

  const [selectedFile, setSelectedFile] = useState<string | null>(null);
  const [selectedMapping, setSelectedMapping] = useState<DatasetFileMappingResponse | null>(null);

  const [cursor, setCursor] = useState<string | undefined>(undefined);
  const [allSoilData, setAllSoilData] = useState<SoilRecord[]>([]);

  const [sort, setSort] = useState<string | undefined>(undefined);
  const [sortField, setSortField] = useState<string | undefined>(undefined);
  const [sortOrder, setSortOrder] = useState<1 | -1 | null>(null);
  const [markedForDeletion, setMarkedForDeletion] = useState<Map<string, Set<number>>>(new Map());
  const fileMappingIdRef = useRef<string | undefined>(undefined);
  const selectedFileRef = useRef<string | null>(selectedFile);

  const [availableColumns, setAvailableColumns] = useState<string[]>([]);
  const [showLoadingPanel, setShowLoadingPanel] = useState(false);

  const { data: dataset } = useDataset(datasetId);

  const { data: soilProperties, isLoading: isLoadingSoilProperties } = useSoilProperties();

  const { data: latestFiles, isFetchedAfterMount: isFilesLoaded } = useApiQuery<FileDescriptor[]>({
    endpoint: `/datasets/${datasetId}/files`,
    method: 'GET',
    queryKey: ['datasets', datasetId, 'files'],
    enabled: !!datasetId,
    disableCache: true,
  });
  // The files have just been processed: a list cached earlier still has their status from before
  const files = isFilesLoaded ? latestFiles : undefined;

  // The load takes only processed files, and doesn't say that it leaves out the others, such as one whose CRS
  // changed after it was processed. The mappings step processes them
  const isFileToProcess = !!files?.some(file => file.status === 'PENDING' || file.status === 'ONGOING');
  useEffect(() => {
    if (isFileToProcess && !showLoadingPanel) navigate(`${ADMIN_PATHS.DATASETS}/edit/${datasetId}/mappings`, { replace: true });
  }, [isFileToProcess, showLoadingPanel, navigate, datasetId]);

  const { data: allFileMappings, isLoading: isLoadingFileMapping } = useApiQuery<DatasetFileMappingResponse[]>({
    endpoint: `/datasets/${datasetId}/dataset-file-mapping`,
    method: 'GET',
    queryKey: ['datasets', datasetId, 'dataset-file-mapping'],
    enabled: !!datasetId,
  });

  // A loaded file has nothing left to preview or edit: the bulk load drops its staged records once
  // they are in. Held back until the files arrive, so the first selection is never a loaded file, and while
  // leaving for the mappings step: a file still to process has nothing to preview.
  const datasetFileMappings = useMemo(() => {
    if (!allFileMappings || !files || isFileToProcess) return undefined;
    const loaded = new Set(files.filter(file => file.status === 'LOADED').map(file => file.id));
    return allFileMappings.filter(mapping => !loaded.has(mapping.fileID));
  }, [allFileMappings, files, isFileToProcess]);

  const { data: mappings, isLoading: isLoadingMappings } = useApiQuery<DataMappingResponse[]>({
    endpoint: `/datasets/${datasetId}/mappings`,
    method: 'GET',
    queryKey: ['datasets', datasetId, 'mappings'],
    enabled: !!datasetId,
  });

  const computedMappings = useMemo(() => {
    const dataMapping = mappings?.find(mapping => mapping.id === selectedMapping?.mappingId)?.data_mapping;
    if (dataMapping) {
      const mapping: Record<string, string> = {};
      Object.keys(dataMapping).forEach(key => {
        const sanitizedKey = sanitizeField(key);
        if (typeof dataMapping[key] === 'object') {
          mapping[sanitizedKey] = dataMapping[key].property_id;
        } else {
          mapping[sanitizedKey] = dataMapping[key];
        }
      });

      return mapping;
    }
    return null;
  }, [mappings, selectedMapping]);

  const { computedPropertyNames, unitsMapping } = useMemo(() => {
    if (!soilProperties || !computedMappings) {
      return { computedPropertyNames: {} as Record<string, string>, unitsMapping: {} as Record<string, string | undefined> };
    }
    const names: Record<string, string> = {};
    const units: Record<string, string | undefined> = {};
    Object.keys(computedMappings).forEach(mappingKey => {
      const foundProperty = soilProperties.find(property => property.id === computedMappings[mappingKey]);
      names[mappingKey] = foundProperty?.property_name || computedMappings[mappingKey];
      units[mappingKey] = foundProperty?.standard_unit;
    });
    return { computedPropertyNames: names, unitsMapping: units };
  }, [computedMappings, soilProperties]);

  useEffect(() => {
    selectedFileRef.current = selectedFile;
  }, [selectedFile]);

  // Keeps the file the user picked when the list is rebuilt (a refetch of the mappings or the files),
  // falling back to the first file only when nothing is selected or the selection left the list.
  useEffect(() => {
    if (!datasetFileMappings?.length) return;
    const current = datasetFileMappings.find(mapping => mapping.fileID === selectedFileRef.current) ?? datasetFileMappings[0];
    setSelectedFile(current.fileID);
    // Compared by value: the rebuilt list holds new objects even when nothing changed.
    setSelectedMapping(prev => (prev?.id === current.id && prev?.mappingId === current.mappingId ? prev : current));
  }, [datasetFileMappings]);

  useEffect(() => {
    setCursor(undefined);
    setAllSoilData([]);
  }, [selectedMapping?.id]);

  const soilDataQueryParameters = useMemo(() => {
    const params: [string, string][] = [['limit', `${SOIL_DATA_LIMIT}`]];
    if (cursor) params.push(['cursor', cursor]);
    if (sort) params.push(['sort', sort]);
    return params;
  }, [cursor, sort]);

  const { data: soilData, isLoading: isLoadingSoilData } = useApiQuery<SoilRecord[]>({
    endpoint: `/datasets/${datasetId}/dataset-file-mapping/${selectedMapping?.id}/soil-data`,
    method: 'GET',
    queryKey: ['datasets', datasetId, 'mapping-soil-data', selectedMapping?.id, selectedMapping?.mappingId, cursor, sort],
    parameters: soilDataQueryParameters,
    enabled: !!datasetId && !!selectedMapping?.id,
    retry: 0,
  });

  const hasMore = (soilData?.length ?? 0) === SOIL_DATA_LIMIT;

  useEffect(() => {
    if (soilData?.length) {
      setAllSoilData(prev => [...prev, ...soilData]);

      const file = selectedFileRef.current;
      if (!file) return;

      setMarkedForDeletion(prev => {
        const next = new Map(prev);
        const fileSet = new Set(next.get(file) ?? []);

        soilData.forEach(record => {
          if (record.user_dropped) {
            fileSet.add(record.record_id);
          }
        });

        next.set(file, fileSet);
        return next;
      });
    }
  }, [soilData]);

  const loadMore = useCallback(() => {
    if (!soilData?.length || !hasMore) return;
    setCursor(soilData[soilData.length - 1].cursor);
  }, [soilData, hasMore]);

  const { data: soilDataStats, isLoading: isStatsLoading } = useApiQuery<CleaningReport>({
    endpoint: `/datasets/${datasetId}/dataset-file-mapping/${selectedMapping?.id}/soil-data/stats`,
    method: 'GET',
    queryKey: ['datasets', datasetId, 'mapping-soil-data', selectedMapping?.id, 'stats'],
    enabled: !!datasetId && !!selectedMapping?.id,
    retry: 0,
  });

  const soilDataSummary = useMemo(() => {
    if (!soilDataStats) {
      return EMPTY_SOIL_DATA_SUMMARY;
    }

    const modifications = Object.values(CellModifyReason).reduce<Record<CellModifyReason, number>>(
      (acc, reason) => {
        // unit_converted is counted per column
        acc[reason] = soilDataStats.modifications.filter(m => m.reason === reason).reduce((sum, m) => sum + m.count, 0);
        return acc;
      },
      {} as Record<CellModifyReason, number>,
    );

    const conversion_references = soilDataStats.modifications.flatMap(m =>
      m.reason === CellModifyReason.UNIT_CONVERTED && m.property && m.references?.length
        ? [{ column: m.property, references: m.references }]
        : [],
    );

    const row_deletions = Object.values(RowDeleteReason).reduce<Record<RowDeleteReason, number>>(
      (acc, reason) => {
        const found = soilDataStats.row_deletions.find(r => r.reason === reason);
        acc[reason] = found?.count ?? 0;
        return acc;
      },
      {} as Record<RowDeleteReason, number>,
    );

    const cell_deletions = Object.values(CellDeleteReason).reduce<Record<CellDeleteReason, number>>(
      (acc, reason) => {
        acc[reason] = soilDataStats.cell_deletions.filter(c => c.reason === reason).reduce((sum, c) => sum + c.count, 0);
        return acc;
      },
      {} as Record<CellDeleteReason, number>,
    );

    return {
      summary: {
        ...soilDataStats.summary,
        rows_deleted: soilDataStats.summary.rows_deleted - row_deletions.user_deletion,
      },
      modifications,
      row_deletions,
      cell_deletions,
      conversion_references,
      gis_datatype: soilDataStats.gis_datatype,
    };
  }, [soilDataStats]);

  const toggleDeletion = useCallback(
    (recordId: number) => {
      if (!selectedFile) return;

      setMarkedForDeletion(prev => {
        const next = new Map(prev);
        const fileSet = new Set(next.get(selectedFile) ?? []);
        if (fileSet.has(recordId)) {
          fileSet.delete(recordId);
        } else {
          fileSet.add(recordId);
        }
        next.set(selectedFile, fileSet);
        return next;
      });
    },
    [selectedFile],
  );

  const currentFileDeletions = useMemo(
    () => (selectedFile ? (markedForDeletion.get(selectedFile) ?? new Set<number>()) : new Set<number>()),
    [markedForDeletion, selectedFile],
  );

  const onSortChange = useCallback((field: string, order: 1 | -1 | 0 | null | undefined) => {
    if (!order) {
      setSort(undefined);
      setSortField(undefined);
      setSortOrder(null);
    } else {
      setSort(order === -1 ? `-${field}` : field);
      setSortField(field);
      setSortOrder(order);
    }
    setCursor(undefined);
    setAllSoilData([]);
  }, []);

  useEffect(() => {
    if (allSoilData.length) {
      setAvailableColumns(Object.keys(allSoilData[0]).filter(key => !['record_id', 'geometry', 'cursor', 'user_dropped'].includes(key)));
    }
  }, [allSoilData]);

  const onFileChange = useCallback(
    (id: string) => {
      if (datasetFileMappings?.length) {
        setSelectedFile(id);
        const mapping = datasetFileMappings.find(mapping => mapping.fileID === id);

        if (mapping) {
          setSelectedMapping(mapping);
        }
      }
    },
    [datasetFileMappings],
  );

  const isLoading = isLoadingSoilProperties || isLoadingMappings || isLoadingFileMapping || isLoadingSoilData || !isFilesLoaded;

  const { mutateAsync: createJob } = useCreateJobMutation();

  const { mutateAsync: createMapping, isPending: isCreatingMapping } = useApiMutation<DataMappingResponse, DataMappingRequestWithDrop>({
    endpoint: '/mappings',
    method: 'POST',
  });

  const { mutateAsync: updateFileMapping, isPending: isUpdatingFileMapping } = useApiMutation<
    DatasetFileMappingResponse,
    DatasetFileMappingRequest
  >({
    endpoint: () => `/datasets/${datasetId}/dataset-file-mapping/${fileMappingIdRef.current}`,
    method: 'PATCH',
  });

  const save = useCallback(async () => {
    if (!datasetId || !datasetFileMappings?.length) return;

    resetChanges();
    for (const fileMapping of datasetFileMappings) {
      const dataMapping = mappings?.find(m => m.id === fileMapping.mappingId)?.data_mapping;
      if (!dataMapping) continue;

      const deletionSet = markedForDeletion.get(fileMapping.fileID) ?? new Set<number>();
      fileMappingIdRef.current = fileMapping.id;
      const newMapping = await createMapping({ ...dataMapping, drop_records: [...deletionSet] });
      await updateFileMapping({ fileID: fileMapping.fileID, mappingId: newMapping.id });
    }
  }, [datasetId, datasetFileMappings, mappings, markedForDeletion, createMapping, updateFileMapping, resetChanges]);

  const handlePrevious = useCallback(() => {
    navigate(`${ADMIN_PATHS.DATASETS}/edit/${datasetId}/mappings`);
  }, [navigate, datasetId]);

  const handleSaveAndContinueLater = useCallback(async () => {
    await save();
    navigate(ADMIN_PATHS.DATASETS);
  }, [save, navigate]);

  const handleContinue = useCallback(async () => {
    await save();
    await createJob({ type: 'bulk-load', dataset_id: datasetId!, delete_source_files: false });
    setShowLoadingPanel(true);
  }, [save, createJob, datasetId]);

  const navigateToDatasets = useCallback(() => {
    navigate(ADMIN_PATHS.DATASETS);
  }, [navigate]);

  const datasetName = useMemo(() => {
    return dataset?.name || '';
  }, [dataset]);

  return {
    datasetName,
    datasetFileMappings,
    files,
    soilData,
    soilDataSummary,
    selectedFile,
    allSoilData,
    computedPropertyNames,
    unitsMapping,
    availableColumns,
    isLoading,
    isStatsLoading,
    hasMore,
    isLoadingMore: isLoadingSoilData && allSoilData.length > 0,
    sortField,
    sortOrder,
    currentFileDeletions,
    isSaving: isCreatingMapping || isUpdatingFileMapping,
    onFileChange,
    loadMore,
    onSortChange,
    toggleDeletion,
    showLoadingPanel,
    handlePrevious,
    handleSaveAndContinueLater,
    handleContinue,
    navigateToDatasets,
  };
}
