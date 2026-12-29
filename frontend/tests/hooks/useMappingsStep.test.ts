import { renderHook, act } from '@testing-library/react';
import { useNavigate } from 'react-router';
import { useMappingsStep } from 'hooks/useMappingsStep';
import { useApiQuery } from 'hooks/useApiQuery';
import { useSoilProperties } from 'hooks/useSoilProperties';
import { useCreateProcedureMutation } from 'hooks/useCreateProcedureMutation';
import { useCreateMappingsMutation } from 'hooks/useCreateMappingsMutation';
import { useCreateJobMutation, useDatasetJobsQuery } from 'hooks/useJobsApi';
import { useUpdateDatasetFileMappingMutation } from 'hooks/useDatasetMutation';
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

const defaultDatasetFileMappings = [{ id: 'dfm-1', fileID: 'file-1' }];

function setupWithColumns(columns: string[], detectedFields?: Record<string, string>, geometryDetected?: boolean) {
  // Stable reference — new array per call would re-trigger the columnMappings useEffect on every render.
  const filesData = [
    {
      metadata: {
        field_names: columns,
        ...(detectedFields ? { detected_fields: detectedFields } : {}),
        ...(geometryDetected !== undefined ? { geometry_detected: geometryDetected } : {}),
      },
    },
  ];
  mockUseApiQuery.mockImplementation(({ endpoint }: { endpoint: string }) => {
    if (endpoint.includes('/files')) return { data: filesData, isLoading: false };
    if (endpoint.includes('dataset-file-mapping')) return { data: defaultDatasetFileMappings, isLoading: false };
    return { data: undefined, isLoading: false };
  });
}

function setupWithEmptyFiles() {
  const filesData: never[] = [];
  mockUseApiQuery.mockImplementation(({ endpoint }: { endpoint: string }) => {
    if (endpoint.includes('/files')) return { data: filesData, isLoading: false };
    if (endpoint.includes('dataset-file-mapping')) return { data: defaultDatasetFileMappings, isLoading: false };
    return { data: undefined, isLoading: false };
  });
}

function setupWithColumnsAndExistingMapping(
  columns: string[],
  dataMapping: Record<string, unknown>,
  detectedFields?: Record<string, string>,
) {
  // Stable references — new arrays on every render would re-trigger the columnMappings useEffect.
  const filesData = [{ metadata: { field_names: columns, ...(detectedFields ? { detected_fields: detectedFields } : {}) } }];
  const mappingsData = [{ data_mapping: dataMapping }];
  mockUseApiQuery.mockImplementation(({ endpoint }: { endpoint: string }) => {
    if (endpoint.includes('/files')) return { data: filesData, isLoading: false };
    if (endpoint.includes('/mappings')) return { data: mappingsData, isLoading: false };
    if (endpoint.includes('dataset-file-mapping')) return { data: defaultDatasetFileMappings, isLoading: false };
    return { data: undefined, isLoading: false };
  });
}

function setupWithDetectedMapping(columns: string[], dataMapping: Record<string, unknown>, detectedMapping: Record<string, unknown>) {
  // Stable references — new arrays on every render would re-trigger the columnMappings useEffect.
  const filesData = [{ metadata: { field_names: columns, detected_mapping: detectedMapping } }];
  const mappingsData = [{ data_mapping: dataMapping }];
  mockUseApiQuery.mockImplementation(({ endpoint }: { endpoint: string }) => {
    if (endpoint.includes('/files')) return { data: filesData, isLoading: false };
    if (endpoint.includes('/mappings')) return { data: mappingsData, isLoading: false };
    if (endpoint.includes('dataset-file-mapping')) return { data: defaultDatasetFileMappings, isLoading: false };
    return { data: undefined, isLoading: false };
  });
}

function setupWithFileStatuses(statuses: string[], dataUpdatedAt = 0) {
  const filesData = statuses.map(status => ({
    status,
    metadata: { field_names: ['col1'], geometry_detected: true },
  }));
  mockUseApiQuery.mockImplementation(({ endpoint }: { endpoint: string }) => {
    if (endpoint.includes('/files')) return { data: filesData, isLoading: false, dataUpdatedAt };
    if (endpoint.includes('dataset-file-mapping')) return { data: defaultDatasetFileMappings, isLoading: false };
    return { data: undefined, isLoading: false };
  });
}

