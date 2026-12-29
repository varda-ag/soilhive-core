import { renderHook, act } from '@testing-library/react';
import { useNavigate } from 'react-router';
import { useRasterMappingStep } from 'hooks/useRasterMappingStep';
import { useApiQuery } from 'hooks/useApiQuery';
import { useSoilProperties } from 'hooks/useSoilProperties';
import { useCreateProcedureMutation } from 'hooks/useCreateProcedureMutation';
import { useCreateMappingsMutation } from 'hooks/useCreateMappingsMutation';
import { useUpdateDatasetFileMappingMutation } from 'hooks/useDatasetMutation';
import { useCreateJobMutation, useDatasetJobsQuery } from 'hooks/useJobsApi';
import useIngestionFlow from 'hooks/useIngestionFlow';
import { useDataset } from 'hooks/useDatasets';

jest.mock('react-router', () => ({
  useNavigate: jest.fn(),
}));

jest.mock('hooks/useApiQuery', () => ({
  useApiQuery: jest.fn(),
}));

jest.mock('hooks/useApiQueries', () => ({
  useApiQueries: jest.fn(() => []),
}));

jest.mock('hooks/useSoilProperties', () => ({
  useSoilProperties: jest.fn(),
}));

jest.mock('hooks/useCreateProcedureMutation', () => ({
  useCreateProcedureMutation: jest.fn(() => ({ mutateAsync: jest.fn() })),
}));

jest.mock('hooks/useCreateMappingsMutation', () => ({
  useCreateMappingsMutation: jest.fn(() => ({
    mutateAsync: jest.fn().mockResolvedValue({ id: 'mapping-1', data_mapping: {} }),
  })),
}));

jest.mock('hooks/useIngestionStatus', () => ({
  useIngestionStatus: jest.fn(() => ({
    isLoading: false,
    getFurthestStep: jest.fn(() => 'general-info'),
    updateFurthestStep: jest.fn(),
    clearDatasetStatus: jest.fn(),
  })),
}));

jest.mock('hooks/useIngestionFlow', () => ({
  __esModule: true,
  default: jest.fn(),
}));

jest.mock('hooks/useDatasetMutation', () => ({
  useUpdateDatasetFileMappingMutation: jest.fn(() => ({ mutateAsync: jest.fn() })),
}));

jest.mock('hooks/useJobsApi', () => ({
  useCreateJobMutation: jest.fn(() => ({ mutateAsync: jest.fn().mockResolvedValue({ id: 'job-1' }) })),
  useDatasetJobsQuery: jest.fn(() => ({ data: undefined })),
}));

const mockQueryClient = {
  invalidateQueries: jest.fn().mockResolvedValue(undefined),
};

jest.mock('@tanstack/react-query', () => ({
  useQueryClient: jest.fn(() => mockQueryClient),
}));

jest.mock('hooks/useDatasets', () => ({ useDataset: jest.fn() }));

const mockUseApiQuery = useApiQuery as jest.Mock;
const mockUseSoilProperties = useSoilProperties as jest.Mock;

const mockMarkAsChanged = jest.fn();
const mockResetChanges = jest.fn();

beforeEach(() => {
  mockUseApiQuery.mockReturnValue({ data: undefined, isLoading: false, dataUpdatedAt: 0 });
  mockUseSoilProperties.mockReturnValue({ data: undefined, isLoading: false });
  mockQueryClient.invalidateQueries.mockClear();
  (useIngestionFlow as jest.Mock).mockReturnValue({ markAsChanged: mockMarkAsChanged, resetChanges: mockResetChanges });
  (useDataset as jest.Mock).mockReturnValue({ data: { name: 'Mock-dataset' } });
});

// Maps a column name 1:1 to a single-band file named after it, with the file id derived from
// the name — so a data_mapping keyed by fileID/"1" can be built for `setupWithColumnsAndExistingMapping`.
function fileIdFor(columnName: string) {
  return `${columnName}-file`;
}

// The row of that file's only band
function rowIdFor(columnName: string) {
  return `${fileIdFor(columnName)}:1`;
}

function datasetFileMappingsFor(columns: string[]) {
  return columns.map(name => ({ id: `dfm-${name}`, fileID: fileIdFor(name), mappingId: `mapping-${name}` }));
}

function setupWithColumns(columns: string[]) {
  // Stable reference — new array per call would re-trigger the columnMappings useEffect on every render.
  // Each column name becomes its own single-band raster file, so it maps 1:1 to a row.
  const filesData = columns.map(name => ({
    id: fileIdFor(name),
    name,
    metadata: { is_raster: true, raster_bands: [{ band_number: 1 }] },
  }));
  const datasetFileMappings = datasetFileMappingsFor(columns);
  mockUseApiQuery.mockImplementation(({ endpoint }: { endpoint: string }) => {
    if (endpoint.includes('/files')) return { data: filesData, isLoading: false };
    if (endpoint.includes('dataset-file-mapping')) return { data: datasetFileMappings, isLoading: false };
    return { data: undefined, isLoading: false };
  });
}

function setupWithEmptyFiles() {
  const filesData: never[] = [];
  const datasetFileMappings: never[] = [];
  mockUseApiQuery.mockImplementation(({ endpoint }: { endpoint: string }) => {
    if (endpoint.includes('/files')) return { data: filesData, isLoading: false };
    if (endpoint.includes('dataset-file-mapping')) return { data: datasetFileMappings, isLoading: false };
    return { data: undefined, isLoading: false };
  });
}

// dataMappingByColumn maps a column name to the value that should appear under its file's
// data_mapping band-0 key (e.g. 'min_depth' or { property_id: 'ph' }).
function setupWithColumnsAndExistingMapping(columns: string[], dataMappingByColumn: Record<string, unknown>) {
  // Stable references — new arrays on every render would re-trigger the columnMappings useEffect.
  const filesData = columns.map(name => ({
    id: fileIdFor(name),
    name,
    metadata: { is_raster: true, raster_bands: [{ band_number: 1 }] },
  }));
  const datasetFileMappings = datasetFileMappingsFor(columns);
  const mappingsData = columns
    .filter(name => name in dataMappingByColumn)
    .map(name => ({ id: `mapping-${name}`, data_mapping: { '1': dataMappingByColumn[name] } }));
  mockUseApiQuery.mockImplementation(({ endpoint }: { endpoint: string }) => {
    if (endpoint.includes('/files')) return { data: filesData, isLoading: false };
    if (endpoint.includes('/mappings')) return { data: mappingsData, isLoading: false };
    if (endpoint.includes('dataset-file-mapping')) return { data: datasetFileMappings, isLoading: false };
    return { data: undefined, isLoading: false };
  });
}

function setupWithFileStatuses(statuses: string[], dataUpdatedAt = 0) {
  const filesData = statuses.map((status, i) => ({
    id: `file-${i}`,
    status,
    name: 'col1',
    metadata: { is_raster: true, raster_bands: [{ band_number: 1 }] },
  }));
  const datasetFileMappings = filesData.map(f => ({ id: `dfm-${f.id}`, fileID: f.id, mappingId: `mapping-${f.id}` }));
  mockUseApiQuery.mockImplementation(({ endpoint }: { endpoint: string }) => {
    if (endpoint.includes('/files')) return { data: filesData, isLoading: false, dataUpdatedAt };
    if (endpoint.includes('dataset-file-mapping')) return { data: datasetFileMappings, isLoading: false };
    return { data: undefined, isLoading: false };
  });
}

