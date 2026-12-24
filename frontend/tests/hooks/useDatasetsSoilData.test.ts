import { renderHook, act, waitFor } from '@testing-library/react';
import { useDatasetsSoilData, isRemovable } from 'hooks/useDatasetsSoilData';
import { useFileManagement } from 'hooks/useFileManagement';
import { useApiQuery } from 'hooks/useApiQuery';
import { useCreateDatasetFileMapping, useUpdateDatasetMutation } from 'hooks/useDatasetMutation';
import useIngestionFlow from 'hooks/useIngestionFlow';
import { useDataset } from 'hooks/useDatasets';
import { useNavigate } from 'react-router';
import { useRequest } from '../../src/api-client';

// --- Module mocks -----------------------------------------------------------

jest.mock('react-router', () => ({
  useNavigate: jest.fn(() => jest.fn()),
  useParams: () => ({ id: 'dataset-123' }),
}));

jest.mock('hooks/useFileManagement', () => ({
  useFileManagement: jest.fn(),
}));

jest.mock('hooks/useApiQuery', () => ({
  useApiQuery: jest.fn(),
}));

jest.mock('hooks/useDatasetMutation', () => ({
  useCreateDatasetFileMapping: jest.fn(),
  useUpdateDatasetMutation: jest.fn(() => ({ mutateAsync: jest.fn() })),
}));

jest.mock('hooks/useIngestionStatus', () => ({
  useIngestionStatus: jest.fn(() => ({
    isLoading: false,
    getFurthestStep: jest.fn(() => 'general-info'),
    updateFurthestStep: jest.fn(),
    clearDatasetStatus: jest.fn(),
  })),
}));

jest.mock('hooks/useFileUpload', () => ({
  useFileUpload: jest.fn(() => ({
    fileInputRef: { current: null },
    uploadingFiles: [],
    uploadProgress: {},
    uploadErrors: [],
    uploadWarnings: [],
    handleFiles: jest.fn(),
  })),
}));

const mockInvalidateQueries = jest.fn();
const mockSetQueryData = jest.fn();

// The same object on every render, as the real one: the hook has an effect that depends on it
const mockQueryClient = { invalidateQueries: mockInvalidateQueries, setQueryData: mockSetQueryData };

jest.mock('@tanstack/react-query', () => ({
  useQueryClient: jest.fn(() => mockQueryClient),
}));

jest.mock('../../src/api-client', () => ({
  useRequest: jest.fn(() => ({ request: jest.fn() })),
}));

jest.mock('../../src/configuration/api', () => ({
  BACKEND_BASE_URL: 'http://mocked-backend',
}));

jest.mock('hooks/useIngestionFlow', () => ({
  __esModule: true,
  default: jest.fn(),
}));

jest.mock('hooks/useDatasets', () => ({ useDataset: jest.fn() }));

const mockCreateJob = jest.fn();

jest.mock('hooks/useJobsApi', () => ({
  useCreateJobMutation: jest.fn(() => ({ mutateAsync: mockCreateJob })),
}));

const mockMarkAsChanged = jest.fn();
const mockResetChanges = jest.fn();

// --- Helpers ----------------------------------------------------------------

const useFileManagementMock = useFileManagement as jest.MockedFunction<typeof useFileManagement>;
const useApiQueryMock = useApiQuery as jest.MockedFunction<typeof useApiQuery>;
const useCreateDatasetFileMappingMock = useCreateDatasetFileMapping as jest.MockedFunction<typeof useCreateDatasetFileMapping>;
const useUpdateDatasetMutationMock = useUpdateDatasetMutation as jest.MockedFunction<typeof useUpdateDatasetMutation>;
const useNavigateMock = useNavigate as jest.MockedFunction<typeof useNavigate>;

function buildDefaultMocks(overrides: { deleteFileAndMapping?: jest.Mock; existingFiles?: any[] } = {}) {
  const deleteFileAndMapping = overrides.deleteFileAndMapping ?? jest.fn().mockResolvedValue(undefined);

  useFileManagementMock.mockReturnValue({ deleteFile: jest.fn(), deleteFileAndMapping });
  useCreateDatasetFileMappingMock.mockReturnValue({ mutateAsync: jest.fn() } as any);

  // useApiQuery is called twice in the hook: once for /epsg and once for /datasets/.../files.
  const epsgResult = { data: [], isLoading: false };
  const filesResult = { data: overrides.existingFiles ?? [], isLoading: false };
  useApiQueryMock.mockImplementation(({ endpoint }: { endpoint: string }) => {
    if (endpoint === '/epsg') return epsgResult as any;
    return filesResult as any;
  });
}

function buildSoilDataFile(id: string, name: string, crs: string | null = 'EPSG:4326', error?: string, fieldNames?: string[]) {
  return { id, file: null, name, crs, inferredCrs: undefined, fieldNames, progress: 100, error };
}

// ---------------------------------------------------------------------------

