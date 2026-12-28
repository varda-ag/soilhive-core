import { act, renderHook } from '@testing-library/react';
import { useFileManagement } from 'hooks/useFileManagement';
import { httpClient } from '../../src/api-client/httpClient';

jest.mock('react-router', () => ({ useParams: () => ({ id: 'dataset-1' }) }));
jest.mock('../../src/api-client/httpClient', () => ({ httpClient: jest.fn() }));

const showNotification = jest.fn();
jest.mock('hooks/useNotifications', () => ({ __esModule: true, default: () => ({ showNotification }) }));

const httpClientMock = httpClient as jest.Mock;

describe('useFileManagement', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('takes a file out of the dataset, then deletes it', async () => {
    httpClientMock.mockResolvedValue(undefined);
    const { result } = renderHook(() => useFileManagement());

    await act(() => result.current.deleteFileAndMapping('file-1'));

    expect(httpClientMock.mock.calls.map(([{ method, url }]) => [method, url])).toEqual([
      ['DELETE', expect.stringContaining('/datasets/dataset-1/dataset-file-mapping?fileId=file-1')],
      ['DELETE', expect.stringContaining('/files/file-1')],
    ]);
  });

  it('counts a file that is already gone as deleted', async () => {
    httpClientMock.mockRejectedValue({ status: 404, message: 'Not found' });
    const { result } = renderHook(() => useFileManagement());

    await act(() => expect(result.current.deleteFileAndMapping('file-1')).resolves.toBeUndefined());

    expect(showNotification).not.toHaveBeenCalled();
  });

  it('fails, with a notification, when the backend refuses it', async () => {
    httpClientMock.mockRejectedValue({ status: 409, message: 'The dataset is being loaded' });
    const { result } = renderHook(() => useFileManagement());

    await act(() => expect(result.current.deleteFileAndMapping('file-1')).rejects.toMatchObject({ status: 409 }));

    expect(httpClientMock).toHaveBeenCalledTimes(1);
    expect(showNotification).toHaveBeenCalledWith(expect.objectContaining({ message: 'The dataset is being loaded' }));
  });
});
