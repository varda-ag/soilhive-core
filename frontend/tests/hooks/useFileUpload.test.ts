import { act, renderHook, waitFor } from '@testing-library/react';
import { useFileUpload } from 'hooks/useFileUpload';
import { useStorageConfig } from 'hooks/useStorageConfig';

jest.mock('react-i18next', () => ({
  ...jest.requireActual('react-i18next'),
  useTranslation: () => ({ t: (key: string) => key }),
}));

jest.mock('hooks/useDatasetsSoilData', () => ({
  ALLOWED_EXTENSIONS: ['.csv', '.gpkg', '.geojson', '.xlsx', '.kml', '.kmz', '.gml', '.zip', '.tif', '.tiff'],
  useDatasetsSoilData: jest.fn(),
}));

jest.mock('hooks/useStorageConfig', () => ({
  useStorageConfig: jest.fn(),
}));

jest.mock('../../src/configuration/api', () => ({
  BACKEND_BASE_URL: 'http://mocked-backend',
}));

jest.mock('../../src/auth/tokenStore', () => ({
  getToken: jest.fn().mockReturnValue('mocked-token'),
}));

interface XhrMock {
  open: jest.Mock;
  setRequestHeader: jest.Mock;
  send: jest.Mock;
  upload: { addEventListener: jest.Mock };
  onreadystatechange: (() => void) | null;
  readyState: number;
  status: number;
  responseText: string;
}

function buildXhrMock(): XhrMock {
  return {
    open: jest.fn(),
    setRequestHeader: jest.fn(),
    send: jest.fn(),
    upload: { addEventListener: jest.fn() },
    onreadystatechange: null,
    readyState: XMLHttpRequest.DONE,
    status: 200,
    responseText: JSON.stringify({ files: [{ id: 'file-123' }], skipped: [] }),
  };
}

