import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook } from '@testing-library/react';
import type { ReactNode } from 'react';
import { useSavedSearchGeoJsonDownload } from 'hooks/useSavedSearchGeoJsonDownload';
import { useRequest } from '../../src/api-client';
import { downloadFile } from '../../src/utilities/download';

jest.mock('../../src/api-client', () => ({ useRequest: jest.fn() }));
jest.mock('../../src/configuration/api', () => ({ BACKEND_BASE_URL: 'https://api.example.com' }));
jest.mock('../../src/utilities/download', () => ({ downloadFile: jest.fn() }));

const request = jest.fn();
(useRequest as jest.Mock).mockReturnValue({ request });

const polygon = {
  type: 'Polygon',
  coordinates: [
    [
      [36, -0.4],
      [36.2, -0.4],
      [36.2, -0.2],
      [36, -0.4],
    ],
  ],
};

// jsdom's Blob has no text()
const readText = (blob: Blob) =>
  new Promise<string>(resolve => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result as string);
    reader.readAsText(blob);
  });

const renderDownload = () => {
  const queryClient = new QueryClient();
  const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>;
  return renderHook(() => useSavedSearchGeoJsonDownload(), { wrapper });
};

describe('useSavedSearchGeoJsonDownload', () => {
  let blobs: Blob[];

  beforeEach(() => {
    blobs = [];
    URL.createObjectURL = jest.fn((blob: Blob) => {
      blobs.push(blob);
      return 'blob:area';
    });
    URL.revokeObjectURL = jest.fn();
  });

  afterEach(() => {
    jest.clearAllMocks();
  });

  it("downloads the full Filter's geometries as GeoJSON, named after the search", async () => {
    request.mockResolvedValue({ id: 'full/1', filter: { geometries: [polygon, polygon], parameters: { soil_properties: ['ph'] } } });
    const { result } = renderDownload();

    let fileText = '';
    await act(async () => {
      await result.current.mutateAsync({ name: 'Nitrogen in Tanzania', filterId: 'full/1' });
      fileText = await readText(blobs[0]);
    });

    expect(request).toHaveBeenCalledWith({
      url: 'https://api.example.com/data-filters/full%2F1',
      method: 'GET',
      showErrorNotification: false,
    });
    expect(downloadFile).toHaveBeenCalledWith('blob:area', 'Nitrogen in Tanzania.geojson');
    expect(blobs[0].type).toBe('application/geo+json');
    expect(JSON.parse(fileText)).toEqual({
      type: 'FeatureCollection',
      features: [
        { type: 'Feature', geometry: polygon, properties: {} },
        { type: 'Feature', geometry: polygon, properties: {} },
      ],
    });
    expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:area');
  });

  it('downloads nothing and fails when the Filter cannot be read', async () => {
    request.mockRejectedValue(Object.assign(new Error('HTTP 500'), { status: 500 }));
    const { result } = renderDownload();

    await act(() => expect(result.current.mutateAsync({ name: 'A', filterId: 'f1' })).rejects.toMatchObject({ status: 500 }));

    expect(downloadFile).not.toHaveBeenCalled();
  });
});