describe('useRasterMappingStep', () => {
  const mockNavigate = jest.fn();

  beforeEach(() => {
    (useNavigate as jest.Mock).mockReturnValue(mockNavigate);
    mockNavigate.mockClear();
  });

  describe('initial state', () => {
    it('has no expanded rows', () => {
      const { result } = renderHook(() => useRasterMappingStep('1'));
      expect(result.current.expandedRows.size).toBe(0);
    });
  });

  describe('datasetGisDataType', () => {
    it('returns the dataset gis_datatype', () => {
      (useDataset as jest.Mock).mockReturnValue({ data: { name: 'Mock-dataset', gis_datatype: 'raster' } });
      const { result } = renderHook(() => useRasterMappingStep('1'));
      expect(result.current.datasetGisDataType).toBe('raster');
    });

    it('is null when the dataset has no gis_datatype', () => {
      (useDataset as jest.Mock).mockReturnValue({ data: { name: 'Mock-dataset' } });
      const { result } = renderHook(() => useRasterMappingStep('1'));
      expect(result.current.datasetGisDataType).toBeNull();
    });

    it('is null when the dataset has not loaded yet', () => {
      (useDataset as jest.Mock).mockReturnValue({ data: undefined });
      const { result } = renderHook(() => useRasterMappingStep('1'));
      expect(result.current.datasetGisDataType).toBeNull();
    });
  });

  describe('navigation', () => {
    it('handlePrevious navigates to the soil-data step', () => {
      const { result } = renderHook(() => useRasterMappingStep('42'));
      act(() => {
        result.current.handlePrevious();
      });
      expect(mockNavigate).toHaveBeenCalledWith('/admin/datasets/edit/42/soil-data');
    });

    it('handleContinue navigates to the preview step when files are already uploaded and mapping is unchanged', async () => {
      // Fast path: all files STAGED + no mapping change → navigate immediately.
      // Stable references — a fresh array/object on every render would re-trigger effects forever.
      const filesData = [
        { id: fileIdFor('col1'), name: 'col1', metadata: { is_raster: true, raster_bands: [{ band_number: 1 }] }, status: 'STAGED' },
      ];
      const datasetFileMappings = [{ id: 'dfm-col1', fileID: fileIdFor('col1'), mappingId: 'mapping-col1' }];
      const mappingsData = [{ id: 'mapping-col1', data_mapping: {} }];
      mockUseApiQuery.mockImplementation(({ endpoint }: { endpoint: string }) => {
        if (endpoint.includes('/files')) return { data: filesData, isLoading: false };
        if (endpoint.includes('/mappings')) return { data: mappingsData, isLoading: false };
        if (endpoint.includes('dataset-file-mapping')) return { data: datasetFileMappings, isLoading: false };
        return { data: undefined, isLoading: false };
      });
      const { result } = renderHook(() => useRasterMappingStep('42'));
      await act(async () => {
        await result.current.handleContinue();
      });
      expect(mockNavigate).toHaveBeenCalledWith('/admin/datasets/edit/42/preview');
    });

    it('handleSaveAndContinueLater navigates to the datasets list', async () => {
      const { result } = renderHook(() => useRasterMappingStep('42'));
      await act(async () => {
        await result.current.handleSaveAndContinueLater();
      });
      expect(mockNavigate).toHaveBeenCalledWith('/admin/datasets');
    });

    it('handleContinue creates a single raster-load job for the dataset when mapping has changed', async () => {
      // No existing mapping → isMappingChanged returns true → normal path (save + fire job).
      setupWithColumns(['col1']);
      const mockCreateJob = jest.fn().mockResolvedValue({ id: 'job-1' });
      (useCreateJobMutation as jest.Mock).mockReturnValue({ mutateAsync: mockCreateJob });
      const { result } = renderHook(() => useRasterMappingStep('42'));
      await act(async () => {
        await result.current.handleContinue();
      });
      expect(mockCreateJob).toHaveBeenCalledWith({ dataset_id: '42', type: 'raster-load' });
      expect(mockCreateJob).toHaveBeenCalledTimes(1);
    });

    it('handleContinue creates a raster-load job when files are not yet STAGED even if mapping is unchanged', async () => {
      // Files still PENDING → allFilesUploaded=false → fast-path blocked → jobs must fire.
      const filesData = [
        { id: fileIdFor('col1'), status: 'PENDING', name: 'col1', metadata: { is_raster: true, raster_bands: [{ band_number: 1 }] } },
      ];
      const datasetFileMappings = [{ id: 'dfm-1', fileID: fileIdFor('col1'), mappingId: 'mapping-1' }];
      const mappingsData = [{ id: 'mapping-1', data_mapping: {} }];
      mockUseApiQuery.mockImplementation(({ endpoint }: { endpoint: string }) => {
        if (endpoint.includes('/files')) return { data: filesData, isLoading: false };
        if (endpoint.includes('/mappings')) return { data: mappingsData, isLoading: false };
        if (endpoint.includes('dataset-file-mapping')) return { data: datasetFileMappings, isLoading: false };
        return { data: undefined, isLoading: false };
      });
      const mockCreateJob = jest.fn().mockResolvedValue({ id: 'job-1' });
      (useCreateJobMutation as jest.Mock).mockReturnValue({ mutateAsync: mockCreateJob });
      const { result } = renderHook(() => useRasterMappingStep('42'));
      await act(async () => {
        await result.current.handleContinue();
      });
      expect(mockCreateJob).toHaveBeenCalledWith({ dataset_id: '42', type: 'raster-load' });
      expect(mockCreateJob).toHaveBeenCalledTimes(1);
    });
  });

  describe('loaded files', () => {
    // Stable references — new arrays on every render would re-trigger the columnMappings useEffect.
    const rasterMetadata = { is_raster: true, raster_bands: [{ band_number: 1 }] };
    const loadedFile = { id: 'loaded-file', status: 'LOADED', name: 'loaded.tif', metadata: rasterMetadata };
    const newFile = { id: 'new-file', status: 'PENDING', name: 'new.tif', metadata: rasterMetadata };
    const mappingsData = [{ id: 'mapping-loaded', data_mapping: { '1': { property_id: 'ph', min_depth: 0, max_depth: 5 } } }];

    const setup = (filesData: (typeof loadedFile)[]) => {
      const datasetFileMappings = filesData.map(f => ({
        id: `dfm-${f.id}`,
        fileID: f.id,
        mappingId: `mapping-${f.status === 'LOADED' ? 'loaded' : f.id}`,
      }));
      mockUseApiQuery.mockImplementation(({ endpoint }: { endpoint: string }) => {
        if (endpoint.includes('/files')) return { data: filesData, isLoading: false };
        if (endpoint.includes('/mappings')) return { data: mappingsData, isLoading: false };
        if (endpoint.includes('dataset-file-mapping')) return { data: datasetFileMappings, isLoading: false };
        return { data: undefined, isLoading: false };
      });
    };
    const bothFiles = [loadedFile, newFile];
    const loadedOnly = [loadedFile];

    it('shows the rows of a loaded file read-only, with the mapping it was loaded with', () => {
      setup(bothFiles);
      const { result } = renderHook(() => useRasterMappingStep('42'));
      const byFile = Object.fromEntries(result.current.columnMappings.map(m => [m.fileId, m]));
      expect(byFile['loaded-file']).toMatchObject({ isReadOnly: true, conceptId: 'ph' });
      expect(byFile['new-file']).toMatchObject({ isReadOnly: false });
    });

    it('save() posts no mapping for a loaded file', async () => {
      setup(bothFiles);
      const mockCreateMapping = jest.fn().mockResolvedValue({ id: 'mapping-new', data_mapping: {} });
      (useCreateMappingsMutation as jest.Mock).mockReturnValue({ mutateAsync: mockCreateMapping });
      const mockUpdate = jest.fn().mockResolvedValue(undefined);
      (useUpdateDatasetFileMappingMutation as jest.Mock).mockReturnValue({ mutateAsync: mockUpdate });
      const { result } = renderHook(() => useRasterMappingStep('42'));

      await act(async () => {
        await result.current.handleSaveAndContinueLater();
      });

      expect(mockCreateMapping).toHaveBeenCalledTimes(1);
      expect(mockUpdate).toHaveBeenCalledTimes(1);
      expect(mockUpdate).toHaveBeenCalledWith({ datasetId: '42', datasetFileMappingId: 'dfm-new-file', mappingId: 'mapping-new' });
    });

    it('handleContinue queues no raster-load when every file is already loaded', async () => {
      setup(loadedOnly);
      (useDataset as jest.Mock).mockReturnValue({ data: { name: 'Mock-dataset', gis_datatype: 'raster' } });
      const mockCreateJob = jest.fn().mockResolvedValue({ id: 'job-1' });
      (useCreateJobMutation as jest.Mock).mockReturnValue({ mutateAsync: mockCreateJob });
      const { result } = renderHook(() => useRasterMappingStep('42'));

      await act(async () => {
        await result.current.handleContinue();
      });

      expect(mockCreateJob).not.toHaveBeenCalled();
      expect(result.current.showLoadingPanel).toBe(false);
      expect(mockNavigate).toHaveBeenCalledWith('/admin/datasets');
    });

    it('handleContinue still queues a raster-load for a new file next to a loaded one', async () => {
      setup(bothFiles);
      const mockCreateJob = jest.fn().mockResolvedValue({ id: 'job-1' });
      (useCreateJobMutation as jest.Mock).mockReturnValue({ mutateAsync: mockCreateJob });
      const { result } = renderHook(() => useRasterMappingStep('42'));

      await act(async () => {
        await result.current.handleContinue();
      });

      expect(mockCreateJob).toHaveBeenCalledWith({ dataset_id: '42', type: 'raster-load' });
    });
  });

  describe('isImporting', () => {
    it('is false when no file is ONGOING and handleContinue has not been called', () => {
      setupWithFileStatuses(['PENDING']);
      const { result } = renderHook(() => useRasterMappingStep('42'));
      expect(result.current.isImporting).toBe(false);
    });

    it('is true when at least one file has ONGOING status', () => {
      setupWithFileStatuses(['ONGOING']);
      const { result } = renderHook(() => useRasterMappingStep('42'));
      expect(result.current.isImporting).toBe(true);
    });

    it('is true immediately after handleContinue fires before server confirms', async () => {
      setupWithFileStatuses(['PENDING']);
      const { result } = renderHook(() => useRasterMappingStep('42'));
      await act(async () => {
        await result.current.handleContinue();
      });
      expect(result.current.isImporting).toBe(true);
    });

    describe('when Continue fails', () => {
      // mockReturnValue outlives the test: put back the module defaults, or a rejecting mock leaks
      // into every later test that doesn't set its own.
      afterEach(() => {
        (useCreateMappingsMutation as jest.Mock).mockReturnValue({
          mutateAsync: jest.fn().mockResolvedValue({ id: 'mapping-1', data_mapping: {} }),
        });
        (useCreateJobMutation as jest.Mock).mockReturnValue({ mutateAsync: jest.fn().mockResolvedValue({ id: 'job-1' }) });
      });

      it.each([
        ['saving the mapping', 'save'],
        ['creating the raster-load', 'job'],
      ])('is false again, with no loading panel, when %s fails', async (_case, failing) => {
        setupWithColumns(['col1']);
        const mockCreateMapping = jest
          .fn()
          .mockImplementation(() =>
            failing === 'save' ? Promise.reject(new Error('409')) : Promise.resolve({ id: 'mapping-1', data_mapping: {} }),
          );
        (useCreateMappingsMutation as jest.Mock).mockReturnValue({ mutateAsync: mockCreateMapping });
        const mockCreateJob = jest
          .fn()
          .mockImplementation(() => (failing === 'job' ? Promise.reject(new Error('409')) : Promise.resolve({ id: 'job-1' })));
        (useCreateJobMutation as jest.Mock).mockReturnValue({ mutateAsync: mockCreateJob });
        const { result } = renderHook(() => useRasterMappingStep('42'));

        await act(async () => {
          await result.current.handleContinue();
        });

        expect(result.current.isImporting).toBe(false);
        expect(result.current.showLoadingPanel).toBe(false);
        expect(mockNavigate).not.toHaveBeenCalled();
      });
    });
  });

  describe('auto-redirect', () => {
    it('redirects to preview once all jobs are completed after handleContinue', async () => {
      setupWithFileStatuses(['PENDING']);
      (useDatasetJobsQuery as jest.Mock).mockImplementation((_, ids: string[]) => ({ data: ids.map(id => ({ id, status: 'completed' })) }));
      const { result } = renderHook(() => useRasterMappingStep('42'));

      await act(async () => {
        await result.current.handleContinue();
      });

      expect(mockNavigate).toHaveBeenCalledWith('/admin/datasets/edit/42/preview');
    });

    it('does not redirect when handleContinue was not called (no active jobs)', async () => {
      setupWithFileStatuses(['STAGED']);
      (useDatasetJobsQuery as jest.Mock).mockImplementation((_, ids: string[]) => ({ data: ids.map(id => ({ id, status: 'completed' })) }));
      renderHook(() => useRasterMappingStep('42'));
      await act(async () => {});
      expect(mockNavigate).not.toHaveBeenCalled();
    });

    it('does not redirect while jobs are still running', async () => {
      setupWithFileStatuses(['PENDING']);
      (useDatasetJobsQuery as jest.Mock).mockImplementation((_, ids: string[]) => ({ data: ids.map(id => ({ id, status: 'running' })) }));
      const { result } = renderHook(() => useRasterMappingStep('42'));

      await act(async () => {
        await result.current.handleContinue();
      });

      expect(mockNavigate).not.toHaveBeenCalled();
    });

    it('does not redirect when job query has not yet resolved', async () => {
      setupWithFileStatuses(['PENDING']);
      // data is undefined — filtered out of jobsData, so jobsData.length < activeJobIds.length
      (useDatasetJobsQuery as jest.Mock).mockImplementation(() => ({ data: undefined }));
      const { result } = renderHook(() => useRasterMappingStep('42'));

      await act(async () => {
        await result.current.handleContinue();
      });

      expect(mockNavigate).not.toHaveBeenCalled();
    });

    it('resets importing state when a job fails without navigating', async () => {
      setupWithFileStatuses(['PENDING']);
      (useDatasetJobsQuery as jest.Mock).mockImplementation((_, ids: string[]) => ({ data: ids.map(id => ({ id, status: 'failed' })) }));
      const { result } = renderHook(() => useRasterMappingStep('42'));

      await act(async () => {
        await result.current.handleContinue();
      });

      expect(mockNavigate).not.toHaveBeenCalled();
      expect(result.current.isImporting).toBe(false);
    });
  });

  describe('conceptOptionsByColumn', () => {
    it('only offers soil property options, never metadata fields', () => {
      mockUseSoilProperties.mockReturnValue({
        data: [{ id: 'p1', property_name: 'Zinc', property_acronym: 'Zn', category_id: 'c1', original_units_of_measurement: {} }],
        isLoading: false,
      });
      setupWithColumns(['col1']);
      const { result } = renderHook(() => useRasterMappingStep('1'));
      const codes = result.current.conceptOptionsByColumn[rowIdFor('col1')].map(o => o.code);
      expect(codes).not.toContain('min_depth');
      expect(codes).not.toContain('max_depth');
      expect(codes).toEqual(['p1']);
    });

    it('lists soil properties sorted alphabetically', () => {
      mockUseSoilProperties.mockReturnValue({
        data: [
          { id: 'p1', property_name: 'Zinc', property_acronym: 'Zn', category_id: 'c1', original_units_of_measurement: {} },
          { id: 'p2', property_name: 'Aluminium', property_acronym: 'Al', category_id: 'c1', original_units_of_measurement: {} },
        ],
        isLoading: false,
      });
      setupWithColumns(['col1']);
      const { result } = renderHook(() => useRasterMappingStep('1'));
      const options = result.current.conceptOptionsByColumn[rowIdFor('col1')];
      expect(options[0]).toEqual({ code: 'p2', name: 'Aluminium' });
      expect(options[1]).toEqual({ code: 'p1', name: 'Zinc' });
    });

    it('offers the same soil property options to every row regardless of other rows selections', () => {
      mockUseSoilProperties.mockReturnValue({
        data: [{ id: 'p1', property_name: 'Zinc', property_acronym: 'Zn', category_id: 'c1', original_units_of_measurement: {} }],
        isLoading: false,
      });
      setupWithColumns(['col1', 'col2']);
      const { result } = renderHook(() => useRasterMappingStep('1'));
      act(() => {
        result.current.handleConceptChange(rowIdFor('col1'), 'p1');
      });
      expect(result.current.conceptOptionsByColumn[rowIdFor('col2')].map(o => o.code)).toContain('p1');
    });
  });

  describe('dataMappingByFileId hydration', () => {
    it('hydrates columnMappings conceptId from the existing server mapping, keyed per file/band', () => {
      setupWithColumnsAndExistingMapping(['col1', 'col2'], { col1: 'min_depth' });
      const { result } = renderHook(() => useRasterMappingStep('1'));
      const byName = Object.fromEntries(result.current.columnMappings.map(m => [m.columnName, m]));
      expect(byName['col1'].conceptId).toBe('min_depth');
      expect(byName['col2'].conceptId).toBeNull();
    });

    it('hydrates soil-property mapping fields (unit, depth, reference period, description)', () => {
      setupWithColumnsAndExistingMapping(['col1'], {
        col1: {
          property_id: 'ph',
          conversion_id: 'mg/kg',
          min_depth: 10,
          max_depth: 20,
          reference_period_start: '2020',
          reference_period_stop: '2021',
          layer_description: 'A description',
        },
      });
      const { result } = renderHook(() => useRasterMappingStep('1'));
      const mapping = result.current.columnMappings[0];
      expect(mapping.conceptId).toBe('ph');
      expect(mapping.unitId).toBe('mg/kg');
      expect(mapping.minDepth).toBe('10');
      expect(mapping.maxDepth).toBe('20');
      expect(mapping.referencePeriodStart).toBe('2020');
      expect(mapping.referencePeriodStop).toBe('2021');
      expect(mapping.layerDescription).toBe('A description');
    });

    it('does not mix up mappings between two different files', () => {
      setupWithColumnsAndExistingMapping(['col1', 'col2'], { col1: 'min_depth', col2: 'max_depth' });
      const { result } = renderHook(() => useRasterMappingStep('1'));
      const byName = Object.fromEntries(result.current.columnMappings.map(m => [m.columnName, m]));
      expect(byName['col1'].conceptId).toBe('min_depth');
      expect(byName['col2'].conceptId).toBe('max_depth');
    });
  });

  // Files from two ZIPs with the same layout
  describe('two files with the same name', () => {
    it('edits each row on its own, and saves a mapping for each file', async () => {
      setupWithFileStatuses(['PENDING', 'PENDING']);
      const updateFileMapping = jest.fn().mockResolvedValue(undefined);
      (useUpdateDatasetFileMappingMutation as jest.Mock).mockReturnValue({ mutateAsync: updateFileMapping });
      const { result } = renderHook(() => useRasterMappingStep('42'));

      act(() => {
        result.current.handleMaxDepthChange('file-0:1', '5');
        result.current.handleMaxDepthChange('file-1:1', '30');
      });
      expect(result.current.columnMappings).toMatchObject([
        { columnName: 'col1', fileId: 'file-0', maxDepth: '5' },
        { columnName: 'col1', fileId: 'file-1', maxDepth: '30' },
      ]);

      await act(async () => result.current.handleSaveAndContinueLater());
      expect(updateFileMapping.mock.calls.map(([{ datasetFileMappingId }]) => datasetFileMappingId)).toEqual(['dfm-file-0', 'dfm-file-1']);
    });
  });

  describe('row naming from raster bands', () => {
    // bandCount undefined models a file with no raster metadata, e.g. a non-spatial additional
    // resource (a document) attached to the dataset.
    function setupWithFiles(files: { name: string; bandCount?: number; descriptions?: string[] }[]) {
      const filesData = files.map((f, i) => ({
        id: `file-${i}`,
        name: f.name,
        metadata:
          f.bandCount === undefined
            ? undefined
            : {
                is_raster: true,
                raster_bands: Array.from({ length: f.bandCount }, (_, i) => ({
                  band_number: i + 1,
                  ...(f.descriptions?.[i] && { description: f.descriptions[i] }),
                })),
              },
      }));
      const datasetFileMappings: never[] = [];
      mockUseApiQuery.mockImplementation(({ endpoint }: { endpoint: string }) => {
        if (endpoint.includes('/files')) return { data: filesData, isLoading: false };
        if (endpoint.includes('dataset-file-mapping')) return { data: datasetFileMappings, isLoading: false };
        return { data: undefined, isLoading: false };
      });
    }

    it('names a single-band file row after the file name', () => {
      setupWithFiles([{ name: 'file_a.tif', bandCount: 1 }]);
      const { result } = renderHook(() => useRasterMappingStep('1'));
      expect(result.current.columnMappings.map(m => m.columnName)).toEqual(['file_a.tif']);
      expect(result.current.columnMappings[0].bandKey).toBe(1);
    });

    it('names each row after its band number for a multi-band file, with a 1-based bandKey', () => {
      setupWithFiles([{ name: 'file_bulk_raster.tif', bandCount: 2 }]);
      const { result } = renderHook(() => useRasterMappingStep('1'));
      expect(result.current.columnMappings.map(m => m.columnName)).toEqual([
        'file_bulk_raster.tif (band 1)',
        'file_bulk_raster.tif (band 2)',
      ]);
      expect(result.current.columnMappings.map(m => m.bandKey)).toEqual([1, 2]);
    });

    it('adds the name the file gives a band of a multi-band file, but not of a single-band one', () => {
      setupWithFiles([
        { name: 'single.tif', bandCount: 1, descriptions: ['Clay 0-5 cm'] },
        { name: 'stack.nc', bandCount: 2, descriptions: ['Clay 0-5 cm'] },
      ]);
      const { result } = renderHook(() => useRasterMappingStep('1'));
      expect(result.current.columnMappings.map(m => m.columnName)).toEqual([
        'single.tif',
        'stack.nc (band 1: Clay 0-5 cm)',
        'stack.nc (band 2)',
      ]);
    });

    it('produces one row set per file when multiple files are uploaded, each with its own fileId', () => {
      setupWithFiles([
        { name: 'single.tif', bandCount: 1 },
        { name: 'multi.tif', bandCount: 2 },
      ]);
      const { result } = renderHook(() => useRasterMappingStep('1'));
      expect(result.current.columnMappings.map(m => m.columnName)).toEqual(['single.tif', 'multi.tif (band 1)', 'multi.tif (band 2)']);
      expect(result.current.columnMappings.map(m => m.fileId)).toEqual(['file-0', 'file-1', 'file-1']);
    });

    it('excludes files with no raster metadata, e.g. non-spatial additional resources', () => {
      setupWithFiles([{ name: 'raster.tif', bandCount: 1 }, { name: 'notes.pdf' }]);
      const { result } = renderHook(() => useRasterMappingStep('1'));
      expect(result.current.columnMappings.map(m => m.columnName)).toEqual(['raster.tif']);
    });
  });

  describe('isContinueEnabled', () => {
    it('is false when files array is empty', () => {
      setupWithEmptyFiles();
      const { result } = renderHook(() => useRasterMappingStep('1'));
      expect(result.current.isContinueEnabled).toBe(false);
    });

    it('is false when no columns are mapped', () => {
      setupWithColumns(['col1']);
      const { result } = renderHook(() => useRasterMappingStep('1'));
      expect(result.current.isContinueEnabled).toBe(false);
    });

    it('is true when at least one soil property is mapped with valid depth', () => {
      setupWithColumns(['col1']);
      const { result } = renderHook(() => useRasterMappingStep('1'));
      act(() => {
        result.current.handleConceptChange(rowIdFor('col1'), 'ph');
        result.current.handleMinDepthChange(rowIdFor('col1'), '10');
        result.current.handleMaxDepthChange(rowIdFor('col1'), '20');
      });
      expect(result.current.isContinueEnabled).toBe(true);
    });

    it('is false when a mapped row is missing depth', () => {
      setupWithColumns(['col1']);
      const { result } = renderHook(() => useRasterMappingStep('1'));
      act(() => {
        result.current.handleConceptChange(rowIdFor('col1'), 'ph');
      });
      expect(result.current.isContinueEnabled).toBe(false);
    });

    it('is false when a mapped row has non-numeric depth', () => {
      setupWithColumns(['col1']);
      const { result } = renderHook(() => useRasterMappingStep('1'));
      act(() => {
        result.current.handleConceptChange(rowIdFor('col1'), 'ph');
        result.current.handleMinDepthChange(rowIdFor('col1'), 'abc');
        result.current.handleMaxDepthChange(rowIdFor('col1'), '20');
      });
      expect(result.current.isContinueEnabled).toBe(false);
    });

    it('is false when min depth is not less than max depth', () => {
      setupWithColumns(['col1']);
      const { result } = renderHook(() => useRasterMappingStep('1'));
      act(() => {
        result.current.handleConceptChange(rowIdFor('col1'), 'ph');
        result.current.handleMinDepthChange(rowIdFor('col1'), '20');
        result.current.handleMaxDepthChange(rowIdFor('col1'), '10');
      });
      expect(result.current.isContinueEnabled).toBe(false);
    });

    it('ignores depth on unmapped rows', () => {
      setupWithColumns(['col1', 'col2']);
      const { result } = renderHook(() => useRasterMappingStep('1'));
      act(() => {
        result.current.handleConceptChange(rowIdFor('col1'), 'ph');
        result.current.handleMinDepthChange(rowIdFor('col1'), '10');
        result.current.handleMaxDepthChange(rowIdFor('col1'), '20');
        // col2 is left unmapped, with no depth set
      });
      expect(result.current.isContinueEnabled).toBe(true);
    });
  });

  describe('isSaveEnabled', () => {
    it('is false while files are still loading', () => {
      mockUseApiQuery.mockImplementation(({ endpoint }: { endpoint: string }) => {
        if (endpoint.includes('/files')) return { data: undefined, isLoading: true };
        if (endpoint.includes('dataset-file-mapping')) return { data: [], isLoading: false };
        return { data: undefined, isLoading: false };
      });
      const { result } = renderHook(() => useRasterMappingStep('1'));
      expect(result.current.isSaveEnabled).toBe(false);
    });

    it('is true once loading finishes, regardless of mapping/depth state', () => {
      setupWithColumns(['col1']);
      const { result } = renderHook(() => useRasterMappingStep('1'));
      expect(result.current.isSaveEnabled).toBe(true);
    });
  });

  describe('depthErrors and depthValidationMessage', () => {
    it('are empty/null when no rows are mapped', () => {
      setupWithColumns(['col1']);
      const { result } = renderHook(() => useRasterMappingStep('1'));
      expect(result.current.depthErrors[rowIdFor('col1')]).toEqual({ min: false, max: false });
      expect(result.current.depthValidationMessage).toBeNull();
    });

    it('flags a mapped column missing depth with a "required" message', () => {
      setupWithColumns(['col1']);
      const { result } = renderHook(() => useRasterMappingStep('1'));
      act(() => {
        result.current.handleConceptChange(rowIdFor('col1'), 'ph');
      });
      expect(result.current.depthErrors[rowIdFor('col1')]).toEqual({ min: true, max: true });
      expect(result.current.depthValidationMessage).toEqual({
        message: 'Min and max depth are required for every mapped layer.',
        type: 'error',
      });
    });

    it('flags a mapped column with non-numeric depth with a "numeric" message', () => {
      setupWithColumns(['col1']);
      const { result } = renderHook(() => useRasterMappingStep('1'));
      act(() => {
        result.current.handleConceptChange(rowIdFor('col1'), 'ph');
        result.current.handleMinDepthChange(rowIdFor('col1'), 'abc');
        result.current.handleMaxDepthChange(rowIdFor('col1'), '20');
      });
      expect(result.current.depthErrors[rowIdFor('col1')]).toEqual({ min: true, max: false });
      expect(result.current.depthValidationMessage).toEqual({
        message: 'Min and max depth must be numbers.',
        type: 'error',
      });
    });

    it('flags a mapped column where min depth is not less than max depth with a "range" message', () => {
      setupWithColumns(['col1']);
      const { result } = renderHook(() => useRasterMappingStep('1'));
      act(() => {
        result.current.handleConceptChange(rowIdFor('col1'), 'ph');
        result.current.handleMinDepthChange(rowIdFor('col1'), '20');
        result.current.handleMaxDepthChange(rowIdFor('col1'), '10');
      });
      expect(result.current.depthErrors[rowIdFor('col1')]).toEqual({ min: true, max: true });
      expect(result.current.depthValidationMessage).toEqual({
        message: 'Min depth must be less than max depth.',
        type: 'error',
      });
    });

    /** The message the hook reports for a mapped column carrying this min/max depth pair. */
    const depthMessageFor = (minDepth: string, maxDepth: string) => {
      setupWithColumns(['col1']);
      const { result } = renderHook(() => useRasterMappingStep('1'));
      act(() => {
        result.current.handleConceptChange(rowIdFor('col1'), 'ph');
        result.current.handleMinDepthChange(rowIdFor('col1'), minDepth);
        result.current.handleMaxDepthChange(rowIdFor('col1'), maxDepth);
      });
      const errors = result.current.depthErrors[rowIdFor('col1')];
      return { message: result.current.depthValidationMessage, errors, isFlagged: errors.min || errors.max };
    };

    // Both depths land in an `int` column, so Postgres rounds a fraction on the way in and the
    // layer ends up describing an interval nobody chose.
    it.each([
      ['10.5', '20'],
      ['10', '20.5'],
      ['0.1', '0.9'],
    ])('flags a fractional depth pair %s / %s with a "whole numbers" message', (minDepth, maxDepth) => {
      const { message, isFlagged } = depthMessageFor(minDepth, maxDepth);
      expect(isFlagged).toBe(true);
      expect(message).toEqual({ message: 'Min and max depth must be whole numbers of centimetres.', type: 'error' });
    });

    it.each([
      ['-10', '20'],
      ['-20', '-10'],
    ])('flags a negative depth pair %s / %s with a "cannot be negative" message', (minDepth, maxDepth) => {
      const { message, isFlagged } = depthMessageFor(minDepth, maxDepth);
      expect(isFlagged).toBe(true);
      expect(message).toEqual({ message: 'Min and max depth cannot be negative.', type: 'error' });
    });

    // 3000cm is 30m down — an order of magnitude past routine sampling, so anything beyond it is
    // a units slip or a stray digit.
    it.each([
      ['0', '5001', 'a max just past the ceiling'],
      ['10', '30000', 'millimetres entered as centimetres'],
      ['6000', '7000', 'both depths past the ceiling'],
      // Inverted as well as out of range: naming the ceiling is more use than naming the inversion.
      ['6000', '100', 'an inverted pair whose min is past the ceiling'],
    ])('flags %s / %s (%s) with a "cannot be greater" message', (minDepth, maxDepth) => {
      const { message, isFlagged } = depthMessageFor(minDepth, maxDepth);
      expect(isFlagged).toBe(true);
      expect(message).toEqual({ message: 'Min and max depth cannot be greater than 5000 cm.', type: 'error' });
    });

    it('accepts a max depth of exactly 5000', () => {
      const { message, isFlagged } = depthMessageFor('0', '5000');
      expect(isFlagged).toBe(false);
      expect(message).toBeNull();
    });

    it('blocks continue while a depth is past the ceiling, and allows it once corrected', () => {
      setupWithColumns(['col1']);
      const { result } = renderHook(() => useRasterMappingStep('1'));
      act(() => {
        result.current.handleConceptChange(rowIdFor('col1'), 'ph');
        result.current.handleMinDepthChange(rowIdFor('col1'), '0');
        result.current.handleMaxDepthChange(rowIdFor('col1'), '50000');
      });
      expect(result.current.isContinueEnabled).toBe(false);

      act(() => {
        result.current.handleMaxDepthChange(rowIdFor('col1'), '5000');
      });
      expect(result.current.isContinueEnabled).toBe(true);
      expect(result.current.depthValidationMessage).toBeNull();
    });

    // 0–30cm is the commonest topsoil interval there is, so the surface must stay expressible.
    it('accepts a min depth of zero', () => {
      const { message, isFlagged } = depthMessageFor('0', '30');
      expect(isFlagged).toBe(false);
      expect(message).toBeNull();
    });

    // A trailing zero is still a whole number of centimetres, whatever the string looks like.
    it('accepts a depth written as 10.0', () => {
      const { message, isFlagged } = depthMessageFor('10.0', '20');
      expect(isFlagged).toBe(false);
      expect(message).toBeNull();
    });

    // Whichever row comes first, the reported message is the most fundamental problem present —
    // fixing the fraction is pointless while another row has no depth at all.
    it('reports the most fundamental problem across rows, not the first one found', () => {
      // Names that differ in more than numbers: two unrelated Files, so neither follows the other's depth.
      setupWithColumns(['colA', 'colB']);
      const { result } = renderHook(() => useRasterMappingStep('1'));
      act(() => {
        result.current.handleConceptChange(rowIdFor('colA'), 'ph');
        result.current.handleConceptChange(rowIdFor('colB'), 'ph');
        // colA is fractional; colB has no depth at all.
        result.current.handleMinDepthChange(rowIdFor('colA'), '10.5');
        result.current.handleMaxDepthChange(rowIdFor('colA'), '20');
      });
      expect(result.current.depthValidationMessage).toEqual({
        message: 'Min and max depth are required for every mapped layer.',
        type: 'error',
      });
      expect(result.current.depthErrors[rowIdFor('colA')]).toEqual({ min: true, max: false });
      expect(result.current.depthErrors[rowIdFor('colB')]).toEqual({ min: true, max: true });
    });

    it('blocks continue while a depth is fractional or negative, and allows it once corrected', () => {
      setupWithColumns(['col1']);
      const { result } = renderHook(() => useRasterMappingStep('1'));
      act(() => {
        result.current.handleConceptChange(rowIdFor('col1'), 'ph');
        result.current.handleMinDepthChange(rowIdFor('col1'), '-10.5');
        result.current.handleMaxDepthChange(rowIdFor('col1'), '20');
      });
      expect(result.current.isContinueEnabled).toBe(false);

      act(() => {
        result.current.handleMinDepthChange(rowIdFor('col1'), '0');
      });
      expect(result.current.isContinueEnabled).toBe(true);
      expect(result.current.depthValidationMessage).toBeNull();
    });

    it('clears once a valid min/max depth is provided', () => {
      setupWithColumns(['col1']);
      const { result } = renderHook(() => useRasterMappingStep('1'));
      act(() => {
        result.current.handleConceptChange(rowIdFor('col1'), 'ph');
        result.current.handleMinDepthChange(rowIdFor('col1'), '10');
        result.current.handleMaxDepthChange(rowIdFor('col1'), '20');
      });
      expect(result.current.depthErrors[rowIdFor('col1')]).toEqual({ min: false, max: false });
      expect(result.current.depthValidationMessage).toBeNull();
    });

    // Only the offending input should turn red: with one depth wrong, flagging both leaves the
    // user hunting for which of the two the message is about.
    it.each([
      ['a fractional min', '10.5', '20', { min: true, max: false }],
      ['a fractional max', '10', '20.5', { min: false, max: true }],
      ['both depths fractional', '0.1', '0.9', { min: true, max: true }],
      ['a non-numeric max', '10', 'abc', { min: false, max: true }],
      ['a negative min', '-10', '20', { min: true, max: false }],
      ['both depths negative', '-20', '-10', { min: true, max: true }],
      ['a max past the ceiling', '0', '5001', { min: false, max: true }],
      ['both depths past the ceiling', '6000', '7000', { min: true, max: true }],
      ['an inverted pair whose min is past the ceiling', '6000', '100', { min: true, max: false }],
      ['a missing max', '10', '', { min: false, max: true }],
      ['a missing min', '', '20', { min: true, max: false }],
      // The one error that belongs to the pair rather than to either value.
      ['an inverted pair both depths valid on their own', '20', '10', { min: true, max: true }],
    ])('flags only the failing field for %s', (_case, minDepth, maxDepth, expected) => {
      const { errors } = depthMessageFor(minDepth, maxDepth);
      expect(errors).toEqual(expected);
    });
  });

  describe('referencePeriodErrors and referencePeriodValidationMessage', () => {
    const INVALID_MESSAGE = {
      message:
        'Reference period start and stop must be a valid year, year and month, or full date — for example 2025, 2025-06 or 2025-06-15.',
      type: 'error',
    };

    it('reports no error for a mapped column that leaves the reference period empty', () => {
      setupWithColumns(['col1']);
      const { result } = renderHook(() => useRasterMappingStep('1'));
      act(() => {
        result.current.handleConceptChange(rowIdFor('col1'), 'ph');
      });
      expect(result.current.referencePeriodErrors[rowIdFor('col1')]).toEqual({ start: false, stop: false });
      expect(result.current.referencePeriodValidationMessage).toBeNull();
    });

    // All three precisions the catalogue stores, so a mapping written with month or day precision
    // is not flagged for being more specific than a bare year.
    it.each(['1977', '1977-06', '1977-06-15'])('accepts %s, which the catalogue can store', value => {
      setupWithColumns(['col1']);
      const { result } = renderHook(() => useRasterMappingStep('1'));
      act(() => {
        result.current.handleConceptChange(rowIdFor('col1'), 'ph');
        result.current.handleReferencePeriodStartChange(rowIdFor('col1'), value);
        result.current.handleReferencePeriodStopChange(rowIdFor('col1'), value);
      });
      expect(result.current.referencePeriodErrors[rowIdFor('col1')]).toEqual({ start: false, stop: false });
      expect(result.current.referencePeriodValidationMessage).toBeNull();
    });

    /** Whether the hook flags `value` as the reference period start of a mapped column. */
    const startErrorFor = (value: string): boolean => {
      setupWithColumns(['col1']);
      const { result } = renderHook(() => useRasterMappingStep('1'));
      act(() => {
        result.current.handleConceptChange(rowIdFor('col1'), 'ph');
        result.current.handleReferencePeriodStartChange(rowIdFor('col1'), value);
      });
      return result.current.referencePeriodErrors[rowIdFor('col1')].start;
    };

    // The digit pattern alone let these through, and it is all the check constraint on either
    // table tests — so a month of 13 or a 31st of February would have been stored and rolled up
    // into the Dataset, to be read back as a date by anything that parses it.
    it.each([
      ['2025-00', 'month zero'],
      ['2025-13', 'a month past December'],
      ['2025-06-00', 'day zero'],
      ['2025-06-31', 'a 31st of a 30-day month'],
      ['2025-02-30', 'a 30th of February'],
      ['2023-02-29', 'a leap day in a common year'],
      ['1900-02-29', 'a leap day in a century that is not a leap year'],
      ['0000', 'a year that does not exist'],
    ])('flags %s (%s)', value => {
      expect(startErrorFor(value)).toBe(true);
    });

    it.each([
      ['2024-02-29', 'a leap day in a leap year'],
      ['2000-02-29', 'a leap day in a 400-year leap century'],
      ['2025-01-01', 'the first day of a year'],
      ['2025-12-31', 'the last day of a year'],
      ['0001-01-01', 'the earliest real year'],
    ])('accepts %s (%s)', value => {
      expect(startErrorFor(value)).toBe(false);
    });

    // The regression this guards: unvalidated, an extra digit ingested every band cleanly and
    // then failed a check constraint as the load rolled the value up to the Dataset, where the
    // error could name neither the band nor the field that supplied it.
    it('flags a five-digit year on start, leaving stop clean', () => {
      setupWithColumns(['col1']);
      const { result } = renderHook(() => useRasterMappingStep('1'));
      act(() => {
        result.current.handleConceptChange(rowIdFor('col1'), 'ph');
        result.current.handleReferencePeriodStartChange(rowIdFor('col1'), '20255');
        result.current.handleReferencePeriodStopChange(rowIdFor('col1'), '2015');
      });
      expect(result.current.referencePeriodErrors[rowIdFor('col1')]).toEqual({ start: true, stop: false });
      expect(result.current.referencePeriodValidationMessage).toEqual(INVALID_MESSAGE);
    });

    it('flags stop independently of start', () => {
      setupWithColumns(['col1']);
      const { result } = renderHook(() => useRasterMappingStep('1'));
      act(() => {
        result.current.handleConceptChange(rowIdFor('col1'), 'ph');
        result.current.handleReferencePeriodStartChange(rowIdFor('col1'), '1977');
        result.current.handleReferencePeriodStopChange(rowIdFor('col1'), '15/06/2015');
      });
      expect(result.current.referencePeriodErrors[rowIdFor('col1')]).toEqual({ start: false, stop: true });
      expect(result.current.referencePeriodValidationMessage).toEqual(INVALID_MESSAGE);
    });

    // Same reason the depth check skips unmapped rows: their details are never written to the
    // Band Mapping, so nothing malformed can reach the catalogue from them.
    it('leaves an unmapped row unflagged however malformed its reference period', () => {
      setupWithColumns(['col1']);
      const { result } = renderHook(() => useRasterMappingStep('1'));
      act(() => {
        result.current.handleReferencePeriodStartChange(rowIdFor('col1'), '20255');
      });
      expect(result.current.referencePeriodErrors[rowIdFor('col1')]).toEqual({ start: false, stop: false });
      expect(result.current.referencePeriodValidationMessage).toBeNull();
    });

    it('flags only the offending row when another mapped row is valid', () => {
      setupWithColumns(['col1', 'col2']);
      const { result } = renderHook(() => useRasterMappingStep('1'));
      act(() => {
        result.current.handleConceptChange(rowIdFor('col1'), 'ph');
        result.current.handleConceptChange(rowIdFor('col2'), 'ph');
        result.current.handleReferencePeriodStartChange(rowIdFor('col1'), '20255');
        result.current.handleReferencePeriodStartChange(rowIdFor('col2'), '1977');
      });
      expect(result.current.referencePeriodErrors[rowIdFor('col1')].start).toBe(true);
      expect(result.current.referencePeriodErrors[rowIdFor('col2')].start).toBe(false);
    });

    it('blocks continue while a reference period is invalid, and allows it once corrected', () => {
      setupWithColumns(['col1']);
      const { result } = renderHook(() => useRasterMappingStep('1'));
      act(() => {
        result.current.handleConceptChange(rowIdFor('col1'), 'ph');
        result.current.handleMinDepthChange(rowIdFor('col1'), '10');
        result.current.handleMaxDepthChange(rowIdFor('col1'), '20');
        result.current.handleReferencePeriodStartChange(rowIdFor('col1'), '20255');
      });
      expect(result.current.isContinueEnabled).toBe(false);

      act(() => {
        result.current.handleReferencePeriodStartChange(rowIdFor('col1'), '2025');
      });
      expect(result.current.isContinueEnabled).toBe(true);
      expect(result.current.referencePeriodValidationMessage).toBeNull();
    });

    // Save is deliberately not gated: a half-finished mapping must still be storable.
    it('leaves save enabled while a reference period is invalid', () => {
      setupWithColumns(['col1']);
      const { result } = renderHook(() => useRasterMappingStep('1'));
      act(() => {
        result.current.handleConceptChange(rowIdFor('col1'), 'ph');
        result.current.handleReferencePeriodStartChange(rowIdFor('col1'), '20255');
      });
      expect(result.current.isSaveEnabled).toBe(true);
    });
  });

  describe('save', () => {
    let mockCreateProcedure: jest.Mock;
    let mockCreateMapping: jest.Mock;
    let mockUpdateDatasetFileMapping: jest.Mock;

    beforeEach(() => {
      mockCreateProcedure = jest.fn().mockResolvedValue({ id: 'proc-1' });
      mockCreateMapping = jest.fn().mockResolvedValue({ id: 'new-mapping-1', data_mapping: {} });
      mockUpdateDatasetFileMapping = jest.fn().mockResolvedValue(undefined);
      (useCreateProcedureMutation as jest.Mock).mockReturnValue({ mutateAsync: mockCreateProcedure });
      (useCreateMappingsMutation as jest.Mock).mockReturnValue({ mutateAsync: mockCreateMapping });
      (useUpdateDatasetFileMappingMutation as jest.Mock).mockReturnValue({ mutateAsync: mockUpdateDatasetFileMapping });
      setupWithColumns(['col1', 'col2']);
    });

    it('saves a soil property without unit as { property_id }', async () => {
      const { result } = renderHook(() => useRasterMappingStep('42'));
      act(() => {
        result.current.handleConceptChange(rowIdFor('col1'), 'soil-ph');
      });
      await act(async () => {
        await result.current.handleContinue();
      });
      expect(mockCreateMapping).toHaveBeenCalledWith(expect.objectContaining({ '1': { property_id: 'soil-ph' } }));
      expect(mockCreateProcedure).not.toHaveBeenCalled();
    });

    it('saves a soil property with unit as { property_id, conversion_id }', async () => {
      const { result } = renderHook(() => useRasterMappingStep('42'));
      act(() => {
        result.current.handleConceptChange(rowIdFor('col1'), 'soil-ph');
        result.current.handleUnitChange(rowIdFor('col1'), 'mg/kg');
      });
      await act(async () => {
        await result.current.handleContinue();
      });
      expect(mockCreateMapping).toHaveBeenCalledWith(expect.objectContaining({ '1': { property_id: 'soil-ph', conversion_id: 'mg/kg' } }));
      expect(mockCreateProcedure).not.toHaveBeenCalled();
    });

    it('includes min/max depth, reference period, and layer description when set', async () => {
      const { result } = renderHook(() => useRasterMappingStep('42'));
      act(() => {
        result.current.handleConceptChange(rowIdFor('col1'), 'soil-ph');
        result.current.handleMinDepthChange(rowIdFor('col1'), '10');
        result.current.handleMaxDepthChange(rowIdFor('col1'), '20');
        result.current.handleReferencePeriodStartChange(rowIdFor('col1'), '2020');
        result.current.handleReferencePeriodStopChange(rowIdFor('col1'), '2021');
        result.current.handleLayerDescriptionChange(rowIdFor('col1'), 'A description');
      });
      await act(async () => {
        await result.current.handleContinue();
      });
      expect(mockCreateMapping).toHaveBeenCalledWith(
        expect.objectContaining({
          '1': {
            property_id: 'soil-ph',
            min_depth: 10,
            max_depth: 20,
            reference_period_start: '2020',
            reference_period_stop: '2021',
            layer_description: 'A description',
          },
        }),
      );
    });

    it('creates a procedure and links its id when detail fields are filled', async () => {
      const { result } = renderHook(() => useRasterMappingStep('42'));
      act(() => {
        result.current.handleConceptChange(rowIdFor('col1'), 'soil-ph');
        result.current.handleDetailChange(rowIdFor('col1'), 'laboratoryMethod', 'ICP-OES');
      });
      await act(async () => {
        await result.current.handleContinue();
      });
      expect(mockCreateProcedure).toHaveBeenCalledWith(expect.objectContaining({ laboratory_method: 'ICP-OES' }));
      expect(mockCreateMapping).toHaveBeenCalledWith(expect.objectContaining({ '1': { property_id: 'soil-ph', procedure_id: 'proc-1' } }));
    });

    it('excludes unmapped columns from the mapping request', async () => {
      // Two unrelated Files: one of a series (col1, col2) would take the other's property.
      setupWithColumns(['colA', 'colB']);
      const { result } = renderHook(() => useRasterMappingStep('42'));
      act(() => {
        result.current.handleConceptChange(rowIdFor('colA'), 'soil-ph');
        // colB intentionally left unmapped
      });
      await act(async () => {
        await result.current.handleContinue();
      });
      expect(mockCreateMapping.mock.calls.map(([payload]) => payload)).toEqual([{ '1': { property_id: 'soil-ph' } }, {}]);
    });

    it('still seeds an empty mapping request for a file whose bands were never mapped, so it always ends up with a mappingId', async () => {
      // colB's file has no prior saved mapping and none of its bands get mapped here — it must
      // still resolve to a mappingId pointing at an empty mapping. Otherwise the raster-load job's
      // prepareStagedBands throws RL_MAPPING_NOT_CONFIGURED for it, failing the whole job.
      // Two unrelated Files: one of a series (col1, col2) would take the other's property.
      setupWithColumns(['colA', 'colB']);
      const { result } = renderHook(() => useRasterMappingStep('42'));
      act(() => {
        result.current.handleConceptChange(rowIdFor('colA'), 'soil-ph');
        // colB intentionally left unmapped
      });
      await act(async () => {
        await result.current.handleContinue();
      });
      expect(mockCreateMapping).toHaveBeenCalledTimes(2);
      expect(mockCreateMapping).toHaveBeenCalledWith({});
      expect(mockUpdateDatasetFileMapping).toHaveBeenCalledWith({
        datasetId: '42',
        datasetFileMappingId: 'dfm-colB',
        mappingId: 'new-mapping-1',
      });
    });

    it('seeds an empty mapping request for a file mapped then unmapped in the same sitting, with no prior saved mapping', async () => {
      // Reproduces the reported bug: a file that's never been saved before gets a field mapped
      // and then unmapped before Continue/Save — it must still end up with a mappingId pointing
      // at an empty mapping, not with no mappingId at all.
      const { result } = renderHook(() => useRasterMappingStep('42'));
      act(() => {
        result.current.handleConceptChange(rowIdFor('col1'), 'soil-ph');
        result.current.handleConceptChange(rowIdFor('col1'), '');
      });
      await act(async () => {
        await result.current.handleContinue();
      });
      expect(mockCreateMapping).toHaveBeenCalledWith({});
      expect(mockUpdateDatasetFileMapping).toHaveBeenCalledWith({
        datasetId: '42',
        datasetFileMappingId: 'dfm-col1',
        mappingId: 'new-mapping-1',
      });
    });

    it('reconciles a file down to an empty mapping when all of its bands are unmapped', async () => {
      // col1 had a saved mapping; clearing its only band must still send an (empty) request for
      // that file so the stale server-side mapping gets overwritten instead of left untouched.
      setupWithColumnsAndExistingMapping(['col1'], { col1: 'min_depth' });
      const { result } = renderHook(() => useRasterMappingStep('42'));
      act(() => {
        result.current.handleConceptChange(rowIdFor('col1'), '');
      });
      await act(async () => {
        await result.current.handleContinue();
      });
      expect(mockCreateMapping).toHaveBeenCalledWith({});
      expect(mockUpdateDatasetFileMapping).toHaveBeenCalledWith({
        datasetId: '42',
        datasetFileMappingId: 'dfm-col1',
        mappingId: 'new-mapping-1',
      });
    });

    it('creates one mapping request per distinct file and links each to its own dataset-file-mapping', async () => {
      const { result } = renderHook(() => useRasterMappingStep('42'));
      act(() => {
        result.current.handleConceptChange(rowIdFor('col1'), 'soil-ph');
        result.current.handleConceptChange(rowIdFor('col2'), 'soil-om');
      });
      await act(async () => {
        await result.current.handleContinue();
      });
      expect(mockCreateMapping).toHaveBeenCalledTimes(2);
      expect(mockCreateMapping).toHaveBeenCalledWith({ '1': { property_id: 'soil-ph' } });
      expect(mockCreateMapping).toHaveBeenCalledWith({ '1': { property_id: 'soil-om' } });
      expect(mockUpdateDatasetFileMapping).toHaveBeenCalledWith({
        datasetId: '42',
        datasetFileMappingId: 'dfm-col1',
        mappingId: 'new-mapping-1',
      });
      expect(mockUpdateDatasetFileMapping).toHaveBeenCalledWith({
        datasetId: '42',
        datasetFileMappingId: 'dfm-col2',
        mappingId: 'new-mapping-1',
      });
    });

    it('reconciles the mapping via save() even when handleContinue takes the "nothing changed" fast path', async () => {
      // Regression test: handleContinue used to return before ever calling save() when nothing
      // had changed and all files were staged, so it could skip the mappingId/data_mapping
      // reconciliation that handleSaveAndContinueLater always performs. Continue must persist
      // identically to Save for later regardless of that fast path.
      const filesData = [
        { id: fileIdFor('col1'), name: 'col1', metadata: { is_raster: true, raster_bands: [{ band_number: 1 }] }, status: 'STAGED' },
      ];
      const datasetFileMappings = [{ id: 'dfm-col1', fileID: fileIdFor('col1'), mappingId: 'mapping-col1' }];
      const mappingsData = [{ id: 'mapping-col1', data_mapping: { '1': { property_id: 'soil-ph' } } }];
      mockUseApiQuery.mockImplementation(({ endpoint }: { endpoint: string }) => {
        if (endpoint.includes('/files')) return { data: filesData, isLoading: false };
        if (endpoint.includes('/mappings')) return { data: mappingsData, isLoading: false };
        if (endpoint.includes('dataset-file-mapping')) return { data: datasetFileMappings, isLoading: false };
        return { data: undefined, isLoading: false };
      });
      const { result } = renderHook(() => useRasterMappingStep('42'));
      await act(async () => {
        await result.current.handleContinue();
      });
      expect(mockCreateMapping).toHaveBeenCalledWith({ '1': { property_id: 'soil-ph' } });
      expect(mockUpdateDatasetFileMapping).toHaveBeenCalledWith({
        datasetId: '42',
        datasetFileMappingId: 'dfm-col1',
        mappingId: 'new-mapping-1',
      });
      expect(mockNavigate).toHaveBeenCalledWith('/admin/datasets/edit/42/preview');
    });
  });

  describe('with more files than are sent at a time', () => {
    const files = Array.from({ length: 25 }, (_, i) => ({
      id: `${i}`,
      name: `${i}.tif`,
      status: 'PENDING',
      metadata: { is_raster: true, raster_bands: [{ band_number: 1, data_type: 'Float32' }] },
    }));
    const fileMappings = files.map(({ id }) => ({ id: `dfm-${id}`, fileID: id }));

    afterEach(() => {
      (useCreateMappingsMutation as jest.Mock).mockReturnValue({
        mutateAsync: jest.fn().mockResolvedValue({ id: 'mapping-1', data_mapping: {} }),
      });
      (useCreateJobMutation as jest.Mock).mockReturnValue({ mutateAsync: jest.fn().mockResolvedValue({ id: 'job-1' }) });
    });

    async function continueWith(createMapping: jest.Mock, createJob: jest.Mock) {
      (useCreateMappingsMutation as jest.Mock).mockReturnValue({ mutateAsync: createMapping });
      (useCreateJobMutation as jest.Mock).mockReturnValue({ mutateAsync: createJob });
      mockUseApiQuery.mockImplementation(({ endpoint }: { endpoint: string }) => {
        if (endpoint.includes('/files')) return { data: files, isLoading: false };
        if (endpoint.includes('dataset-file-mapping')) return { data: fileMappings, isLoading: false };
        return { data: undefined, isLoading: false };
      });
      const { result } = renderHook(() => useRasterMappingStep('42'));
      await act(async () => result.current.handleContinue());
    }

    it('saves the mapping of every file, ten at a time', async () => {
      let running = 0;
      let most = 0;
      const createMapping = jest.fn(async () => {
        most = Math.max(most, ++running);
        await Promise.resolve();
        running--;
        return { id: 'mapping-1', data_mapping: {} };
      });
      const createJob = jest.fn().mockResolvedValue({ id: 'job-1' });
      await continueWith(createMapping, createJob);

      expect(createMapping).toHaveBeenCalledTimes(25);
      expect(most).toBe(10);
      expect(createJob).toHaveBeenCalledTimes(1);
    });

    it('saves no more of them, and starts no load, once one fails', async () => {
      const createMapping = jest.fn().mockRejectedValue(new Error('503'));
      const createJob = jest.fn();
      await continueWith(createMapping, createJob);

      expect(createMapping).toHaveBeenCalledTimes(10);
      expect(createJob).not.toHaveBeenCalled();
    });
  });

  describe('showLoadingPanel', () => {
    beforeEach(() => {
      setupWithFileStatuses(['PENDING']);
      (useDatasetJobsQuery as jest.Mock).mockImplementation((_, ids: string[]) => ({ data: ids.map(id => ({ id, status: 'completed' })) }));
    });

    it('navigates to preview and keeps showLoadingPanel false when dataset gis_datatype is not raster', async () => {
      const { result } = renderHook(() => useRasterMappingStep('42'));
      await act(async () => {
        await result.current.handleContinue();
      });
      expect(result.current.showLoadingPanel).toBe(false);
      expect(mockNavigate).toHaveBeenCalledWith('/admin/datasets/edit/42/preview');
    });

    it('sets showLoadingPanel to true and does not navigate when dataset gis_datatype is raster', async () => {
      (useDataset as jest.Mock).mockReturnValue({ data: { name: 'Mock-dataset', gis_datatype: 'raster' } });
      const { result } = renderHook(() => useRasterMappingStep('42'));
      await act(async () => {
        await result.current.handleContinue();
      });
      expect(result.current.showLoadingPanel).toBe(true);
      expect(mockNavigate).not.toHaveBeenCalled();
    });

    it('sets showLoadingPanel to true for raster datasets even though the raster-load job has not completed', async () => {
      // useDatasetJobsQuery returns no jobs here (module default), so the job-completion effect never
      // fires — showLoadingPanel can only become true if handleContinue sets it directly on click,
      // rather than waiting on job polling to flip it once the job resolves.
      (useDatasetJobsQuery as jest.Mock).mockImplementation(() => ({ data: undefined }));
      (useDataset as jest.Mock).mockReturnValue({ data: { name: 'Mock-dataset', gis_datatype: 'raster' } });
      const { result } = renderHook(() => useRasterMappingStep('42'));
      await act(async () => {
        await result.current.handleContinue();
      });
      expect(result.current.showLoadingPanel).toBe(true);
      expect(mockNavigate).not.toHaveBeenCalled();
    });
  });

  describe('leave Ingestion flow', () => {
    it('calls markAsChanged on mount', () => {
      renderHook(() => useRasterMappingStep('42'));
      expect(mockMarkAsChanged).toHaveBeenCalled();
    });

    it('handleSaveAndContinueLater calls resetChanges', async () => {
      const { result } = renderHook(() => useRasterMappingStep('42'));
      await act(async () => {
        await result.current.handleSaveAndContinueLater();
      });
      expect(mockResetChanges).toHaveBeenCalled();
    });
  });
  describe('suggested values and edits that other rows follow', () => {
    // Stable references — new arrays on every render would re-trigger the columnMappings useEffect.
    const properties = [
      { id: 'clay', property_name: 'Clay', property_acronym: 'CLAY', category_id: 'c1', original_units_of_measurement: {} },
      { id: 'sand', property_name: 'Sand', property_acronym: 'SAND', category_id: 'c1', original_units_of_measurement: {} },
    ];

    interface FileSpec {
      name: string;
      bandCount?: number;
      status?: string;
      saved?: Record<string, unknown>;
    }

    const setup = (specs: FileSpec[]) => {
      const filesData = specs.map(f => ({
        id: fileIdFor(f.name),
        name: f.name,
        status: f.status ?? 'PENDING',
        metadata: {
          is_raster: true,
          raster_bands: Array.from({ length: f.bandCount ?? 1 }, (_, i) => ({ band_number: i + 1 })),
        },
      }));
      const datasetFileMappings = datasetFileMappingsFor(specs.map(f => f.name));
      const mappingsData = specs.filter(f => f.saved).map(f => ({ id: `mapping-${f.name}`, data_mapping: f.saved }));
      mockUseSoilProperties.mockReturnValue({ data: properties, isLoading: false });
      mockUseApiQuery.mockImplementation(({ endpoint }: { endpoint: string }) => {
        if (endpoint.includes('/files')) return { data: filesData, isLoading: false };
        if (endpoint.includes('/mappings')) return { data: mappingsData, isLoading: false };
        if (endpoint.includes('dataset-file-mapping')) return { data: datasetFileMappings, isLoading: false };
        return { data: undefined, isLoading: false };
      });
    };

    const row = (result: { current: ReturnType<typeof useRasterMappingStep> }, columnName: string) =>
      result.current.columnMappings.find(m => m.columnName === columnName)!;

    describe('suggestions', () => {
      it('starts a row with nothing saved from what its file name says', () => {
        setup([{ name: 'clay_030_2015.tif' }]);
        const { result } = renderHook(() => useRasterMappingStep('1'));
        expect(row(result, 'clay_030_2015.tif')).toMatchObject({
          conceptId: 'clay',
          minDepth: '0',
          maxDepth: '30',
          referencePeriodStart: '2015',
          referencePeriodStop: '2015',
        });
      });

      it('lets Continue through with only suggested rows mapped', () => {
        setup([{ name: 'clay_0-30.tif' }, { name: 'notes_layer.tif' }]);
        const { result } = renderHook(() => useRasterMappingStep('1'));
        expect(result.current.mappedCount).toBe(1);
        expect(result.current.isContinueEnabled).toBe(true);
      });

      it('suggests no property for a row whose depth is unknown', () => {
        setup([{ name: 'clay_2015.tif' }]);
        const { result } = renderHook(() => useRasterMappingStep('1'));
        expect(row(result, 'clay_2015.tif')).toMatchObject({ conceptId: null, referencePeriodStart: '2015' });
        expect(result.current.depthValidationMessage).toBeNull();
      });

      it('leaves a band unmapped when its File was saved without it', () => {
        setup([{ name: 'clay_0-30.tif', saved: {} }]);
        const { result } = renderHook(() => useRasterMappingStep('1'));
        expect(row(result, 'clay_0-30.tif')).toMatchObject({ conceptId: null, minDepth: null, maxDepth: null });
      });

      it('leaves a band unmapped when its File was saved with only its other band', () => {
        setup([{ name: 'clay_0-30.tif', bandCount: 2, saved: { '1': { property_id: 'clay', min_depth: 0, max_depth: 30 } } }]);
        const { result } = renderHook(() => useRasterMappingStep('1'));
        expect(row(result, 'clay_0-30.tif (band 1)')).toMatchObject({ conceptId: 'clay', minDepth: '0', maxDepth: '30' });
        // Without the saved mapping, its name would give band 2 the depth 0-30
        expect(row(result, 'clay_0-30.tif (band 2)')).toMatchObject({ conceptId: null, minDepth: null, maxDepth: null });
      });

      it('copies the same band of a saved File of the series in this Dataset', () => {
        setup([
          { name: 'clay_0-5cm.tif', saved: { '1': { property_id: 'clay', conversion_id: 'pct', min_depth: 0, max_depth: 5 } } },
          { name: 'clay_5-15cm.tif' },
        ]);
        const { result } = renderHook(() => useRasterMappingStep('1'));
        expect(row(result, 'clay_5-15cm.tif')).toMatchObject({ conceptId: 'clay', unitId: 'pct', minDepth: '5', maxDepth: '15' });
      });

      it('leaves a row with a saved entry, and the rows of a loaded File, as they are', () => {
        setup([
          { name: 'clay_0-5cm.tif', saved: { '1': { property_id: 'sand', min_depth: 10, max_depth: 20 } } },
          { name: 'clay_5-15cm.tif', status: 'LOADED' },
        ]);
        const { result } = renderHook(() => useRasterMappingStep('1'));
        expect(row(result, 'clay_0-5cm.tif')).toMatchObject({ conceptId: 'sand', minDepth: '10', maxDepth: '20' });
        expect(row(result, 'clay_5-15cm.tif')).toMatchObject({ conceptId: null, minDepth: null, isReadOnly: true });
      });
    });

    describe('edits that other rows follow', () => {
      it('carries a property to the same band of the other Files of the series, not to other Files', () => {
        setup([{ name: 'loam_0-5cm.tif' }, { name: 'loam_5-15cm.tif' }, { name: 'silt_0-5cm.tif' }]);
        const { result } = renderHook(() => useRasterMappingStep('1'));
        act(() => {
          result.current.handleConceptChange(rowIdFor('loam_0-5cm.tif'), 'clay');
          result.current.handleUnitChange(rowIdFor('loam_0-5cm.tif'), 'pct');
        });
        expect(row(result, 'loam_5-15cm.tif')).toMatchObject({ conceptId: 'clay', unitId: 'pct', minDepth: '5', maxDepth: '15' });
        expect(row(result, 'silt_0-5cm.tif').conceptId).toBeNull();
      });

      it('does not carry a property to the other bands of the same File', () => {
        setup([{ name: 'loam_0-5cm.tif', bandCount: 2 }]);
        const { result } = renderHook(() => useRasterMappingStep('1'));
        act(() => {
          result.current.handleConceptChange(rowIdFor('loam_0-5cm.tif'), 'clay');
        });
        expect(row(result, 'loam_0-5cm.tif (band 2)').conceptId).toBeNull();
      });

      it('carries depth between tiles, whose names hold none', () => {
        setup([{ name: 'loam_tile_1.tif' }, { name: 'loam_tile_2.tif' }]);
        const { result } = renderHook(() => useRasterMappingStep('1'));
        act(() => {
          result.current.handleConceptChange(rowIdFor('loam_tile_1.tif'), 'clay');
          result.current.handleMinDepthChange(rowIdFor('loam_tile_1.tif'), '0');
          result.current.handleMaxDepthChange(rowIdFor('loam_tile_1.tif'), '3');
          result.current.handleMaxDepthChange(rowIdFor('loam_tile_1.tif'), '30');
        });
        expect(row(result, 'loam_tile_2.tif')).toMatchObject({ conceptId: 'clay', minDepth: '0', maxDepth: '30' });
        expect(result.current.isContinueEnabled).toBe(true);
      });

      it('does not carry a property to a row whose depth is missing and comes from its own name', () => {
        setup([{ name: 'loam_0-5cm.tif' }, { name: 'loam_0-6000cm.tif' }]);
        const { result } = renderHook(() => useRasterMappingStep('1'));
        act(() => {
          result.current.handleConceptChange(rowIdFor('loam_0-5cm.tif'), 'clay');
        });
        expect(row(result, 'loam_0-6000cm.tif').conceptId).toBeNull();
        expect(result.current.isContinueEnabled).toBe(true);
      });

      it('keeps the followers of a cleared property mapped, and stops them following', () => {
        setup([{ name: 'loam_0-5cm.tif' }, { name: 'loam_5-15cm.tif' }]);
        const { result } = renderHook(() => useRasterMappingStep('1'));
        act(() => {
          result.current.handleConceptChange(rowIdFor('loam_0-5cm.tif'), 'clay');
        });
        act(() => {
          result.current.handleConceptChange(rowIdFor('loam_0-5cm.tif'), '');
        });
        expect(row(result, 'loam_5-15cm.tif').conceptId).toBe('clay');
        act(() => {
          result.current.handleConceptChange(rowIdFor('loam_0-5cm.tif'), 'sand');
        });
        expect(row(result, 'loam_5-15cm.tif').conceptId).toBe('clay');
      });

      it('carries a reference period to every row as it is typed, and clears it with the source', () => {
        setup([{ name: 'loam_a.tif' }, { name: 'silt_b.tif', bandCount: 2 }]);
        const { result } = renderHook(() => useRasterMappingStep('1'));
        act(() => {
          for (const value of ['2', '20', '202', '2020']) result.current.handleReferencePeriodStartChange(rowIdFor('loam_a.tif'), value);
        });
        expect(result.current.columnMappings.map(m => m.referencePeriodStart)).toEqual(['2020', '2020', '2020']);
        act(() => {
          result.current.handleReferencePeriodStartChange(rowIdFor('loam_a.tif'), '');
        });
        expect(result.current.columnMappings.map(m => m.referencePeriodStart)).toEqual([null, null, null]);
      });

      it('lets a follower keep a value the user gives it, and never replaces a suggested value', () => {
        setup([{ name: 'loam_a.tif' }, { name: 'silt_b.tif' }, { name: 'sand_c_2015.tif' }]);
        const { result } = renderHook(() => useRasterMappingStep('1'));
        act(() => {
          result.current.handleReferencePeriodStartChange(rowIdFor('loam_a.tif'), '2020');
        });
        act(() => {
          result.current.handleReferencePeriodStartChange(rowIdFor('silt_b.tif'), '2019');
        });
        act(() => {
          result.current.handleReferencePeriodStartChange(rowIdFor('loam_a.tif'), '2021');
        });
        expect(row(result, 'silt_b.tif').referencePeriodStart).toBe('2019');
        expect(row(result, 'sand_c_2015.tif').referencePeriodStart).toBe('2015');
      });

      it('keeps additional resources on their own row, and carries the laboratory method only within the series', () => {
        setup([{ name: 'loam_0-5cm.tif' }, { name: 'loam_5-15cm.tif' }, { name: 'silt_x.tif' }]);
        const { result } = renderHook(() => useRasterMappingStep('1'));
        act(() => {
          result.current.handleAdditionalResourcesChange(rowIdFor('loam_0-5cm.tif'), [{ file_id: 'manual' }]);
          result.current.handleDetailChange(rowIdFor('loam_0-5cm.tif'), 'laboratoryMethod', 'ICP-OES');
          result.current.handleLayerDescriptionChange(rowIdFor('loam_0-5cm.tif'), 'Loam');
        });
        expect(row(result, 'loam_0-5cm.tif').additionalResources).toEqual([{ file_id: 'manual' }]);
        expect(row(result, 'loam_5-15cm.tif').additionalResources).toEqual([]);
        expect(row(result, 'silt_x.tif').additionalResources).toEqual([]);
        expect(row(result, 'loam_5-15cm.tif')).toMatchObject({ details: { laboratoryMethod: 'ICP-OES' }, layerDescription: 'Loam' });
        expect(row(result, 'silt_x.tif')).toMatchObject({ details: { laboratoryMethod: null }, layerDescription: null });
      });

      it('never changes the rows of a loaded File', () => {
        setup([{ name: 'loam_a.tif' }, { name: 'silt_b.tif', status: 'LOADED' }]);
        const { result } = renderHook(() => useRasterMappingStep('1'));
        act(() => {
          result.current.handleReferencePeriodStartChange(rowIdFor('loam_a.tif'), '2020');
        });
        expect(row(result, 'silt_b.tif').referencePeriodStart).toBeNull();
      });
    });
  });
});