describe('useFileUpload', () => {
  let xhrMock: XhrMock;
  const originalXhr = global.XMLHttpRequest;

  beforeEach(() => {
    xhrMock = buildXhrMock();
    xhrMock.send.mockImplementation(() => {
      // `useFileUpload` sets `onreadystatechange` before calling `send`.
      xhrMock.onreadystatechange?.();
    });
    const XhrCtor = jest.fn(() => xhrMock) as any;
    // `useFileUpload` checks static property `XMLHttpRequest.DONE` to resolve the promise.
    XhrCtor.DONE = originalXhr.DONE;
    global.XMLHttpRequest = XhrCtor;

    (useStorageConfig as jest.Mock).mockReturnValue({
      storageConfig: { storageMode: 'local', maxUploadSizeMB: 500 },
      isLoading: false,
      isError: false,
    });
  });

  afterEach(() => {
    global.XMLHttpRequest = originalXhr;
    jest.clearAllMocks();
  });

  describe('handleFiles - extension validation', () => {
    it('calls onFileUploaded for valid files and sets an error for invalid ones', async () => {
      const onFileUploaded = jest.fn();
      const { result } = renderHook(() => useFileUpload(onFileUploaded));

      const validFile = new File(['data'], 'layer.csv', { type: 'text/csv' });
      const invalidFile = new File(['data'], 'report.pdf', { type: 'application/pdf' });

      await act(async () => {
        await result.current.handleFiles([validFile, invalidFile]);
      });

      // The valid file was uploaded and the callback was invoked.
      expect(onFileUploaded).toHaveBeenCalledTimes(1);
      expect(onFileUploaded).toHaveBeenCalledWith(expect.objectContaining({ id: 'file-123', name: 'layer.csv' }));

      // An error entry was recorded for the rejected extension.
      await waitFor(() => {
        expect(result.current.uploadErrors).toHaveLength(1);
        expect(result.current.uploadErrors[0]).toContain('report.pdf');
      });
    });
  });

  describe('handleFiles — raster extension validation', () => {
    it('accepts .tif files', async () => {
      const onFileUploaded = jest.fn();
      const { result } = renderHook(() => useFileUpload(onFileUploaded));
      const file = new File(['data'], 'elevation.tif', { type: 'image/tiff' });
      await act(async () => {
        await result.current.handleFiles([file]);
      });
      expect(onFileUploaded).toHaveBeenCalledTimes(1);
      expect(result.current.uploadErrors).toHaveLength(0);
    });

    it('accepts .tiff files', async () => {
      const onFileUploaded = jest.fn();
      const { result } = renderHook(() => useFileUpload(onFileUploaded));
      const file = new File(['data'], 'elevation.tiff', { type: 'image/tiff' });
      await act(async () => {
        await result.current.handleFiles([file]);
      });
      expect(onFileUploaded).toHaveBeenCalledTimes(1);
      expect(result.current.uploadErrors).toHaveLength(0);
    });
  });

  describe('handleFiles — vector extension validation', () => {
    it.each(['soil_points.gml', 'soil_points.kml', 'soil_points.kmz'])('accepts %s', async name => {
      const onFileUploaded = jest.fn();
      const { result } = renderHook(() => useFileUpload(onFileUploaded));
      await act(async () => {
        await result.current.handleFiles([new File(['data'], name)]);
      });
      expect(onFileUploaded).toHaveBeenCalledTimes(1);
      expect(result.current.uploadErrors).toHaveLength(0);
    });

    // Both are rejected before any request is sent. A .shp needs its .shx/.dbf/.prj siblings and a
    // .gdb is a directory, so neither can be collected by a file picker — both arrive zipped instead.
    it.each(['soil_points.shp', 'soil_points.gdb'])('rejects %s without uploading it', async name => {
      const onFileUploaded = jest.fn();
      const { result } = renderHook(() => useFileUpload(onFileUploaded));
      await act(async () => {
        await result.current.handleFiles([new File(['data'], name)]);
      });
      expect(onFileUploaded).not.toHaveBeenCalled();
      await waitFor(() => {
        expect(result.current.uploadErrors).toHaveLength(1);
        expect(result.current.uploadErrors[0]).toContain(name);
      });
    });
  });

  describe('handleFiles — georeference', () => {
    const corners = [
      [9, 46],
      [10, 46],
      [10, 45],
      [9, 45],
    ];

    const upload = async (metadata: object) => {
      xhrMock.responseText = JSON.stringify({ files: [{ id: 'file-123', metadata }], skipped: [] });
      const onFileUploaded = jest.fn();
      const { result } = renderHook(() => useFileUpload(onFileUploaded));
      await act(async () => {
        await result.current.handleFiles([new File(['data'], 'a.tif', { type: 'image/tiff' })]);
      });
      return onFileUploaded;
    };

    it('passes the WGS84 corners to onFileUploaded', async () => {
      const onFileUploaded = await upload({ is_raster: true, georeference: corners, georeference_wgs84: corners });
      expect(onFileUploaded).toHaveBeenCalledWith(expect.objectContaining({ georeferenceWgs84: corners, isUngeoreferencedRaster: false }));
    });

    it('passes the raster bands, for their NODATA, to onFileUploaded', async () => {
      const raster_bands = [{ band_number: 1, data_type: 'Byte', no_data_value: 0 }];
      const onFileUploaded = await upload({ is_raster: true, raster_bands });
      expect(onFileUploaded).toHaveBeenCalledWith(expect.objectContaining({ rasterBands: raster_bands }));
    });

    it('flags a raster whose georeference was looked for and not found', async () => {
      const onFileUploaded = await upload({ is_raster: true, georeference: null });
      expect(onFileUploaded).toHaveBeenCalledWith(expect.objectContaining({ isUngeoreferencedRaster: true }));
    });
  });

  describe('handleFiles — ZIP of several files', () => {
    it('calls onFileUploaded once per File, named as the backend names it', async () => {
      xhrMock.responseText = JSON.stringify({
        files: [
          { id: 'clay', name: 'db/clay/0-5cm.tif', metadata: { is_raster: true, epsg: 4326, size_bytes: 2048 } },
          { id: 'sand', name: 'db/sand/0-5cm.tif', metadata: { is_raster: true } },
        ],
        skipped: [],
      });
      const onFileUploaded = jest.fn();
      const { result } = renderHook(() => useFileUpload(onFileUploaded));
      await act(async () => {
        await result.current.handleFiles([new File(['data'], 'db.zip', { type: 'application/zip' })]);
      });

      expect(onFileUploaded).toHaveBeenCalledTimes(2);
      expect(onFileUploaded).toHaveBeenNthCalledWith(
        1,
        expect.objectContaining({ id: 'clay', name: 'db/clay/0-5cm.tif', sizeBytes: 2048, inferredCrs: 'EPSG:4326' }),
      );
      expect(onFileUploaded).toHaveBeenNthCalledWith(
        2,
        expect.objectContaining({ id: 'sand', name: 'db/sand/0-5cm.tif', inferredCrs: undefined }),
      );
      expect(result.current.uploadWarnings).toEqual([]);
    });

    it('warns about the files that were left out, until the next upload', async () => {
      xhrMock.responseText = JSON.stringify({ files: [{ id: 'clay', name: 'clay.tif' }], skipped: ['silt.sdat', 'sand.tgz'] });
      const { result } = renderHook(() => useFileUpload(jest.fn()));
      await act(async () => {
        await result.current.handleFiles([new File(['data'], 'db.zip', { type: 'application/zip' })]);
      });
      expect(result.current.uploadWarnings).toEqual(['datasets.soil_data.files_left_out']);
      expect(result.current.uploadErrors).toEqual([]);

      xhrMock.responseText = JSON.stringify({ files: [{ id: 'silt', name: 'silt.tif' }], skipped: [] });
      await act(async () => {
        await result.current.handleFiles([new File(['data'], 'silt.tif', { type: 'image/tiff' })]);
      });
      expect(result.current.uploadWarnings).toEqual([]);
    });

    it('hands over a few files at a time, as some are deleted straight away', async () => {
      const files = Array.from({ length: 12 }, (_, i) => ({ id: `${i}`, name: `${i}.tif` }));
      xhrMock.responseText = JSON.stringify({ files, skipped: [] });
      const pending: (() => void)[] = [];
      const onFileUploaded = jest.fn(() => new Promise<void>(resolve => pending.push(resolve)));
      const { result } = renderHook(() => useFileUpload(onFileUploaded));

      await act(async () => void result.current.handleFiles([new File(['data'], 'db.zip', { type: 'application/zip' })]));
      await waitFor(() => expect(onFileUploaded).toHaveBeenCalledTimes(10));

      await act(async () => pending.splice(0).forEach(resolve => resolve()));
      await waitFor(() => expect(onFileUploaded).toHaveBeenCalledTimes(12));
      await act(async () => pending.splice(0).forEach(resolve => resolve()));
      await waitFor(() => expect(result.current.uploadingFiles).toEqual([]));
    });
  });

  describe('handleFiles — is_raster field', () => {
    it('passes isRaster: true to onFileUploaded when metadata.is_raster is true', async () => {
      xhrMock.responseText = JSON.stringify({ files: [{ id: 'file-123', metadata: { is_raster: true } }], skipped: [] });
      const onFileUploaded = jest.fn();
      const { result } = renderHook(() => useFileUpload(onFileUploaded));
      const file = new File(['data'], 'elevation.tif', { type: 'image/tiff' });
      await act(async () => {
        await result.current.handleFiles([file]);
      });
      expect(onFileUploaded).toHaveBeenCalledWith(expect.objectContaining({ isRaster: true }));
    });

    it('passes isRaster: false to onFileUploaded when metadata.is_raster is false', async () => {
      xhrMock.responseText = JSON.stringify({ files: [{ id: 'file-123', metadata: { is_raster: false } }], skipped: [] });
      const onFileUploaded = jest.fn();
      const { result } = renderHook(() => useFileUpload(onFileUploaded));
      const file = new File(['data'], 'layer.csv', { type: 'text/csv' });
      await act(async () => {
        await result.current.handleFiles([file]);
      });
      expect(onFileUploaded).toHaveBeenCalledWith(expect.objectContaining({ isRaster: false }));
    });

    it('passes isRaster: false to onFileUploaded when metadata.is_raster is absent', async () => {
      xhrMock.responseText = JSON.stringify({ files: [{ id: 'file-123', metadata: {} }], skipped: [] });
      const onFileUploaded = jest.fn();
      const { result } = renderHook(() => useFileUpload(onFileUploaded));
      const file = new File(['data'], 'layer.gpkg', { type: 'application/octet-stream' });
      await act(async () => {
        await result.current.handleFiles([file]);
      });
      expect(onFileUploaded).toHaveBeenCalledWith(expect.objectContaining({ isRaster: false }));
    });
  });

  describe('handleFiles — network / server errors', () => {
    it('adds an upload error when the server returns a non-2xx status', async () => {
      xhrMock.status = 500;
      xhrMock.responseText = JSON.stringify({ message: 'Internal server error' });

      const onFileUploaded = jest.fn();
      const { result } = renderHook(() => useFileUpload(onFileUploaded));

      const file = new File(['data'], 'layer.csv', { type: 'text/csv' });

      await act(async () => {
        await result.current.handleFiles([file]);
      });

      await waitFor(() => {
        expect(result.current.uploadErrors).toHaveLength(1);
        expect(result.current.uploadErrors[0]).toContain('layer.csv');
      });
    });

    // e.g. a OneDrive cloud-only file while the OneDrive app is closed
    it('reports an unreadable file without sending a request', async () => {
      const file = new File(['data'], 'layer.csv', { type: 'text/csv' });
      jest.spyOn(file, 'slice').mockReturnValue({
        arrayBuffer: () => Promise.reject(new DOMException('The requested file could not be read', 'NotReadableError')),
      } as unknown as Blob);

      const onFileUploaded = jest.fn();
      const { result } = renderHook(() => useFileUpload(onFileUploaded));

      await act(async () => {
        await result.current.handleFiles([file]);
      });

      expect(xhrMock.send).not.toHaveBeenCalled();
      expect(onFileUploaded).not.toHaveBeenCalled();
      await waitFor(() => {
        expect(result.current.uploadErrors).toEqual(['layer.csv: datasets.soil_data.file_not_readable']);
      });
    });
  });

  // No progress entry means FileUploadBox shows the file as being read
  describe('handleFiles — progress', () => {
    it('starts the progress at 0 once the file is read and the request starts', async () => {
      const { result } = renderHook(() => useFileUpload(jest.fn()));

      await act(async () => {
        await result.current.handleFiles([new File(['data'], 'layer.csv', { type: 'text/csv' })]);
      });

      expect(result.current.uploadProgress['layer.csv']).toEqual([0]);
    });

    it('clears progress left from an earlier upload of the same name', async () => {
      xhrMock.send.mockImplementationOnce(() => {
        const [, onProgress] = xhrMock.upload.addEventListener.mock.calls[0];
        onProgress({ lengthComputable: true, loaded: 4, total: 4 });
        xhrMock.onreadystatechange?.();
      });
      const { result } = renderHook(() => useFileUpload(jest.fn()));

      await act(async () => {
        await result.current.handleFiles([new File(['data'], 'layer.csv', { type: 'text/csv' })]);
      });
      expect(result.current.uploadProgress['layer.csv']).toEqual([100]);

      const unreadable = new File(['data'], 'layer.csv', { type: 'text/csv' });
      jest.spyOn(unreadable, 'slice').mockReturnValue({
        arrayBuffer: () => Promise.reject(new DOMException('The requested file could not be read', 'NotReadableError')),
      } as unknown as Blob);
      await act(async () => {
        await result.current.handleFiles([unreadable]);
      });

      expect(result.current.uploadProgress['layer.csv']).toBeUndefined();
    });
  });

  describe('handleFiles — size validation', () => {
    function createFileWithSize(name: string, sizeInBytes: number): File {
      const file = new File(['data'], name, { type: 'text/csv' });
      Object.defineProperty(file, 'size', { value: sizeInBytes, configurable: true });
      return file;
    }

    it('uploads a file under the size limit unchanged', async () => {
      const onFileUploaded = jest.fn();
      const { result } = renderHook(() => useFileUpload(onFileUploaded));
      const file = createFileWithSize('layer.csv', 1024);

      await act(async () => {
        await result.current.handleFiles([file]);
      });

      expect(xhrMock.send).toHaveBeenCalledTimes(1);
      expect(onFileUploaded).toHaveBeenCalledWith(expect.objectContaining({ name: 'layer.csv' }));
      expect(result.current.uploadErrors).toHaveLength(0);
    });

    it('rejects a file over the size limit without sending a request', async () => {
      (useStorageConfig as jest.Mock).mockReturnValue({
        storageConfig: { storageMode: 'local', maxUploadSizeMB: 1 },
        isLoading: false,
        isError: false,
      });
      const onFileUploaded = jest.fn();
      const { result } = renderHook(() => useFileUpload(onFileUploaded));
      const file = createFileWithSize('layer.csv', 2 * 1024 * 1024);

      await act(async () => {
        await result.current.handleFiles([file]);
      });

      expect(xhrMock.send).not.toHaveBeenCalled();
      expect(onFileUploaded).not.toHaveBeenCalled();
      await waitFor(() => {
        expect(result.current.uploadErrors).toHaveLength(1);
        expect(result.current.uploadErrors[0]).toContain('layer.csv');
      });
    });
  });
});