describe('useMappingsStep', () => {
  const mockNavigate = jest.fn();

  beforeEach(() => {
    (useNavigate as jest.Mock).mockReturnValue(mockNavigate);
    mockNavigate.mockClear();
  });

  describe('initial state', () => {
    it('has no expanded rows', () => {
      const { result } = renderHook(() => useMappingsStep('1'));
      expect(result.current.expandedRows.size).toBe(0);
    });
  });

  describe('datasetGisDataType', () => {
    it('returns the dataset gis_datatype', () => {
      (useDataset as jest.Mock).mockReturnValue({ data: { name: 'Mock-dataset', gis_datatype: 'raster' } });
      const { result } = renderHook(() => useMappingsStep('1'));
      expect(result.current.datasetGisDataType).toBe('raster');
    });

    it('is null when the dataset has no gis_datatype', () => {
      (useDataset as jest.Mock).mockReturnValue({ data: { name: 'Mock-dataset' } });
      const { result } = renderHook(() => useMappingsStep('1'));
      expect(result.current.datasetGisDataType).toBeNull();
    });

    it('is null when the dataset has not loaded yet', () => {
      (useDataset as jest.Mock).mockReturnValue({ data: undefined });
      const { result } = renderHook(() => useMappingsStep('1'));
      expect(result.current.datasetGisDataType).toBeNull();
    });
  });

  describe('navigation', () => {
    it('handlePrevious navigates to the soil-data step', () => {
      const { result } = renderHook(() => useMappingsStep('42'));
      act(() => {
        result.current.handlePrevious();
      });
      expect(mockNavigate).toHaveBeenCalledWith('/admin/datasets/edit/42/soil-data');
    });

    it('handleContinue navigates to the preview step when files are already uploaded and mapping is unchanged', async () => {
      // Fast path: all files STAGED + no mapping change → navigate immediately.
      const filesData = [{ metadata: { field_names: [] }, status: 'STAGED' }];
      const mappingsData = [{ data_mapping: {} }];
      mockUseApiQuery.mockImplementation(({ endpoint }: { endpoint: string }) => {
        if (endpoint.includes('/files')) return { data: filesData, isLoading: false };
        if (endpoint.includes('/mappings')) return { data: mappingsData, isLoading: false };
        return { data: undefined, isLoading: false };
      });
      const { result } = renderHook(() => useMappingsStep('42'));
      await act(async () => {
        await result.current.handleContinue();
      });
      expect(mockNavigate).toHaveBeenCalledWith('/admin/datasets/edit/42/preview');
    });

    it('handleSaveAndContinueLater navigates to the datasets list', async () => {
      const { result } = renderHook(() => useMappingsStep('42'));
      await act(async () => {
        await result.current.handleSaveAndContinueLater();
      });
      expect(mockNavigate).toHaveBeenCalledWith('/admin/datasets');
    });

    it('handleContinue creates a file-to-db job for each dataset-file-mapping when mapping has changed', async () => {
      // No existing mapping → isMappingChanged returns true → normal path (save + fire jobs).
      setupWithColumns(['col1']);
      const mockCreateJob = jest.fn().mockResolvedValue({ id: 'job-1' });
      (useCreateJobMutation as jest.Mock).mockReturnValue({ mutateAsync: mockCreateJob });
      const { result } = renderHook(() => useMappingsStep('42'));
      await act(async () => {
        await result.current.handleContinue();
      });
      expect(mockCreateJob).toHaveBeenCalledWith({ dataset_id: '42', type: 'file-to-db', file_id: 'file-1' });
    });

    it('handleContinue creates jobs when files are not yet STAGED even if mapping is unchanged', async () => {
      // Files still PENDING → allFilesUploaded=false → fast-path blocked → jobs must fire.
      const filesData = [{ status: 'PENDING', metadata: { field_names: [] } }];
      const mappingsData = [{ data_mapping: {} }];
      mockUseApiQuery.mockImplementation(({ endpoint }: { endpoint: string }) => {
        if (endpoint.includes('/files')) return { data: filesData, isLoading: false };
        if (endpoint.includes('/mappings')) return { data: mappingsData, isLoading: false };
        if (endpoint.includes('dataset-file-mapping')) return { data: defaultDatasetFileMappings, isLoading: false };
        return { data: undefined, isLoading: false };
      });
      const mockCreateJob = jest.fn().mockResolvedValue({ id: 'job-1' });
      (useCreateJobMutation as jest.Mock).mockReturnValue({ mutateAsync: mockCreateJob });
      const { result } = renderHook(() => useMappingsStep('42'));
      await act(async () => {
        await result.current.handleContinue();
      });
      expect(mockCreateJob).toHaveBeenCalledWith({ dataset_id: '42', type: 'file-to-db', file_id: 'file-1' });
    });
  });

  describe('when only a file needs processing again, with the mapping unchanged', () => {
    const createMapping = jest.fn().mockResolvedValue({ id: 'mapping-1', data_mapping: {} });
    const updateFileMapping = jest.fn();
    const createJob = jest.fn().mockResolvedValue({ id: 'job-1' });
    const ph = { property_id: 'ph', conversion_id: null };

    async function continueWith(mappingIds: Record<string, string | undefined>) {
      (useCreateMappingsMutation as jest.Mock).mockReturnValue({ mutateAsync: createMapping });
      (useUpdateDatasetFileMappingMutation as jest.Mock).mockReturnValue({ mutateAsync: updateFileMapping });
      (useCreateJobMutation as jest.Mock).mockReturnValue({ mutateAsync: createJob });
      const metadata = { field_names: ['ph', 'geom'], geometry_detected: true };
      const data: Record<string, object[]> = {
        '/datasets/1/files': [
          { id: 'a', status: 'STAGED', metadata },
          { id: 'b', status: 'PENDING', metadata },
        ],
        '/datasets/1/mappings': [
          { id: 'marked', data_mapping: { ph, geom: 'geometry', drop_records: [3, 7] } },
          { id: 'plain', data_mapping: { ph, geom: 'geometry' } },
          { id: 'other', data_mapping: { ph: { property_id: 'iron' }, geom: 'geometry' } },
        ],
        '/datasets/1/dataset-file-mapping': Object.entries(mappingIds).map(([fileID, mappingId]) => ({
          id: `dfm-${fileID}`,
          fileID,
          mappingId,
        })),
      };
      mockUseApiQuery.mockImplementation(({ endpoint }: { endpoint: string }) => ({ data: data[endpoint], isLoading: false }));
      const { result } = renderHook(() => useMappingsStep('1'));
      await act(async () => result.current.handleContinue());
    }

    beforeEach(() => [createMapping, updateFileMapping, createJob].forEach(mock => mock.mockClear()));

    it('keeps the mapping of each file, with the records marked for removal in the preview', async () => {
      await continueWith({ a: 'marked', b: 'plain' });

      expect(createMapping).not.toHaveBeenCalled();
      expect(updateFileMapping).not.toHaveBeenCalled();
      expect(createJob.mock.calls.map(([{ file_id }]) => file_id)).toEqual(['a', 'b']);
    });

    it.each([
      ['with no mapping yet', undefined],
      ['mapped in another way', 'other'],
    ])('gives the mapping to a file %s', async (_, mappingId) => {
      await continueWith({ a: 'marked', b: mappingId });

      expect(createMapping).toHaveBeenCalledWith({ ph: { property_id: 'ph' }, geom: 'geometry' });
      expect(updateFileMapping.mock.calls).toEqual([[{ datasetId: '1', datasetFileMappingId: 'dfm-b', mappingId: 'mapping-1' }]]);
    });
  });

  describe('with more files than are sent at a time', () => {
    const metadata = { field_names: ['ph', 'geom'], geometry_detected: true };
    const data: Record<string, object[]> = {
      '/datasets/1/files': Array.from({ length: 25 }, (_, i) => ({ id: `${i}`, status: 'PENDING', metadata })),
      '/datasets/1/dataset-file-mapping': Array.from({ length: 25 }, (_, i) => ({ id: `dfm-${i}`, fileID: `${i}` })),
    };

    afterEach(() => {
      (useUpdateDatasetFileMappingMutation as jest.Mock).mockReturnValue({ mutateAsync: jest.fn() });
      (useCreateJobMutation as jest.Mock).mockReturnValue({ mutateAsync: jest.fn().mockResolvedValue({ id: 'job-1' }) });
    });

    async function continueWith(updateFileMapping: jest.Mock, createJob: jest.Mock) {
      (useUpdateDatasetFileMappingMutation as jest.Mock).mockReturnValue({ mutateAsync: updateFileMapping });
      (useCreateJobMutation as jest.Mock).mockReturnValue({ mutateAsync: createJob });
      (useDatasetJobsQuery as jest.Mock).mockReturnValue({ data: undefined });
      mockUseApiQuery.mockImplementation(({ endpoint }: { endpoint: string }) => ({ data: data[endpoint], isLoading: false }));
      const { result } = renderHook(() => useMappingsStep('1'));
      await act(async () => result.current.handleContinue());
      return result;
    }

    it('saves the mapping of, and stages, every file, ten at a time', async () => {
      let running = 0;
      let most = 0;
      const send = async () => {
        most = Math.max(most, ++running);
        await Promise.resolve();
        running--;
      };
      const updateFileMapping = jest.fn(send);
      const createJob = jest.fn(async ({ file_id }: { file_id: string }) => {
        await send();
        return { id: `job-${file_id}` };
      });
      await continueWith(updateFileMapping, createJob);

      expect(updateFileMapping).toHaveBeenCalledTimes(25);
      expect(createJob).toHaveBeenCalledTimes(25);
      expect(most).toBe(10);
      expect(useDatasetJobsQuery).toHaveBeenLastCalledWith(
        '1',
        Array.from({ length: 25 }, (_, i) => `job-${i}`),
      );
    });

    it('starts no more jobs once one fails to start', async () => {
      const createJob = jest.fn(({ file_id }: { file_id: string }) =>
        file_id === '3' ? Promise.reject(new Error('503')) : Promise.resolve({ id: `job-${file_id}` }),
      );
      const result = await continueWith(jest.fn(), createJob);

      expect(createJob).toHaveBeenCalledTimes(10);
      expect(result.current.isImporting).toBe(false);
    });
  });

  describe('loaded files', () => {
    // Stable references — new arrays on every render would re-trigger the columnMappings useEffect.
    const filesData = [
      { id: 'loaded-file', status: 'LOADED', metadata: { field_names: ['col1'], geometry_detected: true } },
      { id: 'new-file', status: 'PENDING', metadata: { field_names: ['col1'], geometry_detected: true } },
    ];
    const datasetFileMappings = [
      { id: 'dfm-loaded', fileID: 'loaded-file', mappingId: 'mapping-0' },
      { id: 'dfm-new', fileID: 'new-file', mappingId: 'mapping-0' },
    ];

    beforeEach(() => {
      mockUseApiQuery.mockImplementation(({ endpoint }: { endpoint: string }) => {
        if (endpoint.includes('/files')) return { data: filesData, isLoading: false };
        if (endpoint.includes('dataset-file-mapping')) return { data: datasetFileMappings, isLoading: false };
        return { data: undefined, isLoading: false };
      });
    });

    it('handleContinue updates the mapping of, and stages, only the file not loaded yet', async () => {
      const mockUpdate = jest.fn().mockResolvedValue(undefined);
      (useUpdateDatasetFileMappingMutation as jest.Mock).mockReturnValue({ mutateAsync: mockUpdate });
      const mockCreateJob = jest.fn().mockResolvedValue({ id: 'job-1' });
      (useCreateJobMutation as jest.Mock).mockReturnValue({ mutateAsync: mockCreateJob });
      const { result } = renderHook(() => useMappingsStep('42'));

      await act(async () => {
        await result.current.handleContinue();
      });

      expect(mockUpdate).toHaveBeenCalledTimes(1);
      expect(mockUpdate).toHaveBeenCalledWith({ datasetId: '42', datasetFileMappingId: 'dfm-new', mappingId: 'mapping-1' });
      expect(mockCreateJob).toHaveBeenCalledTimes(1);
      expect(mockCreateJob).toHaveBeenCalledWith({ dataset_id: '42', type: 'file-to-db', file_id: 'new-file' });
    });
  });

  describe('isImporting', () => {
    it('is false when no file is ONGOING and handleContinue has not been called', () => {
      setupWithFileStatuses(['PENDING']);
      const { result } = renderHook(() => useMappingsStep('42'));
      expect(result.current.isImporting).toBe(false);
    });

    it('is true when at least one file has ONGOING status', () => {
      setupWithFileStatuses(['ONGOING']);
      const { result } = renderHook(() => useMappingsStep('42'));
      expect(result.current.isImporting).toBe(true);
    });

    it('is true immediately after handleContinue fires before server confirms', async () => {
      setupWithFileStatuses(['PENDING']);
      const { result } = renderHook(() => useMappingsStep('42'));
      await act(async () => {
        await result.current.handleContinue();
      });
      expect(result.current.isImporting).toBe(true);
    });

    describe('when Continue fails', () => {
      // mockReturnValue outlives the test: put back the module defaults, or a rejecting mock leaks
      // into every later test that doesn't set its own.
      afterEach(() => {
        (useUpdateDatasetFileMappingMutation as jest.Mock).mockReturnValue({ mutateAsync: jest.fn() });
        (useCreateJobMutation as jest.Mock).mockReturnValue({ mutateAsync: jest.fn().mockResolvedValue({ id: 'job-1' }) });
      });

      it.each([
        ['saving the mapping', 'update'],
        ['creating a job', 'job'],
      ])('is false again when %s fails, so the step is usable', async (_case, failing) => {
        setupWithFileStatuses(['PENDING']);
        const mockUpdate = jest
          .fn()
          .mockImplementation(() => (failing === 'update' ? Promise.reject(new Error('409')) : Promise.resolve()));
        (useUpdateDatasetFileMappingMutation as jest.Mock).mockReturnValue({ mutateAsync: mockUpdate });
        const mockCreateJob = jest
          .fn()
          .mockImplementation(() => (failing === 'job' ? Promise.reject(new Error('409')) : Promise.resolve({ id: 'job-1' })));
        (useCreateJobMutation as jest.Mock).mockReturnValue({ mutateAsync: mockCreateJob });
        const { result } = renderHook(() => useMappingsStep('42'));

        await act(async () => {
          await result.current.handleContinue();
        });

        expect(result.current.isImporting).toBe(false);
        expect(mockNavigate).not.toHaveBeenCalled();
      });
    });
  });

  describe('auto-redirect', () => {
    it('redirects to preview once all jobs are completed after handleContinue', async () => {
      setupWithFileStatuses(['PENDING']);
      (useDatasetJobsQuery as jest.Mock).mockImplementation((_, ids: string[]) => ({ data: ids.map(id => ({ id, status: 'completed' })) }));
      const { result } = renderHook(() => useMappingsStep('42'));

      await act(async () => {
        await result.current.handleContinue();
      });

      expect(mockNavigate).toHaveBeenCalledWith('/admin/datasets/edit/42/preview');
    });

    it('does not redirect when handleContinue was not called (no active jobs)', async () => {
      setupWithFileStatuses(['STAGED']);
      (useDatasetJobsQuery as jest.Mock).mockImplementation((_, ids: string[]) => ({ data: ids.map(id => ({ id, status: 'completed' })) }));
      renderHook(() => useMappingsStep('42'));
      await act(async () => {});
      expect(mockNavigate).not.toHaveBeenCalled();
    });

    it('does not redirect while jobs are still running', async () => {
      setupWithFileStatuses(['PENDING']);
      (useDatasetJobsQuery as jest.Mock).mockImplementation((_, ids: string[]) => ({ data: ids.map(id => ({ id, status: 'running' })) }));
      const { result } = renderHook(() => useMappingsStep('42'));

      await act(async () => {
        await result.current.handleContinue();
      });

      expect(mockNavigate).not.toHaveBeenCalled();
    });

    it('does not redirect when job query has not yet resolved', async () => {
      setupWithFileStatuses(['PENDING']);
      // data is undefined — filtered out of jobsData, so jobsData.length < activeJobIds.length
      (useDatasetJobsQuery as jest.Mock).mockImplementation(() => ({ data: undefined }));
      const { result } = renderHook(() => useMappingsStep('42'));

      await act(async () => {
        await result.current.handleContinue();
      });

      expect(mockNavigate).not.toHaveBeenCalled();
    });

    it('resets importing state when a job fails without navigating', async () => {
      setupWithFileStatuses(['PENDING']);
      (useDatasetJobsQuery as jest.Mock).mockImplementation((_, ids: string[]) => ({ data: ids.map(id => ({ id, status: 'failed' })) }));
      const { result } = renderHook(() => useMappingsStep('42'));

      await act(async () => {
        await result.current.handleContinue();
      });

      expect(mockNavigate).not.toHaveBeenCalled();
      expect(result.current.isImporting).toBe(false);
    });
  });

  describe('job errors', () => {
    afterEach(() => {
      (useCreateJobMutation as jest.Mock).mockReturnValue({ mutateAsync: jest.fn().mockResolvedValue({ id: 'job-1' }) });
    });

    async function continueAndFail(jobs: Record<string, unknown>[]) {
      setupWithColumns(['depth', 'ph'], { depth: 'depth' }, true);
      // One file, and so one job, per failure
      const fileMappings = jobs.map((_, i) => ({ id: `dfm-${i}`, fileID: `${i}` }));
      const answer = mockUseApiQuery.getMockImplementation()!;
      mockUseApiQuery.mockImplementation(query =>
        query.endpoint.includes('dataset-file-mapping') ? { data: fileMappings, isLoading: false } : answer(query),
      );
      const createJob = jest.fn(({ file_id }: { file_id: string }) => Promise.resolve({ id: `job-${file_id}` }));
      (useCreateJobMutation as jest.Mock).mockReturnValue({ mutateAsync: createJob });
      (useDatasetJobsQuery as jest.Mock).mockReturnValue({
        data: jobs.map((job, i) => ({ id: `job-${i}`, status: 'failed', ...job })),
      });
      const { result } = renderHook(() => useMappingsStep('42'));
      await act(async () => {
        await result.current.handleContinue();
      });
      return result;
    }

    const depthFailure = {
      message: 'Invalid range.',
      data: { errors: [{ code: 'FTD_INVALID_DEPTH_RANGE', params: { column: 'depth' } }] },
    };
    const fileFailure = { message: 'File removed.', data: { errors: [{ code: 'FTD_FILE_NOT_FOUND', params: {} }] } };

    it('shows a failure naming a column on its row, and any other in the banner', async () => {
      const result = await continueAndFail([depthFailure, fileFailure]);

      expect(result.current.jobErrorsByColumn).toEqual({ depth: ['Invalid range.'] });
      expect(result.current.bannerJobErrors).toEqual([{ type: 'error', message: 'File removed.' }]);
    });

    it("drops a row's failure once its concept changes", async () => {
      const result = await continueAndFail([depthFailure]);

      act(() => {
        result.current.handleConceptChange('depth', 'min_depth');
      });

      expect(result.current.jobErrorsByColumn).toEqual({});
    });
  });

  describe('conceptOptionsByColumn', () => {
    it('always includes the hardcoded metadata field options for each column', () => {
      setupWithColumns(['col1']);
      const { result } = renderHook(() => useMappingsStep('1'));
      const codes = result.current.conceptOptionsByColumn['col1'].map(o => o.code);
      expect(codes).toContain('geometry');
      expect(codes).toContain('latitude');
      expect(codes).toContain('longitude');
      expect(codes).toContain('sampling_date');
      expect(codes).toContain('license');
    });

    it('appends soil properties sorted alphabetically after the metadata fields', () => {
      mockUseSoilProperties.mockReturnValue({
        data: [
          { id: 'p1', property_name: 'Zinc', property_acronym: 'Zn', category_id: 'c1', original_units_of_measurement: {} },
          { id: 'p2', property_name: 'Aluminium', property_acronym: 'Al', category_id: 'c1', original_units_of_measurement: {} },
        ],
        isLoading: false,
      });
      setupWithColumns(['col1']);
      const { result } = renderHook(() => useMappingsStep('1'));
      const options = result.current.conceptOptionsByColumn['col1'];
      const metadataCount = 9; // METADATA_FIELD_OPTIONS length
      expect(options[metadataCount]).toEqual({ code: 'p2', name: 'Aluminium' });
      expect(options[metadataCount + 1]).toEqual({ code: 'p1', name: 'Zinc' });
    });

    it('hides a metadata option from other rows once it is selected by one row', () => {
      setupWithColumns(['col1', 'col2']);
      const { result } = renderHook(() => useMappingsStep('1'));
      act(() => {
        result.current.handleConceptChange('col1', 'geometry');
      });
      expect(result.current.conceptOptionsByColumn['col2'].map(o => o.code)).not.toContain('geometry');
    });

    it('keeps the metadata option visible in the row that owns it', () => {
      setupWithColumns(['col1', 'col2']);
      const { result } = renderHook(() => useMappingsStep('1'));
      act(() => {
        result.current.handleConceptChange('col1', 'geometry');
      });
      expect(result.current.conceptOptionsByColumn['col1'].map(o => o.code)).toContain('geometry');
    });

    it('restores a metadata option to all rows when its owning row is cleared', () => {
      setupWithColumns(['col1', 'col2']);
      const { result } = renderHook(() => useMappingsStep('1'));
      act(() => {
        result.current.handleConceptChange('col1', 'geometry');
      });
      act(() => {
        result.current.handleConceptChange('col1', '');
      });
      expect(result.current.conceptOptionsByColumn['col2'].map(o => o.code)).toContain('geometry');
    });
  });

  describe('mergedMappings', () => {
    it('adds new properties from detected_mapping that are absent from existingMappings', () => {
      setupWithDetectedMapping(['col1', 'col2'], { col1: 'geometry' }, { col2: { property_id: 'soil-ph' } });
      const { result } = renderHook(() => useMappingsStep('1'));
      const byName = Object.fromEntries(result.current.columnMappings.map(m => [m.columnName, m]));
      expect(byName['col2'].conceptId).toBe('soil-ph');
    });

    it('does not overwrite existing mapping entries with detected_mapping values', () => {
      setupWithDetectedMapping(['col1'], { col1: 'geometry' }, { col1: { property_id: 'soil-ph' } });
      const { result } = renderHook(() => useMappingsStep('1'));
      const byName = Object.fromEntries(result.current.columnMappings.map(m => [m.columnName, m]));
      expect(byName['col1'].conceptId).toBe('geometry');
    });

    it('adds string metadata entries from detected_mapping', () => {
      setupWithDetectedMapping(['col1', 'col2'], { col1: 'geometry' }, { col2: 'latitude' });
      const { result } = renderHook(() => useMappingsStep('1'));
      const byName = Object.fromEntries(result.current.columnMappings.map(m => [m.columnName, m]));
      expect(byName['col2'].conceptId).toBe('latitude');
    });
  });

  describe('detected_fields pre-population', () => {
    it('pre-populates conceptId from detected_fields when there is no existing mapping', () => {
      setupWithColumns(['lat', 'lon', 'date'], { latitude: 'lat', longitude: 'lon', sampling_date: 'date' });
      const { result } = renderHook(() => useMappingsStep('1'));
      const byName = Object.fromEntries(result.current.columnMappings.map(m => [m.columnName, m]));
      expect(byName['lat'].conceptId).toBe('latitude');
      expect(byName['lon'].conceptId).toBe('longitude');
      expect(byName['date'].conceptId).toBe('sampling_date');
    });

    it('leaves conceptId null for columns not present in detected_fields', () => {
      setupWithColumns(['lat', 'notes'], { latitude: 'lat' });
      const { result } = renderHook(() => useMappingsStep('1'));
      const byName = Object.fromEntries(result.current.columnMappings.map(m => [m.columnName, m]));
      expect(byName['notes'].conceptId).toBeNull();
    });

    it('uses detected_fields for columns not in the existing mapping, but existing entries always win', () => {
      setupWithColumnsAndExistingMapping(['lat', 'lon'], { lat: 'geometry' }, { latitude: 'lat', longitude: 'lon' });
      const { result } = renderHook(() => useMappingsStep('1'));
      const byName = Object.fromEntries(result.current.columnMappings.map(m => [m.columnName, m]));
      // 'lat' is in the existing mapping — its value wins over detected_fields
      expect(byName['lat'].conceptId).toBe('geometry');
      // 'lon' has no existing mapping entry — detected_fields SHOULD apply
      expect(byName['lon'].conceptId).toBe('longitude');
    });
  });

  describe('geometryMessage', () => {
    it('is null when files are not loaded', () => {
      const { result } = renderHook(() => useMappingsStep('1'));
      expect(result.current.geometryMessage).toBeNull();
    });

    it('is null when files array is empty', () => {
      setupWithEmptyFiles();
      const { result } = renderHook(() => useMappingsStep('1'));
      expect(result.current.geometryMessage).toBeNull();
    });

    it('is type info when geometry_detected is true', () => {
      setupWithColumns(['col1'], undefined, true);
      const { result } = renderHook(() => useMappingsStep('1'));
      expect(result.current.geometryMessage?.type).toBe('info');
    });

    it('is type warning when geometry_detected is false and no geometry/lat+lon are mapped', () => {
      setupWithColumns(['col1'], undefined, false);
      const { result } = renderHook(() => useMappingsStep('1'));
      expect(result.current.geometryMessage?.type).toBe('warning');
    });

    it('is null when geometry_detected is false but geometry is mapped', () => {
      setupWithColumns(['geom'], undefined, false);
      const { result } = renderHook(() => useMappingsStep('1'));
      act(() => {
        result.current.handleConceptChange('geom', 'geometry');
      });
      expect(result.current.geometryMessage).toBeNull();
    });

    it('is null when geometry_detected is false but both lat and lon are mapped', () => {
      setupWithColumns(['lat', 'lon'], undefined, false);
      const { result } = renderHook(() => useMappingsStep('1'));
      act(() => {
        result.current.handleConceptChange('lat', 'latitude');
        result.current.handleConceptChange('lon', 'longitude');
      });
      expect(result.current.geometryMessage).toBeNull();
    });

    it('remains warning when geometry_detected is false and only one of lat/lon is mapped', () => {
      setupWithColumns(['lat', 'lon'], undefined, false);
      const { result } = renderHook(() => useMappingsStep('1'));
      act(() => {
        result.current.handleConceptChange('lat', 'latitude');
      });
      expect(result.current.geometryMessage?.type).toBe('warning');
    });

    it('is warning when both geometry and lat/lon are mapped', () => {
      setupWithColumns(['lat', 'lon', 'other'], undefined, false);
      const { result } = renderHook(() => useMappingsStep('1'));
      act(() => {
        result.current.handleConceptChange('lat', 'latitude');
        result.current.handleConceptChange('lon', 'longitude');
        result.current.handleConceptChange('other', 'geometry');
      });
      expect(result.current.geometryMessage?.type).toBe('warning');
    });
  });

  describe('isContinueEnabled', () => {
    it('is false while files are still loading (geometryDetected undefined)', () => {
      const { result } = renderHook(() => useMappingsStep('1'));
      expect(result.current.isContinueEnabled).toBe(false);
    });

    it('is false when files array is empty', () => {
      setupWithEmptyFiles();
      const { result } = renderHook(() => useMappingsStep('1'));
      expect(result.current.isContinueEnabled).toBe(false);
    });

    it('is false when geometry_detected is false and nothing is mapped', () => {
      setupWithColumns(['col1'], undefined, false);
      const { result } = renderHook(() => useMappingsStep('1'));
      expect(result.current.isContinueEnabled).toBe(false);
    });

    it('is false when geometry is detected but no columns are mapped', () => {
      setupWithColumns(['col1'], undefined, true);
      const { result } = renderHook(() => useMappingsStep('1'));
      expect(result.current.isContinueEnabled).toBe(false);
    });

    it('is true when geometry is detected and at least one soil property is mapped', () => {
      setupWithColumns(['col1'], undefined, true);
      const { result } = renderHook(() => useMappingsStep('1'));
      act(() => {
        result.current.handleConceptChange('col1', 'ph');
      });
      expect(result.current.isContinueEnabled).toBe(true);
    });

    it('is false when geometry is detected but only metadata columns are mapped (no soil property)', () => {
      setupWithColumns(['col1'], undefined, true);
      const { result } = renderHook(() => useMappingsStep('1'));
      act(() => {
        result.current.handleConceptChange('col1', 'sampling_date');
      });
      expect(result.current.isContinueEnabled).toBe(false);
    });

    it('is true when geometry_detected is false but geometry is manually mapped and a soil property is mapped', () => {
      setupWithColumns(['geom', 'ph'], undefined, false);
      const { result } = renderHook(() => useMappingsStep('1'));
      act(() => {
        result.current.handleConceptChange('geom', 'geometry');
        result.current.handleConceptChange('ph', 'ph');
      });
      expect(result.current.isContinueEnabled).toBe(true);
    });

    it('is true when geometry_detected is false but both lat and lon are mapped and a soil property is mapped', () => {
      setupWithColumns(['lat', 'lon', 'ph'], undefined, false);
      const { result } = renderHook(() => useMappingsStep('1'));
      act(() => {
        result.current.handleConceptChange('lat', 'latitude');
        result.current.handleConceptChange('lon', 'longitude');
        result.current.handleConceptChange('ph', 'ph');
      });
      expect(result.current.isContinueEnabled).toBe(true);
    });

    it('is false when depth conflicts with a range depth field (even if geometry is satisfied)', () => {
      setupWithColumns(['d', 'min_d', 'geom'], undefined, true);
      const { result } = renderHook(() => useMappingsStep('1'));
      act(() => {
        result.current.handleConceptChange('geom', 'geometry');
        result.current.handleConceptChange('d', 'depth');
        result.current.handleConceptChange('min_d', 'min_depth');
      });
      expect(result.current.isContinueEnabled).toBe(false);
    });
  });

  describe('isSaveEnabled', () => {
    it('is false while files are still loading', () => {
      mockUseApiQuery.mockImplementation(({ endpoint }: { endpoint: string }) => {
        if (endpoint.includes('/files')) return { data: undefined, isLoading: true };
        if (endpoint.includes('dataset-file-mapping')) return { data: defaultDatasetFileMappings, isLoading: false };
        return { data: undefined, isLoading: false };
      });
      const { result } = renderHook(() => useMappingsStep('1'));
      expect(result.current.isSaveEnabled).toBe(false);
    });

    it('is true once loading finishes and geometry/depth conditions are satisfied', () => {
      setupWithColumns(['col1'], undefined, true);
      const { result } = renderHook(() => useMappingsStep('1'));
      expect(result.current.isSaveEnabled).toBe(true);
    });

    it('is false when geometry is missing even after loading finishes', () => {
      setupWithColumns(['col1'], undefined, false);
      const { result } = renderHook(() => useMappingsStep('1'));
      expect(result.current.isSaveEnabled).toBe(false);
    });
  });

  describe('depthConflictMessage', () => {
    it('is null when only depth is mapped', () => {
      setupWithColumns(['d', 'other'], undefined, true);
      const { result } = renderHook(() => useMappingsStep('1'));
      act(() => {
        result.current.handleConceptChange('d', 'depth');
      });
      expect(result.current.depthConflictMessage).toBeNull();
    });

    it('is null when only min_depth and max_depth are mapped', () => {
      setupWithColumns(['min_d', 'max_d'], undefined, true);
      const { result } = renderHook(() => useMappingsStep('1'));
      act(() => {
        result.current.handleConceptChange('min_d', 'min_depth');
        result.current.handleConceptChange('max_d', 'max_depth');
      });
      expect(result.current.depthConflictMessage).toBeNull();
    });

    it('is type warning when depth and min_depth are both mapped', () => {
      setupWithColumns(['d', 'min_d'], undefined, true);
      const { result } = renderHook(() => useMappingsStep('1'));
      act(() => {
        result.current.handleConceptChange('d', 'depth');
        result.current.handleConceptChange('min_d', 'min_depth');
      });
      expect(result.current.depthConflictMessage?.type).toBe('warning');
    });

    it('is type warning when depth and max_depth are both mapped', () => {
      setupWithColumns(['d', 'max_d'], undefined, true);
      const { result } = renderHook(() => useMappingsStep('1'));
      act(() => {
        result.current.handleConceptChange('d', 'depth');
        result.current.handleConceptChange('max_d', 'max_depth');
      });
      expect(result.current.depthConflictMessage?.type).toBe('warning');
    });

    it('is type warning when depth, min_depth, and max_depth are all mapped', () => {
      setupWithColumns(['d', 'min_d', 'max_d'], undefined, true);
      const { result } = renderHook(() => useMappingsStep('1'));
      act(() => {
        result.current.handleConceptChange('d', 'depth');
        result.current.handleConceptChange('min_d', 'min_depth');
        result.current.handleConceptChange('max_d', 'max_depth');
      });
      expect(result.current.depthConflictMessage?.type).toBe('warning');
    });

    it('transitions from depth_conflict to range_depth_missing when only depth is removed, then clears when min_depth is also removed', () => {
      setupWithColumns(['d', 'min_d'], undefined, true);
      const { result } = renderHook(() => useMappingsStep('1'));
      act(() => {
        result.current.handleConceptChange('d', 'depth');
        result.current.handleConceptChange('min_d', 'min_depth');
      });
      expect(result.current.depthConflictMessage?.type).toBe('warning');
      act(() => {
        result.current.handleConceptChange('d', '');
      });
      // min_depth alone is an incomplete pair — still a warning, but range_depth_missing
      expect(result.current.depthConflictMessage?.type).toBe('warning');
      act(() => {
        result.current.handleConceptChange('min_d', '');
      });
      expect(result.current.depthConflictMessage).toBeNull();
    });

    it('is type warning when only min_depth is mapped without max_depth', () => {
      setupWithColumns(['min_d'], undefined, true);
      const { result } = renderHook(() => useMappingsStep('1'));
      act(() => {
        result.current.handleConceptChange('min_d', 'min_depth');
      });
      expect(result.current.depthConflictMessage?.type).toBe('warning');
    });

    it('clears range_depth_missing when the missing pair partner is added', () => {
      setupWithColumns(['min_d', 'max_d'], undefined, true);
      const { result } = renderHook(() => useMappingsStep('1'));
      act(() => {
        result.current.handleConceptChange('min_d', 'min_depth');
      });
      expect(result.current.depthConflictMessage?.type).toBe('warning');
      act(() => {
        result.current.handleConceptChange('max_d', 'max_depth');
      });
      expect(result.current.depthConflictMessage).toBeNull();
    });
  });

  describe('save', () => {
    let mockCreateProcedure: jest.Mock;
    let mockCreateMapping: jest.Mock;

    beforeEach(() => {
      mockCreateProcedure = jest.fn().mockResolvedValue({ id: 'proc-1' });
      mockCreateMapping = jest.fn().mockResolvedValue({ id: 'mapping-1', data_mapping: {} });
      (useCreateProcedureMutation as jest.Mock).mockReturnValue({ mutateAsync: mockCreateProcedure });
      (useCreateMappingsMutation as jest.Mock).mockReturnValue({ mutateAsync: mockCreateMapping });
      setupWithColumns(['col1', 'col2']);
    });

    it('saves a metadata field as a plain string', async () => {
      const { result } = renderHook(() => useMappingsStep('42'));
      act(() => {
        result.current.handleConceptChange('col1', 'geometry');
      });
      await act(async () => {
        await result.current.handleContinue();
      });
      expect(mockCreateMapping).toHaveBeenCalledWith(expect.objectContaining({ col1: 'geometry' }));
      expect(mockCreateProcedure).not.toHaveBeenCalled();
    });

    it('saves a soil property without unit as { property_id }', async () => {
      const { result } = renderHook(() => useMappingsStep('42'));
      act(() => {
        result.current.handleConceptChange('col1', 'soil-ph');
      });
      await act(async () => {
        await result.current.handleContinue();
      });
      expect(mockCreateMapping).toHaveBeenCalledWith(expect.objectContaining({ col1: { property_id: 'soil-ph' } }));
      expect(mockCreateProcedure).not.toHaveBeenCalled();
    });

    it('saves a soil property with unit as { property_id, conversion_id }', async () => {
      const { result } = renderHook(() => useMappingsStep('42'));
      act(() => {
        result.current.handleConceptChange('col1', 'soil-ph');
        result.current.handleUnitChange('col1', 'mg/kg');
      });
      await act(async () => {
        await result.current.handleContinue();
      });
      expect(mockCreateMapping).toHaveBeenCalledWith(expect.objectContaining({ col1: { property_id: 'soil-ph', conversion_id: 'mg/kg' } }));
      expect(mockCreateProcedure).not.toHaveBeenCalled();
    });

    it('creates a procedure and links its id when detail fields are filled', async () => {
      const { result } = renderHook(() => useMappingsStep('42'));
      act(() => {
        result.current.handleConceptChange('col1', 'soil-ph');
        result.current.handleDetailChange('col1', 'technique', 'acid_digestion');
      });
      await act(async () => {
        await result.current.handleContinue();
      });
      expect(mockCreateProcedure).toHaveBeenCalledWith(expect.objectContaining({ technique: 'acid_digestion' }));
      expect(mockCreateMapping).toHaveBeenCalledWith(expect.objectContaining({ col1: { property_id: 'soil-ph', procedure_id: 'proc-1' } }));
    });

    it('excludes unmapped columns from the mapping request', async () => {
      const { result } = renderHook(() => useMappingsStep('42'));
      act(() => {
        result.current.handleConceptChange('col1', 'geometry');
        // col2 intentionally left unmapped
      });
      await act(async () => {
        await result.current.handleContinue();
      });
      const payload = mockCreateMapping.mock.calls[0][0];
      expect(payload).not.toHaveProperty('col2');
    });
  });

  describe('showLoadingPanel', () => {
    beforeEach(() => {
      setupWithFileStatuses(['PENDING']);
      (useDatasetJobsQuery as jest.Mock).mockImplementation((_, ids: string[]) => ({ data: ids.map(id => ({ id, status: 'completed' })) }));
    });

    it('navigates to preview and keeps showLoadingPanel false when dataset gis_datatype is not raster', async () => {
      const { result } = renderHook(() => useMappingsStep('42'));
      await act(async () => {
        await result.current.handleContinue();
      });
      expect(result.current.showLoadingPanel).toBe(false);
      expect(mockNavigate).toHaveBeenCalledWith('/admin/datasets/edit/42/preview');
    });

    it('sets showLoadingPanel to true and does not navigate when dataset gis_datatype is raster', async () => {
      (useDataset as jest.Mock).mockReturnValue({ data: { name: 'Mock-dataset', gis_datatype: 'raster' } });
      const { result } = renderHook(() => useMappingsStep('42'));
      await act(async () => {
        await result.current.handleContinue();
      });
      expect(result.current.showLoadingPanel).toBe(true);
      expect(mockNavigate).not.toHaveBeenCalled();
    });
  });

  describe('leave Ingestion flow', () => {
    it('calls markAsChanged on mount', () => {
      renderHook(() => useMappingsStep('42'));
      expect(mockMarkAsChanged).toHaveBeenCalled();
    });

    it('handleSaveAndContinueLater calls resetChanges', async () => {
      const { result } = renderHook(() => useMappingsStep('42'));
      await act(async () => {
        await result.current.handleSaveAndContinueLater();
      });
      expect(mockResetChanges).toHaveBeenCalled();
    });
  });
});