describe('useDatasetsSoilData', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    (useIngestionFlow as jest.Mock).mockReturnValue({
      markAsChanged: mockMarkAsChanged,
      resetChanges: mockResetChanges,
      setIsRaster: jest.fn(),
      isRaster: undefined,
    });
    (useDataset as jest.Mock).mockReturnValue({ data: { name: 'Mock-dataset' } });
  });

  // --- isPreviousEnabled ---------------------------------------------------

  describe('isPreviousEnabled', () => {
    it('is true when there are no files, since an empty list can be saved', () => {
      buildDefaultMocks();
      const { result } = renderHook(() => useDatasetsSoilData());
      expect(result.current.isPreviousEnabled).toBe(true);
    });

    it('is false until the saved files have loaded, so it cannot save an empty list over them', () => {
      buildDefaultMocks();
      useApiQueryMock.mockImplementation(({ endpoint }: { endpoint: string }) =>
        endpoint === '/epsg' ? ({ data: [], isLoading: false } as any) : ({ data: undefined, isLoading: true } as any),
      );
      const { result } = renderHook(() => useDatasetsSoilData());
      expect(result.current.isPreviousEnabled).toBe(false);
    });

    it('is false while the saved files are loaded again, as the cached list may be out of date', () => {
      buildDefaultMocks();
      const files = [{ id: '1', name: 'a.csv', metadata: { epsg: 4326 } }];
      let isFetching = true;
      useApiQueryMock.mockImplementation(({ endpoint }: { endpoint: string }) =>
        endpoint === '/epsg' ? ({ data: [] } as any) : ({ data: files, isLoading: false, isFetching } as any),
      );
      const { result, rerender } = renderHook(() => useDatasetsSoilData());
      expect(result.current.soilDataFiles).toHaveLength(1);
      expect(result.current.isPreviousEnabled).toBe(false);

      isFetching = false;
      rerender();
      expect(result.current.isPreviousEnabled).toBe(true);
    });

    it('is false when a file is missing a crs', async () => {
      buildDefaultMocks({ existingFiles: [{ id: '1', name: 'a.csv', metadata: {} }] });
      const { result } = renderHook(() => useDatasetsSoilData());
      await waitFor(() => expect(result.current.soilDataFiles).toHaveLength(1));
      expect(result.current.isPreviousEnabled).toBe(false);
    });
  });

  // --- isContinueEnabled ---------------------------------------------------

  describe('isContinueEnabled', () => {
    it('is false when there are no files', () => {
      buildDefaultMocks();
      const { result } = renderHook(() => useDatasetsSoilData());
      expect(result.current.isContinueEnabled).toBe(false);
    });

    it('is false when at least one file is missing a crs', () => {
      buildDefaultMocks({
        existingFiles: [
          { id: '1', name: 'a.csv', metadata: {} },
          { id: '2', name: 'b.csv', metadata: {} },
        ],
      });
      const { result } = renderHook(() => useDatasetsSoilData());

      // both files land with crs: null (no user selection yet)
      expect(result.current.isContinueEnabled).toBe(false);
    });

    it('is true when all files have an inferredCrs (but no user-set crs)', async () => {
      buildDefaultMocks({
        existingFiles: [
          { id: '1', name: 'a.csv', metadata: { epsg: 4326 } },
          { id: '2', name: 'b.csv', metadata: { epsg: 27700 } },
        ],
      });
      const { result } = renderHook(() => useDatasetsSoilData());

      await waitFor(() => {
        expect(result.current.isContinueEnabled).toBe(true);
      });
    });

    it('is true when all files have a crs and no errors', async () => {
      buildDefaultMocks();
      const { result } = renderHook(() => useDatasetsSoilData());

      act(() => {
        const { useFileUpload } = jest.requireMock('hooks/useFileUpload');
        const onFileUploaded = useFileUpload.mock.calls[0][0];
        onFileUploaded(buildSoilDataFile('1', 'a.csv', 'EPSG:4326'));
        onFileUploaded(buildSoilDataFile('2', 'b.csv', 'EPSG:27700'));
      });

      await waitFor(() => {
        expect(result.current.isContinueEnabled).toBe(true);
      });
    });

    // A raster's own coordinate system can name no EPSG code. GDAL reprojects it from the file's
    // WKT, so there is nothing for the user to add and nothing in the EPSG list that could say it.
    it('is true when a raster declares a custom CRS with no EPSG code', async () => {
      buildDefaultMocks({
        existingFiles: [{ id: '1', name: 'a.tif', metadata: { is_raster: true, wkt: 'PROJCRS["custom",...]' } }],
      });
      const { result } = renderHook(() => useDatasetsSoilData());

      await waitFor(() => {
        expect(result.current.soilDataFiles[0]).toMatchObject({ hasCustomCrs: true, inferredCrs: undefined });
        expect(result.current.isContinueEnabled).toBe(true);
      });
    });

    // A recognised CRS reports both fields; the EPSG code is what the pipeline acts on, so the
    // file is not a "custom CRS" case at all.
    it('does not treat a raster carrying both an EPSG code and a WKT as a custom CRS', async () => {
      buildDefaultMocks({
        existingFiles: [
          { id: '1', name: 'a.tif', metadata: { is_raster: true, epsg: 3857, wkt: 'PROJCRS["WGS 84 / Pseudo-Mercator",...]' } },
        ],
      });
      const { result } = renderHook(() => useDatasetsSoilData());

      await waitFor(() => {
        expect(result.current.soilDataFiles[0]).toMatchObject({ hasCustomCrs: false, inferredCrs: 'EPSG:3857' });
        expect(result.current.isContinueEnabled).toBe(true);
      });
    });

    it('is false when a file declares no CRS at all', async () => {
      buildDefaultMocks({
        existingFiles: [{ id: '1', name: 'a.tif', metadata: { is_raster: true } }],
      });
      const { result } = renderHook(() => useDatasetsSoilData());

      await waitFor(() => {
        expect(result.current.soilDataFiles[0]).toMatchObject({ hasCustomCrs: false, inferredCrs: undefined });
      });
      expect(result.current.isContinueEnabled).toBe(false);
    });

    // A CRS chosen earlier loads back as the user's, not as a detected one, so it can still be changed
    it('is true when a file carries a CRS the user supplied earlier, and leaves it editable', async () => {
      buildDefaultMocks({
        existingFiles: [{ id: '1', name: 'a.csv', metadata: { epsg: 32632, crs_source: 'supplied' } }],
      });
      const { result } = renderHook(() => useDatasetsSoilData());

      await waitFor(() => {
        expect(result.current.soilDataFiles[0]).toMatchObject({ crs: null, suppliedCrs: 'EPSG:32632', inferredCrs: undefined });
        expect(result.current.isContinueEnabled).toBe(true);
      });
    });

    it('is false for a raster with no georeferencing, whatever its CRS', async () => {
      buildDefaultMocks({
        existingFiles: [{ id: '1', name: 'a.tif', metadata: { is_raster: true, epsg: 4326, georeference: null } }],
      });
      const { result } = renderHook(() => useDatasetsSoilData());

      await waitFor(() => {
        expect(result.current.soilDataFiles[0].error).toBeTruthy();
      });
      expect(result.current.isContinueEnabled).toBe(false);
    });

    it('does not flag a raster uploaded before georeferences were recorded', async () => {
      buildDefaultMocks({
        existingFiles: [{ id: '1', name: 'a.tif', metadata: { is_raster: true, epsg: 4326 } }],
      });
      const { result } = renderHook(() => useDatasetsSoilData());

      await waitFor(() => {
        expect(result.current.soilDataFiles[0]).toMatchObject({ isUngeoreferencedRaster: false, error: null });
        expect(result.current.isContinueEnabled).toBe(true);
      });
    });

    it('is false when files have mismatched fieldNames even if all have a crs', async () => {
      buildDefaultMocks({
        existingFiles: [
          { id: '1', name: 'a.csv', metadata: { epsg: 4326, field_names: ['col1', 'col2'] } },
          { id: '2', name: 'b.csv', metadata: { epsg: 4326, field_names: ['col1', 'col3'] } },
        ],
      });
      const { result } = renderHook(() => useDatasetsSoilData());

      await waitFor(() => {
        expect(result.current.isContinueEnabled).toBe(false);
      });
    });
  });

  // --- consistency error annotation ----------------------------------------

  describe('structure inconsistency errors', () => {
    it('sets error on files whose fieldNames differ from the first file', async () => {
      buildDefaultMocks({
        existingFiles: [
          { id: '1', name: 'a.csv', metadata: { epsg: 4326, field_names: ['col1', 'col2'] } },
          { id: '2', name: 'b.csv', metadata: { epsg: 4326, field_names: ['col1', 'col3'] } },
        ],
      });
      const { result } = renderHook(() => useDatasetsSoilData());

      await waitFor(() => {
        expect(result.current.soilDataFiles[0].error).toBeNull();
        expect(result.current.soilDataFiles[1].error).toBeTruthy();
      });
    });

    it('sets no error when all files have matching fieldNames', async () => {
      buildDefaultMocks({
        existingFiles: [
          { id: '1', name: 'a.csv', metadata: { epsg: 4326, field_names: ['col1', 'col2'] } },
          { id: '2', name: 'b.csv', metadata: { epsg: 4326, field_names: ['col2', 'col1'] } },
        ],
      });
      const { result } = renderHook(() => useDatasetsSoilData());

      await waitFor(() => {
        expect(result.current.soilDataFiles.every(f => !f.error)).toBe(true);
      });
    });

    it('sets no error on a single file (no master comparison possible)', async () => {
      buildDefaultMocks({
        existingFiles: [{ id: '1', name: 'a.csv', metadata: { epsg: 4326, field_names: ['col1', 'col2'] } }],
      });
      const { result } = renderHook(() => useDatasetsSoilData());

      await waitFor(() => {
        expect(result.current.soilDataFiles[0].error).toBeNull();
      });
    });

    it('does not set error when a file has no fieldNames yet', async () => {
      buildDefaultMocks({
        existingFiles: [
          { id: '1', name: 'a.csv', metadata: { epsg: 4326, field_names: ['col1', 'col2'] } },
          { id: '2', name: 'b.csv', metadata: { epsg: 4326 } }, // no field_names
        ],
      });
      const { result } = renderHook(() => useDatasetsSoilData());

      await waitFor(() => {
        expect(result.current.soilDataFiles[1].error).toBeNull();
      });
    });

    it('populates missingFields and extraFields on inconsistent files', async () => {
      buildDefaultMocks({
        existingFiles: [
          { id: '1', name: 'a.csv', metadata: { epsg: 4326, field_names: ['col1', 'col2', 'col3'] } },
          { id: '2', name: 'b.csv', metadata: { epsg: 4326, field_names: ['col1', 'col4'] } },
        ],
      });
      const { result } = renderHook(() => useDatasetsSoilData());

      await waitFor(() => {
        const file = result.current.soilDataFiles[1];
        expect(file.missingFields).toEqual(expect.arrayContaining(['col2', 'col3']));
        expect(file.extraFields).toEqual(['col4']);
      });
    });

    it('clears missingFields and extraFields on consistent files', async () => {
      buildDefaultMocks({
        existingFiles: [
          { id: '1', name: 'a.csv', metadata: { epsg: 4326, field_names: ['col1', 'col2'] } },
          { id: '2', name: 'b.csv', metadata: { epsg: 4326, field_names: ['col2', 'col1'] } },
        ],
      });
      const { result } = renderHook(() => useDatasetsSoilData());

      await waitFor(() => {
        expect(result.current.soilDataFiles[1].missingFields).toBeUndefined();
        expect(result.current.soilDataFiles[1].extraFields).toBeUndefined();
      });
    });

    it('re-evaluates errors when the master file is removed', async () => {
      buildDefaultMocks({
        existingFiles: [
          { id: '1', name: 'a.csv', metadata: { epsg: 4326, field_names: ['col1', 'col2'] } },
          { id: '2', name: 'b.csv', metadata: { epsg: 4326, field_names: ['col1', 'col3'] } },
          { id: '3', name: 'c.csv', metadata: { epsg: 4326, field_names: ['col1', 'col3'] } },
        ],
      });
      const { result } = renderHook(() => useDatasetsSoilData());

      // Initially file '2' and '3' are inconsistent with master '1'
      await waitFor(() => {
        expect(result.current.soilDataFiles[1].error).toBeTruthy();
        expect(result.current.soilDataFiles[2].error).toBeTruthy();
      });

      // Remove the master; '2' becomes the new master, '3' matches it → no errors
      await act(async () => {
        await result.current.removeFile('1');
      });

      await waitFor(() => {
        expect(result.current.soilDataFiles).toHaveLength(2);
        expect(result.current.soilDataFiles[0].error).toBeNull(); // new master
        expect(result.current.soilDataFiles[1].error).toBeNull(); // matches new master
      });
    });
  });

  // --- useEffect (existing files) ------------------------------------------

  describe('when existing files are loaded from the backend', () => {
    it('maps FileDescriptor[] into SoilDataFile[] with the correct shape', async () => {
      buildDefaultMocks({
        existingFiles: [
          { id: 'f1', name: 'soil.csv', metadata: { epsg: 4326, field_names: ['lat', 'lon'] } },
          { id: 'f2', name: 'geo.geojson', metadata: {} },
        ],
      });

      const { result } = renderHook(() => useDatasetsSoilData());

      await waitFor(() => {
        expect(result.current.soilDataFiles).toEqual([
          {
            id: 'f1',
            file: null,
            name: 'soil.csv',
            crs: null,
            inferredCrs: 'EPSG:4326',
            hasCustomCrs: false,
            fieldNames: ['lat', 'lon'],
            isLoaded: false,
            isUngeoreferencedRaster: false,
            progress: 100,
            error: null,
          },
          {
            id: 'f2',
            file: null,
            name: 'geo.geojson',
            crs: null,
            inferredCrs: undefined,
            hasCustomCrs: false,
            fieldNames: undefined,
            isLoaded: false,
            isUngeoreferencedRaster: false,
            progress: 100,
            error: null,
          },
        ]);
      });
    });

    it('filters out null entries from the backend response', async () => {
      buildDefaultMocks({
        existingFiles: [
          { id: 'f1', name: 'soil.csv', metadata: {} },
          null, // backend sometimes returns nulls
        ],
      });

      const { result } = renderHook(() => useDatasetsSoilData());

      await waitFor(() => {
        expect(result.current.soilDataFiles).toHaveLength(1);
        expect(result.current.soilDataFiles[0].id).toBe('f1');
      });
    });
  });

  // --- mixed data types -----------------------------------------------------

  it('discards files of the other data type with one message for all of them', async () => {
    const deleteFileAndMapping = jest.fn().mockResolvedValue(undefined);
    buildDefaultMocks({ deleteFileAndMapping });
    const { result } = renderHook(() => useDatasetsSoilData());

    await act(async () => {
      const { useFileUpload } = jest.requireMock('hooks/useFileUpload');
      const onFileUploaded = useFileUpload.mock.calls[0][0];
      await onFileUploaded({ ...buildSoilDataFile('1', 'a.csv'), isRaster: false });
      await Promise.all(['2', '3'].map(id => onFileUploaded({ ...buildSoilDataFile(id, `${id}.tif`), isRaster: true })));
    });

    expect(deleteFileAndMapping).toHaveBeenCalledTimes(2);
    expect(result.current.soilDataFiles.map(f => f.id)).toEqual(['1']);
    expect(result.current.uploadErrors).toHaveLength(1);
  });

  // --- clearAll ------------------------------------------------------------

  describe('clearAll', () => {
    it('removes all successfully deleted files from the UI', async () => {
      const deleteFileAndMapping = jest.fn().mockResolvedValue(undefined);
      buildDefaultMocks({ deleteFileAndMapping });
      const { result } = renderHook(() => useDatasetsSoilData());

      act(() => {
        const { useFileUpload } = jest.requireMock('hooks/useFileUpload');
        const onFileUploaded = useFileUpload.mock.calls[0][0];
        onFileUploaded(buildSoilDataFile('1', 'a.csv'));
        onFileUploaded(buildSoilDataFile('2', 'b.csv'));
      });

      await act(async () => {
        await result.current.clearAll();
      });

      expect(deleteFileAndMapping).toHaveBeenCalledTimes(2);
      expect(result.current.soilDataFiles).toHaveLength(0);
    });

    it('keeps files in the UI whose deletion failed', async () => {
      const deleteFileAndMapping = jest
        .fn()
        .mockResolvedValueOnce(undefined) // file '1' succeeds
        .mockRejectedValueOnce(new Error('server error')); // file '2' fails

      buildDefaultMocks({ deleteFileAndMapping });
      const { result } = renderHook(() => useDatasetsSoilData());

      act(() => {
        const { useFileUpload } = jest.requireMock('hooks/useFileUpload');
        const onFileUploaded = useFileUpload.mock.calls[0][0];
        onFileUploaded(buildSoilDataFile('1', 'a.csv'));
        onFileUploaded(buildSoilDataFile('2', 'b.csv'));
      });

      await act(async () => {
        await result.current.clearAll();
      });

      // only file '2' should remain since its deletion failed
      await waitFor(() => {
        expect(result.current.soilDataFiles).toHaveLength(1);
        expect(result.current.soilDataFiles[0].id).toBe('2');
      });
    });

    it('hides saved files without deleting them until save', async () => {
      const deleteFileAndMapping = jest.fn().mockResolvedValue(undefined);
      buildDefaultMocks({ deleteFileAndMapping, existingFiles: [{ id: 'saved', name: 'a.csv', metadata: { epsg: 4326 } }] });
      const { result } = renderHook(() => useDatasetsSoilData());
      await waitFor(() => expect(result.current.soilDataFiles).toHaveLength(1));

      act(() => {
        const { useFileUpload } = jest.requireMock('hooks/useFileUpload');
        useFileUpload.mock.calls[0][0](buildSoilDataFile('uploaded', 'b.csv'));
      });
      await act(async () => {
        await result.current.clearAll();
      });

      expect(result.current.soilDataFiles).toHaveLength(0);
      expect(deleteFileAndMapping).toHaveBeenCalledTimes(1);
      expect(deleteFileAndMapping).toHaveBeenCalledWith('uploaded');

      await act(async () => {
        await result.current.handleSaveAndContinueLater();
      });

      expect(deleteFileAndMapping).toHaveBeenCalledWith('saved');
    });
  });

  // --- removing saved files -----------------------------------------------

  describe('removeFile — saved files', () => {
    const existingFiles = [{ id: 'saved', name: 'a.csv', metadata: { epsg: 4326 } }];

    afterEach(() => {
      useNavigateMock.mockImplementation(() => jest.fn());
    });

    it('hides a saved file without deleting it, so leaving without saving keeps it', async () => {
      const deleteFileAndMapping = jest.fn().mockResolvedValue(undefined);
      buildDefaultMocks({ deleteFileAndMapping, existingFiles });
      const { result } = renderHook(() => useDatasetsSoilData());
      await waitFor(() => expect(result.current.soilDataFiles).toHaveLength(1));

      await act(async () => {
        await result.current.removeFile('saved');
      });

      expect(result.current.soilDataFiles).toHaveLength(0);
      expect(deleteFileAndMapping).not.toHaveBeenCalled();
    });

    it('deletes a file uploaded in this visit at once', async () => {
      const deleteFileAndMapping = jest.fn().mockResolvedValue(undefined);
      buildDefaultMocks({ deleteFileAndMapping, existingFiles });
      const { result } = renderHook(() => useDatasetsSoilData());
      await waitFor(() => expect(result.current.soilDataFiles).toHaveLength(1));

      act(() => {
        const { useFileUpload } = jest.requireMock('hooks/useFileUpload');
        useFileUpload.mock.calls[0][0](buildSoilDataFile('uploaded', 'b.csv'));
      });
      await act(async () => {
        await result.current.removeFile('uploaded');
      });

      expect(deleteFileAndMapping).toHaveBeenCalledWith('uploaded');
    });

    it('deletes the removed file on save, then navigates', async () => {
      const deleteFileAndMapping = jest.fn().mockResolvedValue(undefined);
      buildDefaultMocks({ deleteFileAndMapping, existingFiles });
      const navigateSpy = jest.fn();
      useNavigateMock.mockReturnValue(navigateSpy);
      const { result } = renderHook(() => useDatasetsSoilData());
      await waitFor(() => expect(result.current.soilDataFiles).toHaveLength(1));

      await act(async () => {
        await result.current.removeFile('saved');
      });
      await act(async () => {
        await result.current.handleContinue();
      });

      expect(deleteFileAndMapping).toHaveBeenCalledWith('saved');
      expect(navigateSpy).toHaveBeenCalledWith(expect.stringContaining('/mappings'));
    });

    it('saves nothing else and stays on the step when the deletion fails, then retries it on the next save', async () => {
      const deleteFileAndMapping = jest.fn().mockRejectedValueOnce(new Error('dataset has a job queued')).mockResolvedValueOnce(undefined);
      buildDefaultMocks({ deleteFileAndMapping, existingFiles });
      const updateDataset = jest.fn();
      useUpdateDatasetMutationMock.mockReturnValue({ mutateAsync: updateDataset } as any);
      const navigateSpy = jest.fn();
      useNavigateMock.mockReturnValue(navigateSpy);
      const { result } = renderHook(() => useDatasetsSoilData());
      await waitFor(() => expect(result.current.soilDataFiles).toHaveLength(1));

      await act(async () => {
        await result.current.removeFile('saved');
      });
      await act(async () => {
        await result.current.handleContinue();
      });

      expect(updateDataset).not.toHaveBeenCalled();
      expect(mockResetChanges).not.toHaveBeenCalled();
      expect(navigateSpy).not.toHaveBeenCalled();
      expect(result.current.soilDataFiles).toHaveLength(0);
      expect(result.current.isSaving).toBe(false);

      await act(async () => {
        await result.current.handleContinue();
      });

      expect(deleteFileAndMapping).toHaveBeenCalledTimes(2);
      expect(updateDataset).toHaveBeenCalled();
      expect(navigateSpy).toHaveBeenCalledWith(expect.stringContaining('/mappings'));
    });
  });

  // --- adding files to the dataset -------------------------------------------

  describe('handleSave — new files', () => {
    const upload = (ids: string[]) => {
      const { useFileUpload } = jest.requireMock('hooks/useFileUpload');
      const onFileUploaded = useFileUpload.mock.calls[0][0];
      act(() => ids.forEach(id => onFileUploaded(buildSoilDataFile(id, `${id}.csv`))));
    };

    afterEach(() => {
      useNavigateMock.mockImplementation(() => jest.fn());
    });

    it('stays on the step when a file cannot be added, then retries only that one', async () => {
      const deleteFileAndMapping = jest.fn().mockResolvedValue(undefined);
      buildDefaultMocks({ deleteFileAndMapping });
      const createFileMapping = jest
        .fn()
        .mockResolvedValueOnce({ id: 'dfm-1' })
        .mockRejectedValueOnce(new Error('timeout'))
        .mockResolvedValueOnce({ id: 'dfm-2' });
      useCreateDatasetFileMappingMock.mockReturnValue({ mutateAsync: createFileMapping } as any);
      const updateDataset = jest.fn();
      useUpdateDatasetMutationMock.mockReturnValue({ mutateAsync: updateDataset } as any);
      const navigateSpy = jest.fn();
      useNavigateMock.mockReturnValue(navigateSpy);
      const { result } = renderHook(() => useDatasetsSoilData());
      upload(['1', '2']);

      await act(async () => result.current.handleContinue());
      expect(updateDataset).not.toHaveBeenCalled();
      expect(mockResetChanges).not.toHaveBeenCalled();
      expect(navigateSpy).not.toHaveBeenCalled();
      expect(result.current.soilDataFiles).toHaveLength(2);

      await act(async () => result.current.handleContinue());
      expect(createFileMapping.mock.calls.map(([{ fileID }]) => fileID)).toEqual(['1', '2', '2']);
      expect(mockResetChanges).toHaveBeenCalledTimes(1);
      expect(navigateSpy).toHaveBeenCalledWith(expect.stringContaining('/mappings'));
    });

    it('has the file lists loaded again on the next visit when only some files could be added', async () => {
      buildDefaultMocks();
      const createFileMapping = jest.fn().mockResolvedValueOnce({ id: 'dfm-1' }).mockRejectedValueOnce(new Error('timeout'));
      useCreateDatasetFileMappingMock.mockReturnValue({ mutateAsync: createFileMapping } as any);
      const { result, unmount } = renderHook(() => useDatasetsSoilData());
      upload(['1', '2']);

      await act(async () => result.current.handleContinue());
      // Not during the visit: a refetch would drop the file still to add
      expect(mockInvalidateQueries).not.toHaveBeenCalled();

      unmount();
      expect(mockInvalidateQueries.mock.calls).toEqual([
        [{ queryKey: ['datasets', 'dataset-123', 'files'], refetchType: 'none' }],
        [{ queryKey: ['datasets', 'dataset-123', 'dataset-file-mapping'], refetchType: 'none' }],
      ]);
    });

    it('adds a few files at a time', async () => {
      buildDefaultMocks();
      const pending: (() => void)[] = [];
      const createFileMapping = jest.fn(() => new Promise<void>(resolve => pending.push(resolve)));
      useCreateDatasetFileMappingMock.mockReturnValue({ mutateAsync: createFileMapping } as any);
      const { result } = renderHook(() => useDatasetsSoilData());
      upload(Array.from({ length: 12 }, (_, i) => `${i}`));

      await act(async () => void result.current.handleContinue());
      expect(createFileMapping).toHaveBeenCalledTimes(10);

      await act(async () => pending.splice(0).forEach(resolve => resolve()));
      expect(createFileMapping).toHaveBeenCalledTimes(12);
      await act(async () => pending.splice(0).forEach(resolve => resolve()));
      expect(result.current.isSaving).toBe(false);
    });
  });

  // --- isRaster / data format validation ------------------------------------

  describe('loaded files', () => {
    const loadedVector = { id: 'loaded-vector', name: 'a.csv', status: 'LOADED', metadata: { epsg: 4326, is_raster: false } };
    const loadedRaster = {
      id: 'loaded-raster',
      name: 'a.tif',
      status: 'LOADED',
      metadata: { epsg: 4326, is_raster: true, raster_bands: [] },
    };
    const pendingVector = { id: 'pending-vector', name: 'b.csv', status: 'PENDING', metadata: { epsg: 4326, is_raster: false } };

    it('offers no removal for a loaded vector file', async () => {
      const deleteFileAndMapping = jest.fn().mockResolvedValue(undefined);
      buildDefaultMocks({ deleteFileAndMapping, existingFiles: [loadedVector] });
      const { result } = renderHook(() => useDatasetsSoilData());
      await waitFor(() => expect(result.current.soilDataFiles).toHaveLength(1));

      expect(isRemovable(result.current.soilDataFiles[0])).toBe(false);
      await act(async () => {
        await result.current.removeFile('loaded-vector');
      });
      await act(async () => {
        await result.current.handleSaveAndContinueLater();
      });

      expect(result.current.soilDataFiles.map(f => f.id)).toEqual(['loaded-vector']);
      expect(deleteFileAndMapping).not.toHaveBeenCalled();
    });

    it('clearAll leaves a loaded vector file in place', async () => {
      buildDefaultMocks({ existingFiles: [loadedVector, pendingVector] });
      const { result } = renderHook(() => useDatasetsSoilData());
      await waitFor(() => expect(result.current.soilDataFiles).toHaveLength(2));

      await act(async () => {
        await result.current.clearAll();
      });

      expect(result.current.soilDataFiles.map(f => f.id)).toEqual(['loaded-vector']);
    });

    it('asks for confirmation before removing a loaded raster file of a published dataset', async () => {
      (useDataset as jest.Mock).mockReturnValue({ data: { name: 'Mock-dataset', status: 'PUBLISHED' } });
      buildDefaultMocks({ existingFiles: [loadedRaster] });
      const { result } = renderHook(() => useDatasetsSoilData());
      await waitFor(() => expect(result.current.soilDataFiles).toHaveLength(1));

      await act(async () => {
        await result.current.removeFile('loaded-raster');
      });
      expect(result.current.removalToConfirm).toEqual(['loaded-raster']);
      expect(result.current.soilDataFiles).toHaveLength(1);

      await act(async () => {
        await result.current.confirmRemoval();
      });
      expect(result.current.removalToConfirm).toBeNull();
      expect(result.current.soilDataFiles).toHaveLength(0);
    });

    it('keeps a loaded raster file when its removal is cancelled', async () => {
      (useDataset as jest.Mock).mockReturnValue({ data: { name: 'Mock-dataset', status: 'LOADED' } });
      buildDefaultMocks({ existingFiles: [loadedRaster] });
      const { result } = renderHook(() => useDatasetsSoilData());
      await waitFor(() => expect(result.current.soilDataFiles).toHaveLength(1));

      await act(async () => {
        await result.current.removeFile('loaded-raster');
      });
      act(() => {
        result.current.cancelRemoval();
      });

      expect(result.current.removalToConfirm).toBeNull();
      expect(result.current.soilDataFiles).toHaveLength(1);
    });

    describe('on save', () => {
      const pendingRaster = {
        id: 'pending-raster',
        name: 'b.tif',
        status: 'PENDING',
        metadata: { epsg: 4326, is_raster: true, raster_bands: [] },
      };

      beforeEach(() => {
        mockCreateJob.mockReset().mockResolvedValue({ id: 'job-1' });
        (useDataset as jest.Mock).mockReturnValue({ data: { name: 'Mock-dataset', status: 'PUBLISHED' } });
      });

      it('queues a raster-load to remove a loaded raster file when no file is left to map', async () => {
        buildDefaultMocks({ existingFiles: [loadedRaster] });
        const { result } = renderHook(() => useDatasetsSoilData());
        await waitFor(() => expect(result.current.soilDataFiles).toHaveLength(1));

        await act(async () => {
          await result.current.removeFile('loaded-raster');
        });
        await act(async () => {
          await result.current.confirmRemoval();
        });
        await act(async () => {
          await result.current.handleSaveAndContinueLater();
        });

        expect(mockCreateJob).toHaveBeenCalledWith({ type: 'raster-load', dataset_id: 'dataset-123' });
      });

      it('leaves the raster-load to the mappings step when a file is still to map', async () => {
        buildDefaultMocks({ existingFiles: [loadedRaster, pendingRaster] });
        const { result } = renderHook(() => useDatasetsSoilData());
        await waitFor(() => expect(result.current.soilDataFiles).toHaveLength(2));

        await act(async () => {
          await result.current.removeFile('loaded-raster');
        });
        await act(async () => {
          await result.current.confirmRemoval();
        });
        await act(async () => {
          await result.current.handleSaveAndContinueLater();
        });

        expect(mockCreateJob).not.toHaveBeenCalled();
      });
    });
  });

  describe('onFileUploaded — data format validation', () => {
    let mockSetIsRaster: jest.Mock;

    beforeEach(() => {
      mockSetIsRaster = jest.fn();
      (useIngestionFlow as jest.Mock).mockReturnValue({
        markAsChanged: mockMarkAsChanged,
        resetChanges: mockResetChanges,
        setIsRaster: mockSetIsRaster,
        isRaster: undefined,
      });
      buildDefaultMocks({ deleteFileAndMapping: jest.fn().mockResolvedValue(undefined) });
    });

    function uploadFile(file: ReturnType<typeof buildSoilDataFile> & { isRaster?: boolean }) {
      const { useFileUpload } = jest.requireMock('hooks/useFileUpload');
      const onFileUploaded = useFileUpload.mock.calls[0][0];
      onFileUploaded(file);
    }

    it('calls setIsRaster with the first uploaded file isRaster value', () => {
      renderHook(() => useDatasetsSoilData());
      act(() => {
        uploadFile({ ...buildSoilDataFile('1', 'raster.tif'), isRaster: true });
      });
      expect(mockSetIsRaster).toHaveBeenCalledWith(true);
    });

    it('accepts a second file whose isRaster matches the established format', () => {
      const { result } = renderHook(() => useDatasetsSoilData());
      act(() => {
        uploadFile({ ...buildSoilDataFile('1', 'raster1.tif'), isRaster: true });
        uploadFile({ ...buildSoilDataFile('2', 'raster2.tif'), isRaster: true });
      });
      expect(result.current.soilDataFiles).toHaveLength(2);
      expect(result.current.uploadErrors).toHaveLength(0);
    });

    it('discards a file with a different isRaster than established and adds an error', async () => {
      const deleteFileAndMapping = jest.fn().mockResolvedValue(undefined);
      buildDefaultMocks({ deleteFileAndMapping });
      const { result } = renderHook(() => useDatasetsSoilData());
      act(() => {
        uploadFile({ ...buildSoilDataFile('1', 'layer.csv'), isRaster: false });
        uploadFile({ ...buildSoilDataFile('2', 'raster.tif'), isRaster: true });
      });
      await waitFor(() => {
        expect(result.current.soilDataFiles).toHaveLength(1);
        expect(deleteFileAndMapping).toHaveBeenCalledWith('2');
        expect(result.current.uploadErrors.length).toBeGreaterThan(0);
      });
    });

    it('accepts a file with isRaster: undefined regardless of established format', () => {
      const { result } = renderHook(() => useDatasetsSoilData());
      act(() => {
        uploadFile({ ...buildSoilDataFile('1', 'layer.csv'), isRaster: false });
        uploadFile({ ...buildSoilDataFile('2', 'unknown.gpkg'), isRaster: undefined });
      });
      expect(result.current.soilDataFiles).toHaveLength(2);
    });
  });

  describe('when the saved files are loaded again during the visit', () => {
    const saved = (metadata: object = {}) => ({ id: 'saved', name: 'a.csv', metadata });
    const upload = (file: object) => {
      const { useFileUpload } = jest.requireMock('hooks/useFileUpload');
      return act(async () => useFileUpload.mock.calls.at(-1)[0](file));
    };

    async function setUp(metadata?: object) {
      buildDefaultMocks({ existingFiles: [saved(metadata)] });
      const { result, rerender } = renderHook(() => useDatasetsSoilData());
      await waitFor(() => expect(result.current.soilDataFiles).toHaveLength(1));
      const loadAgain = (files: object[], isFetching = false) => {
        const filesResult = { data: files, isLoading: false, isFetching };
        useApiQueryMock.mockImplementation(({ endpoint }: { endpoint: string }) =>
          endpoint === '/epsg' ? ({ data: [] } as any) : (filesResult as any),
        );
        rerender();
      };
      return { result, loadAgain };
    }

    it('does not happen when the user comes back to the tab, as it would replace what is on screen', async () => {
      await setUp();

      expect(useApiQueryMock).toHaveBeenCalledWith(
        expect.objectContaining({ endpoint: '/datasets/dataset-123/files', refetchOnReturn: false }),
      );
    });

    it('keeps the uploads not added to the dataset yet', async () => {
      const { result, loadAgain } = await setUp({ epsg: 4326 });
      await upload(buildSoilDataFile('uploaded', 'b.csv'));

      loadAgain([saved({ epsg: 27700 })]);

      expect(result.current.soilDataFiles.map(({ id, inferredCrs }) => [id, inferredCrs])).toEqual([
        ['saved', 'EPSG:27700'],
        ['uploaded', undefined],
      ]);
    });

    it('drops a file that is no longer in the dataset, and takes files of either type once none is left', async () => {
      const { result, loadAgain } = await setUp({ is_raster: true });

      loadAgain([]);
      expect(result.current.soilDataFiles).toEqual([]);

      await upload({ ...buildSoilDataFile('uploaded', 'b.csv'), isRaster: false });
      expect(result.current.soilDataFiles.map(f => f.id)).toEqual(['uploaded']);
    });

    it('says so, for uploads and CRS choices to wait', async () => {
      const { result, loadAgain } = await setUp();
      expect(result.current.isFetchingFiles).toBeFalsy();

      loadAgain([saved()], true);

      expect(result.current.isFetchingFiles).toBe(true);
    });
  });

  describe('existingFiles — isRaster', () => {
    let mockSetIsRaster: jest.Mock;

    beforeEach(() => {
      mockSetIsRaster = jest.fn();
      (useIngestionFlow as jest.Mock).mockReturnValue({
        markAsChanged: mockMarkAsChanged,
        resetChanges: mockResetChanges,
        setIsRaster: mockSetIsRaster,
        isRaster: undefined,
      });
    });

    it('calls setIsRaster with the first existing file is_raster value', async () => {
      buildDefaultMocks({
        existingFiles: [{ id: 'f1', name: 'raster.tif', metadata: { epsg: 4326, is_raster: true } }],
      });
      renderHook(() => useDatasetsSoilData());
      await waitFor(() => {
        expect(mockSetIsRaster).toHaveBeenCalledWith(true);
      });
    });

    it('calls setIsRaster(undefined) when existing files list is empty', async () => {
      buildDefaultMocks({ existingFiles: [] });
      renderHook(() => useDatasetsSoilData());
      await waitFor(() => {
        expect(mockSetIsRaster).toHaveBeenCalledWith(undefined);
      });
    });
  });

  describe('removeFile — isRaster', () => {
    let mockSetIsRaster: jest.Mock;

    beforeEach(() => {
      mockSetIsRaster = jest.fn();
      (useIngestionFlow as jest.Mock).mockReturnValue({
        markAsChanged: mockMarkAsChanged,
        resetChanges: mockResetChanges,
        setIsRaster: mockSetIsRaster,
        isRaster: undefined,
      });
    });

    function uploadFile(file: ReturnType<typeof buildSoilDataFile> & { isRaster?: boolean }) {
      const { useFileUpload } = jest.requireMock('hooks/useFileUpload');
      const onFileUploaded = useFileUpload.mock.calls[0][0];
      onFileUploaded(file);
    }

    it('calls setIsRaster(undefined) when removing the only file', async () => {
      const deleteFileAndMapping = jest.fn().mockResolvedValue(undefined);
      buildDefaultMocks({ deleteFileAndMapping });
      const { result } = renderHook(() => useDatasetsSoilData());
      act(() => {
        uploadFile({ ...buildSoilDataFile('1', 'raster.tif'), isRaster: true });
      });
      mockSetIsRaster.mockClear();
      await act(async () => {
        await result.current.removeFile('1');
      });
      expect(mockSetIsRaster).toHaveBeenCalledWith(undefined);
    });

    it('calls setIsRaster with the second file isRaster when the first file is removed', async () => {
      const deleteFileAndMapping = jest.fn().mockResolvedValue(undefined);
      buildDefaultMocks({ deleteFileAndMapping });
      const { result } = renderHook(() => useDatasetsSoilData());
      act(() => {
        uploadFile({ ...buildSoilDataFile('1', 'raster1.tif'), isRaster: true });
        uploadFile({ ...buildSoilDataFile('2', 'raster2.tif'), isRaster: true });
      });
      mockSetIsRaster.mockClear();
      await act(async () => {
        await result.current.removeFile('1');
      });
      expect(mockSetIsRaster).toHaveBeenCalledWith(true);
    });

    it('does not call setIsRaster when removing a non-first file', async () => {
      const deleteFileAndMapping = jest.fn().mockResolvedValue(undefined);
      buildDefaultMocks({ deleteFileAndMapping });
      const { result } = renderHook(() => useDatasetsSoilData());
      act(() => {
        uploadFile({ ...buildSoilDataFile('1', 'raster1.tif'), isRaster: true });
        uploadFile({ ...buildSoilDataFile('2', 'raster2.tif'), isRaster: true });
      });
      mockSetIsRaster.mockClear();
      await act(async () => {
        await result.current.removeFile('2');
      });
      expect(mockSetIsRaster).not.toHaveBeenCalled();
    });
  });

  describe('clearAll — isRaster', () => {
    it('calls setIsRaster(undefined) after all files are successfully deleted', async () => {
      const mockSetIsRaster = jest.fn();
      (useIngestionFlow as jest.Mock).mockReturnValue({
        markAsChanged: mockMarkAsChanged,
        resetChanges: mockResetChanges,
        setIsRaster: mockSetIsRaster,
        isRaster: undefined,
      });
      const deleteFileAndMapping = jest.fn().mockResolvedValue(undefined);
      buildDefaultMocks({ deleteFileAndMapping });
      const { result } = renderHook(() => useDatasetsSoilData());
      act(() => {
        const { useFileUpload } = jest.requireMock('hooks/useFileUpload');
        const onFileUploaded = useFileUpload.mock.calls[0][0];
        onFileUploaded({ ...buildSoilDataFile('1', 'raster.tif'), isRaster: true });
      });
      mockSetIsRaster.mockClear();
      await act(async () => {
        await result.current.clearAll();
      });
      expect(mockSetIsRaster).toHaveBeenCalledWith(undefined);
    });
  });

  // --- leave Ingestion flow ---------------------------------------------------

  describe('handleSave — crs patching', () => {
    it('parses a "EPSG:<code> — <name>" crs value into just the numeric code when saving', async () => {
      buildDefaultMocks();
      const mockRequest = jest.fn().mockResolvedValue(undefined);
      (useRequest as jest.Mock).mockReturnValue({ request: mockRequest });

      const { result } = renderHook(() => useDatasetsSoilData());

      act(() => {
        const { useFileUpload } = jest.requireMock('hooks/useFileUpload');
        const onFileUploaded = useFileUpload.mock.calls[0][0];
        onFileUploaded(buildSoilDataFile('1', 'a.csv', null));
      });

      act(() => {
        result.current.handleCrsChange('1', 'EPSG:3857 — WGS 84 / Pseudo-Mercator');
      });

      await act(async () => {
        await result.current.handleSaveAndContinueLater();
      });

      expect(mockRequest).toHaveBeenCalledWith(
        expect.objectContaining({
          url: expect.stringContaining('/files/1'),
          body: { epsg: 3857 },
        }),
      );
    });
  });

  describe('handleSave — CRS that is not saved yet', () => {
    const navigateSpy = jest.fn();

    async function setUp(existingFiles: object[], mockRequest: jest.Mock) {
      buildDefaultMocks({ existingFiles });
      (useRequest as jest.Mock).mockReturnValue({ request: mockRequest });
      useNavigateMock.mockReturnValue(navigateSpy);
      const { result } = renderHook(() => useDatasetsSoilData());
      await waitFor(() => expect(result.current.soilDataFiles).toHaveLength(existingFiles.length));
      return result;
    }

    afterEach(() => {
      useNavigateMock.mockImplementation(() => jest.fn());
    });

    it('stays on the step when saving the CRS fails again, then retries it on the next save', async () => {
      const mockRequest = jest
        .fn()
        .mockRejectedValueOnce(new Error('down'))
        .mockRejectedValueOnce(new Error('down'))
        .mockResolvedValue({ id: '1', metadata: {} });
      const result = await setUp([{ id: '1', name: 'a.csv', metadata: {} }], mockRequest);
      await act(async () => result.current.handleCrsSelect('1', 'EPSG:32632'));

      await act(async () => result.current.handleContinue());
      expect(navigateSpy).not.toHaveBeenCalled();
      expect(mockResetChanges).not.toHaveBeenCalled();

      await act(async () => result.current.handleContinue());
      expect(navigateSpy).toHaveBeenCalledWith(expect.stringContaining('/mappings'));
    });

    describe('of a loaded file, whose CRS is locked once saved', () => {
      const loaded = { id: '1', name: 'a.csv', status: 'LOADED', metadata: { is_raster: false } };

      it('saves only the last one picked, with the step', async () => {
        const mockRequest = jest.fn().mockResolvedValue({ id: '1', metadata: {} });
        const result = await setUp([loaded], mockRequest);

        await act(async () => result.current.handleCrsSelect('1', 'EPSG:32632'));
        await act(async () => result.current.handleCrsChange('1', ''));
        expect(result.current.isContinueEnabled).toBe(false);
        await act(async () => result.current.handleCrsSelect('1', 'EPSG:32633'));
        expect(mockRequest).not.toHaveBeenCalled();
        expect(result.current.soilDataFiles[0]).toMatchObject({ crs: 'EPSG:32633', suppliedCrs: undefined });

        await act(async () => result.current.handleContinue());
        expect(mockRequest.mock.calls.map(([{ body }]) => body)).toEqual([{ epsg: 32633 }]);
        expect(navigateSpy).toHaveBeenCalled();
      });

      it('saves it before queuing the raster-load, during which the backend refuses it', async () => {
        mockCreateJob.mockReset().mockResolvedValue({ id: 'job-1' });
        const raster = (id: string, metadata: object) => ({ ...loaded, id, metadata: { is_raster: true, ...metadata } });
        const mockRequest = jest.fn().mockResolvedValue({ id: '1', metadata: {} });
        const result = await setUp([raster('1', {}), raster('2', { epsg: 4326 })], mockRequest);

        await act(async () => result.current.handleCrsSelect('1', 'EPSG:32632'));
        await act(async () => result.current.removeFile('2'));
        await act(async () => result.current.handleContinue());

        expect(mockCreateJob).toHaveBeenCalledTimes(1);
        expect(mockRequest.mock.invocationCallOrder[0]).toBeLessThan(mockCreateJob.mock.invocationCallOrder[0]!);
      });
    });
  });

  describe('handleCrsSelect', () => {
    const corners = [
      [9, 46],
      [10, 46],
      [10, 45],
      [9, 45],
    ];

    async function setUp(mockRequest: jest.Mock) {
      buildDefaultMocks({
        existingFiles: [{ id: '1', name: 'a.csv', metadata: { georeference: corners, georeference_wgs84: corners } }],
      });
      (useRequest as jest.Mock).mockReturnValue({ request: mockRequest });
      const hook = renderHook(() => useDatasetsSoilData());
      await waitFor(() => expect(hook.result.current.soilDataFiles).toHaveLength(1));
      return hook;
    }

    it('saves the selected CRS at once and shows where it places the file', async () => {
      const placed = [
        [1, 2],
        [3, 2],
        [3, 1],
        [1, 1],
      ];
      const mockRequest = jest.fn().mockResolvedValue({ id: '1', metadata: { epsg: 32632, georeference_wgs84: placed } });
      const { result } = await setUp(mockRequest);

      await act(async () => {
        await result.current.handleCrsSelect('1', 'EPSG:32632 - WGS 84 / UTM zone 32N');
      });

      expect(mockRequest).toHaveBeenCalledWith(
        expect.objectContaining({ url: expect.stringContaining('/files/1'), method: 'PATCH', body: { epsg: 32632 } }),
      );
      expect(result.current.soilDataFiles[0]).toMatchObject({
        crs: 'EPSG:32632 - WGS 84 / UTM zone 32N',
        suppliedCrs: 'EPSG:32632',
        georeferenceWgs84: placed,
      });
    });

    it('hides the preview while the save is in flight', async () => {
      const mockRequest = jest.fn(() => new Promise(() => {}));
      const { result } = await setUp(mockRequest);

      act(() => {
        result.current.handleCrsSelect('1', 'EPSG:32632');
      });

      expect(result.current.soilDataFiles[0].georeferenceWgs84).toBeUndefined();
    });

    it('saves one selection at a time, and only the latest of those that waited', async () => {
      let resolveFirst!: (file: unknown) => void;
      const mockRequest = jest
        .fn()
        .mockImplementationOnce(() => new Promise(resolve => (resolveFirst = resolve)))
        .mockResolvedValueOnce({ id: '1', metadata: { georeference_wgs84: corners } });
      const { result } = await setUp(mockRequest);

      act(() => void result.current.handleCrsSelect('1', 'EPSG:3857'));
      act(() => void result.current.handleCrsSelect('1', 'EPSG:4326'));
      act(() => void result.current.handleCrsSelect('1', 'EPSG:32632'));
      expect(mockRequest).toHaveBeenCalledTimes(1);

      await act(async () => resolveFirst({ id: '1', metadata: { georeference_wgs84: [] } }));

      expect(mockRequest.mock.calls.map(([{ body }]) => body)).toEqual([{ epsg: 3857 }, { epsg: 32632 }]);
      expect(result.current.soilDataFiles[0]).toMatchObject({
        crs: 'EPSG:32632',
        suppliedCrs: 'EPSG:32632',
        georeferenceWgs84: corners,
      });
    });

    it('does not save the CRS again on save once its selection is saved', async () => {
      const mockRequest = jest.fn().mockResolvedValue({ id: '1', metadata: { georeference_wgs84: corners } });
      const { result } = await setUp(mockRequest);

      await act(async () => {
        await result.current.handleCrsSelect('1', 'EPSG:32632 - WGS 84 / UTM zone 32N');
      });
      await act(async () => {
        await result.current.handleSaveAndContinueLater();
      });

      expect(mockRequest.mock.calls.filter(([config]) => config.method === 'PATCH')).toHaveLength(1);
    });
  });

  describe('erasing a chosen CRS', () => {
    const supplied = { id: '1', name: 'a.csv', metadata: { epsg: 32632, crs_source: 'supplied' } };

    async function setUp(mockRequest: jest.Mock, existingFiles: object[] = [supplied]) {
      buildDefaultMocks({ existingFiles });
      (useRequest as jest.Mock).mockReturnValue({ request: mockRequest });
      const { result } = renderHook(() => useDatasetsSoilData());
      await waitFor(() => expect(result.current.soilDataFiles).toHaveLength(existingFiles.length));
      return result;
    }

    it('removes it from the backend, and the file then needs one', async () => {
      const mockRequest = jest.fn().mockResolvedValue({ id: '1', metadata: {} });
      const result = await setUp(mockRequest);
      expect(result.current.isContinueEnabled).toBe(true);

      await act(async () => result.current.handleCrsChange('1', ''));

      expect(mockRequest).toHaveBeenCalledTimes(1);
      expect(mockRequest).toHaveBeenCalledWith(
        expect.objectContaining({ url: expect.stringContaining('/files/1'), method: 'PATCH', body: { epsg: null } }),
      );
      expect(result.current.soilDataFiles[0]).toMatchObject({ crs: '', suppliedCrs: undefined });
      expect(result.current.isContinueEnabled).toBe(false);
    });

    it.each([
      ['an EPSG code', { epsg: 4326 }, { inferredCrs: 'EPSG:4326', hasCustomCrs: false }],
      ['a custom CRS', { is_raster: true, wkt: 'PROJCRS["custom"]' }, { inferredCrs: undefined, hasCustomCrs: true }],
    ])('shows the one read from the file again: %s', async (_, metadata, expected) => {
      const result = await setUp(jest.fn().mockResolvedValue({ id: '1', metadata: { ...metadata, crs_source: 'inferred' } }));

      await act(async () => result.current.handleCrsChange('1', ''));

      expect(result.current.soilDataFiles[0]).toMatchObject({ crs: null, suppliedCrs: undefined, ...expected });
      expect(result.current.isContinueEnabled).toBe(true);
    });

    it('shows it again, with its map preview, when removing it fails', async () => {
      const corners = [[9, 46]];
      const placed = { ...supplied, metadata: { ...supplied.metadata, georeference: corners, georeference_wgs84: corners } };
      let failRemoval!: (error: Error) => void;
      const mockRequest = jest.fn(() => new Promise((_, reject) => (failRemoval = reject)));
      const result = await setUp(mockRequest, [placed]);

      act(() => result.current.handleCrsChange('1', ''));
      expect(result.current.soilDataFiles[0].georeferenceWgs84).toBeUndefined();

      await act(async () => failRemoval(new Error('down')));
      expect(result.current.soilDataFiles[0]).toMatchObject({ crs: null, suppliedCrs: 'EPSG:32632', georeferenceWgs84: corners });
      expect(result.current.isContinueEnabled).toBe(true);
    });

    it('counts as having none while it is being removed, even once typed text is dropped', async () => {
      let resolveRemoval!: (file: unknown) => void;
      const mockRequest = jest.fn(() => new Promise(resolve => (resolveRemoval = resolve)));
      const result = await setUp(mockRequest);

      act(() => result.current.handleCrsChange('1', ''));
      act(() => result.current.handleCrsChange('1', '43'));
      // What leaving the field does to a half-typed code
      act(() => result.current.handleCrsChange('1', null));
      expect(result.current.soilDataFiles[0]).toMatchObject({ crs: null, suppliedCrs: undefined });
      expect(result.current.isContinueEnabled).toBe(false);

      await act(async () => resolveRemoval({ id: '1', metadata: {} }));
      expect(result.current.isContinueEnabled).toBe(false);
    });

    it('waits, on save, for the same one picked again while it was being removed', async () => {
      const pending: ((file: unknown) => void)[] = [];
      const mockRequest = jest.fn(() => new Promise(resolve => pending.push(resolve)));
      const navigateSpy = jest.fn();
      useNavigateMock.mockReturnValue(navigateSpy);
      const result = await setUp(mockRequest);
      act(() => result.current.handleCrsChange('1', ''));
      act(() => void result.current.handleCrsSelect('1', 'EPSG:32632'));

      await act(async () => void result.current.handleContinue());
      await act(async () => pending[0]!({ id: '1', metadata: {} }));
      expect(mockRequest.mock.calls.map(([{ body }]: any) => body)).toEqual([{ epsg: null }, { epsg: 32632 }]);
      expect(navigateSpy).not.toHaveBeenCalled();

      await act(async () => pending[1]!({ id: '1', metadata: {} }));
      expect(navigateSpy).toHaveBeenCalledWith(expect.stringContaining('/mappings'));
      useNavigateMock.mockImplementation(() => jest.fn());
    });

    describe('while its save is still running', () => {
      const withoutCrs = { id: '1', name: 'a.csv', metadata: {} };

      async function selectThenErase(mockRemoval: Promise<unknown>) {
        let resolveSave!: (file: unknown) => void;
        const mockRequest = jest
          .fn()
          .mockImplementationOnce(() => new Promise(resolve => (resolveSave = resolve)))
          .mockImplementationOnce(() => mockRemoval);
        const result = await setUp(mockRequest, [withoutCrs]);

        act(() => void result.current.handleCrsSelect('1', 'EPSG:32632'));
        act(() => result.current.handleCrsChange('1', ''));
        expect(mockRequest).toHaveBeenCalledTimes(1);

        await act(async () => resolveSave({ id: '1', metadata: { epsg: 32632, georeference_wgs84: [] } }));
        expect(mockRequest.mock.calls.map(([{ body }]) => body)).toEqual([{ epsg: 32632 }, { epsg: null }]);
        return result;
      }

      it('removes it from the backend once saved, and the field stays empty', async () => {
        const result = await selectThenErase(Promise.resolve({ id: '1', metadata: {} }));

        expect(result.current.soilDataFiles[0]).toMatchObject({ crs: '', suppliedCrs: undefined, georeferenceWgs84: undefined });
        expect(result.current.isContinueEnabled).toBe(false);
      });

      it('shows it when removing it fails', async () => {
        const removal = Promise.reject(new Error('down'));
        removal.catch(() => undefined);
        const result = await selectThenErase(removal);

        expect(result.current.soilDataFiles[0]).toMatchObject({ crs: null, suppliedCrs: 'EPSG:32632' });
      });
    });

    it('has the file list loaded again on the next visit, not during this one', async () => {
      buildDefaultMocks({ existingFiles: [supplied] });
      (useRequest as jest.Mock).mockReturnValue({ request: jest.fn().mockResolvedValue({ id: '1', metadata: {} }) });
      const { result, unmount } = renderHook(() => useDatasetsSoilData());

      await act(async () => result.current.handleCrsChange('1', ''));
      expect(mockInvalidateQueries).not.toHaveBeenCalled();

      unmount();
      expect(mockInvalidateQueries).toHaveBeenCalledWith({ queryKey: ['datasets', 'dataset-123', 'files'], refetchType: 'none' });
    });

    it('has the step opened next load the file list again once a save the user left running ends', async () => {
      buildDefaultMocks({ existingFiles: [supplied] });
      let finish: (file: object) => void;
      (useRequest as jest.Mock).mockReturnValue({ request: jest.fn(() => new Promise(resolve => (finish = resolve))) });
      const { result, unmount } = renderHook(() => useDatasetsSoilData());
      act(() => void result.current.handleCrsSelect('1', 'EPSG:3857'));
      unmount();
      mockInvalidateQueries.mockClear();

      await act(async () => finish({ id: '1', metadata: { epsg: 3857 } }));

      expect(mockInvalidateQueries).toHaveBeenCalledWith({ queryKey: ['datasets', 'dataset-123', 'files'] });
    });

    it('saves nothing when only typed text is erased', async () => {
      const mockRequest = jest.fn();
      const result = await setUp(mockRequest, [{ id: '1', name: 'a.csv', metadata: {} }]);

      act(() => result.current.handleCrsChange('1', '43'));
      act(() => result.current.handleCrsChange('1', ''));

      expect(mockRequest).not.toHaveBeenCalled();
    });

    it('offers the next selection to the other files again', async () => {
      const result = await setUp(jest.fn().mockResolvedValue(null), [supplied, { id: '2', name: 'b.csv', metadata: {} }]);

      await act(async () => result.current.handleCrsChange('1', ''));
      await act(async () => result.current.handleCrsSelect('1', 'EPSG:4326 - WGS 84'));

      expect(result.current.crsSharing).toEqual({ crs: 'EPSG:4326 - WGS 84', fileIds: ['2'], status: 'asking' });
    });
  });

  describe('sharing a selected CRS', () => {
    const CRS = 'EPSG:32632 - WGS 84 / UTM zone 32N';
    const csv = (id: string, metadata: object = {}) => ({ id, name: `${id}.csv`, metadata });

    async function setUp(existingFiles: object[], mockRequest = jest.fn().mockResolvedValue(null)) {
      buildDefaultMocks({ existingFiles });
      (useRequest as jest.Mock).mockReturnValue({ request: mockRequest });
      const { result } = renderHook(() => useDatasetsSoilData());
      await waitFor(() => expect(result.current.soilDataFiles).toHaveLength(existingFiles.length));
      const select = (id: string, crs = CRS) => act(async () => result.current.handleCrsSelect(id, crs));
      const patchedUrls = () =>
        mockRequest.mock.calls.filter(([{ method }]) => method === 'PATCH').map(([{ url }]) => url.split('/').pop());
      return { result, select, patchedUrls };
    }

    it('offers it to the other files, and saves it to them once confirmed', async () => {
      const { result, select, patchedUrls } = await setUp([csv('1'), csv('2'), csv('3')]);

      // Typed to find the option, before it is selected
      act(() => result.current.handleCrsChange('2', '32632'));
      await select('2');
      expect(result.current.crsSharing).toEqual({ crs: CRS, fileIds: ['1', '3'], status: 'asking' });
      expect(patchedUrls()).toEqual(['2']);

      await act(async () => result.current.confirmCrsSharing());
      expect(result.current.crsSharing?.status).toBe('applied');
      expect(patchedUrls()).toEqual(['2', '1', '3']);
      expect(result.current.soilDataFiles.map(f => f.suppliedCrs)).toEqual(Array(3).fill('EPSG:32632'));
      expect(result.current.isContinueEnabled).toBe(true);
    });

    it('leaves out a file removed, or whose CRS is back, while the question was open', async () => {
      let failRemoval: (error: Error) => void;
      const mockRequest = jest.fn(({ body }) =>
        body.epsg === null ? new Promise((_, reject) => (failRemoval = reject)) : Promise.resolve(null),
      );
      const { result, select, patchedUrls } = await setUp(
        [csv('1'), csv('2', { epsg: 4326, crs_source: 'supplied' }), csv('3'), csv('4')],
        mockRequest,
      );
      act(() => result.current.handleCrsChange('2', ''));
      await select('1');
      expect(result.current.crsSharing?.fileIds).toEqual(['2', '3', '4']);

      await act(async () => failRemoval(new Error('down')));
      await act(async () => result.current.removeFile('3'));
      await act(async () => result.current.confirmCrsSharing());

      expect(patchedUrls()).toEqual(['2', '1', '4']);
      expect(result.current.soilDataFiles.map(f => f.suppliedCrs)).toEqual(['EPSG:32632', 'EPSG:4326', 'EPSG:32632']);
    });

    it('leaves the other files alone when cancelled, and does not ask about them again', async () => {
      const { result, select, patchedUrls } = await setUp([csv('1'), csv('2'), csv('3')]);

      await select('1');
      act(() => result.current.cancelCrsSharing());
      expect(result.current.crsSharing?.status).toBe('declined');

      await select('1', 'EPSG:3857');
      await select('2');
      expect(result.current.crsSharing?.status).toBe('declined');
      expect(patchedUrls()).toEqual(['1', '1', '2']);
      expect(result.current.soilDataFiles[2]!.crs).toBeNull();
    });

    it.each([
      ['detected', { epsg: 4326 }],
      ['chosen earlier', { epsg: 4326, crs_source: 'supplied' }],
    ])('leaves out a file whose CRS was %s', async (_, metadata) => {
      const { result, select } = await setUp([csv('1'), csv('2', metadata), csv('3')]);
      await select('1');
      expect(result.current.crsSharing).toEqual({ crs: CRS, fileIds: ['3'], status: 'asking' });
    });

    it('asks again once a file without a CRS is added after a no', async () => {
      const { result, select } = await setUp([csv('1'), csv('2'), csv('3')]);
      await select('1');
      act(() => result.current.cancelCrsSharing());

      const { useFileUpload } = jest.requireMock('hooks/useFileUpload');
      const onFileUploaded = useFileUpload.mock.calls.at(-1)[0];
      await act(async () => onFileUploaded({ id: '4', file: null, name: '4.csv', crs: null, progress: 100 }));
      await select('2');

      expect(result.current.crsSharing).toEqual({ crs: CRS, fileIds: ['3', '4'], status: 'asking' });
    });

    it.each([
      ['every other file has a CRS', [csv('1'), csv('2', { epsg: 4326 })]],
      ['there is no other file', [csv('1')]],
    ])('does not ask when %s', async (_, files) => {
      const { result, select } = await setUp(files);
      await select('1');
      expect(result.current.crsSharing).toBeNull();
    });

    it('leaves out a raster no CRS can place', async () => {
      const raster = (id: string, metadata: object = {}) => ({ id, name: `${id}.tif`, metadata: { is_raster: true, ...metadata } });
      const { result, select } = await setUp([raster('1'), raster('2', { georeference: null }), raster('3')]);
      expect(result.current.soilDataFiles[1]!.isUngeoreferencedRaster).toBe(true);

      await select('1');
      expect(result.current.crsSharing?.fileIds).toEqual(['3']);
    });

    it('leaves out a loaded file, whose data was read without that CRS', async () => {
      const { result, select } = await setUp([csv('1'), { ...csv('2'), status: 'LOADED' }, csv('3')]);

      await select('1');
      expect(result.current.crsSharing?.fileIds).toEqual(['3']);
    });

    it('saves to a few files at a time, and stays open until the last', async () => {
      const pending: (() => void)[] = [];
      const mockRequest = jest.fn(() => new Promise(resolve => pending.push(() => resolve(null))));
      const { result } = await setUp(
        Array.from({ length: 13 }, (_, i) => csv(`${i}`)),
        mockRequest,
      );
      act(() => void result.current.handleCrsSelect('0', CRS));
      act(() => void result.current.confirmCrsSharing());
      expect(mockRequest).toHaveBeenCalledTimes(1 + 10);

      await act(async () => pending.splice(0).forEach(resolve => resolve()));
      expect(mockRequest).toHaveBeenCalledTimes(1 + 12);
      expect(result.current.crsSharing?.status).toBe('saving');

      await act(async () => pending.splice(0).forEach(resolve => resolve()));
      expect(result.current.crsSharing?.status).toBe('applied');
    });
  });

  describe('leave Ingestion flow', () => {
    it('calls markAsChanged on mount', () => {
      buildDefaultMocks();
      renderHook(() => useDatasetsSoilData());
      expect(mockMarkAsChanged).toHaveBeenCalledTimes(1);
    });

    it('handleSaveAndContinueLater calls resetChanges', async () => {
      buildDefaultMocks();
      const { result } = renderHook(() => useDatasetsSoilData());
      await act(async () => result.current.handleSaveAndContinueLater());
      expect(mockResetChanges).toHaveBeenCalledTimes(1);
    });

    it('handlePrevious saves, then navigates to the general-info step', async () => {
      buildDefaultMocks();
      const updateDataset = jest.fn();
      useUpdateDatasetMutationMock.mockReturnValue({ mutateAsync: updateDataset } as any);
      const navigateSpy = jest.fn();
      useNavigateMock.mockReturnValue(navigateSpy);
      const { result } = renderHook(() => useDatasetsSoilData());

      await act(async () => result.current.handlePrevious());

      expect(updateDataset).toHaveBeenCalled();
      expect(navigateSpy).toHaveBeenCalledWith(expect.stringContaining('/general-info'));
      useNavigateMock.mockImplementation(() => jest.fn());
    });
  });

  // --- handleContinue / isSaving --------------------------------------------
  // Regression coverage for the race where navigating to the mappings step
  // before the save completed could leave it reading a stale gis_datatype
  // and rendering the wrong (empty) mappings variant.

  describe('handleContinue', () => {
    afterEach(() => {
      // avoid leaking the per-test navigate spy into later tests/describe blocks
      useNavigateMock.mockImplementation(() => jest.fn());
    });

    function deferred<T = void>() {
      let resolve!: (value: T) => void;
      const promise = new Promise<T>(res => {
        resolve = res;
      });
      return { promise, resolve };
    }

    it('awaits handleSave before navigating', async () => {
      buildDefaultMocks();
      const { promise: updateDatasetPromise, resolve: resolveUpdateDataset } = deferred();
      useUpdateDatasetMutationMock.mockReturnValue({ mutateAsync: jest.fn(() => updateDatasetPromise) } as any);

      const navigateSpy = jest.fn();
      useNavigateMock.mockReturnValue(navigateSpy);

      const { result } = renderHook(() => useDatasetsSoilData());

      let continuePromise!: Promise<void>;
      act(() => {
        continuePromise = result.current.handleContinue();
      });

      // handleSave hasn't resolved yet (updateDataset is still pending) — must not navigate yet
      expect(navigateSpy).not.toHaveBeenCalled();

      await act(async () => {
        resolveUpdateDataset();
        await continuePromise;
      });

      expect(navigateSpy).toHaveBeenCalledWith(expect.stringContaining('/mappings'));
    });

    it('sets isSaving to true while saving and back to false once the save completes', async () => {
      buildDefaultMocks();
      const { promise: updateDatasetPromise, resolve: resolveUpdateDataset } = deferred();
      useUpdateDatasetMutationMock.mockReturnValue({ mutateAsync: jest.fn(() => updateDatasetPromise) } as any);

      const { result } = renderHook(() => useDatasetsSoilData());
      expect(result.current.isSaving).toBe(false);

      let continuePromise!: Promise<void>;
      act(() => {
        continuePromise = result.current.handleContinue();
      });

      expect(result.current.isSaving).toBe(true);

      await act(async () => {
        resolveUpdateDataset();
        await continuePromise;
      });

      expect(result.current.isSaving).toBe(false);
    });

    it('writes the dataset returned by updateDataset directly into the ["dataset", id] cache, so the mappings step never renders stale gis_datatype while its own background refetch is in flight', async () => {
      buildDefaultMocks();
      const updatedDataset = { id: 'dataset-123', gis_datatype: 'raster' };
      useUpdateDatasetMutationMock.mockReturnValue({ mutateAsync: jest.fn().mockResolvedValue(updatedDataset) } as any);

      const { result } = renderHook(() => useDatasetsSoilData());

      await act(async () => {
        await result.current.handleContinue();
      });

      expect(mockSetQueryData).toHaveBeenCalledWith(['dataset', 'dataset-123'], updatedDataset);
    });
  });
});
