import { renderHook } from '@testing-library/react';
import { useUserRequestClose } from 'hooks/useUserRequestClose';
import { useRequest } from '../../src/api-client';

jest.mock('../../src/api-client', () => ({ useRequest: jest.fn() }));
jest.mock('../../src/configuration/api', () => ({ BACKEND_BASE_URL: 'https://api.example.com' }));

// Runs mutationFn directly, so the test reads the request it makes.
const invalidateQueries = jest.fn();
jest.mock('@tanstack/react-query', () => ({
  useMutation: jest.fn(({ mutationFn }: { mutationFn: unknown }) => ({ mutateAsync: mutationFn, isPending: false })),
  useQueryClient: () => ({ invalidateQueries }),
}));

const request = jest.fn();
(useRequest as jest.Mock).mockReturnValue({ request });

describe('useUserRequestClose', () => {
  beforeEach(() => {
    request.mockResolvedValue({ id: 'request-1', status: 'finished' });
  });

  afterEach(() => {
    jest.clearAllMocks();
  });

  it("closes the request with the admin's message, trimmed, and no toast of its own", async () => {
    const { result } = renderHook(() => useUserRequestClose('request/1'));

    await result.current.close('  We added the data  ');

    expect(request).toHaveBeenCalledWith(
      expect.objectContaining({
        url: 'https://api.example.com/user-requests/request%2F1/close',
        method: 'POST',
        body: { reason: 'We added the data' },
        showErrorNotification: false,
      }),
    );
  });

  it('sends no message when the admin wrote none', async () => {
    const { result } = renderHook(() => useUserRequestClose('request-1'));

    await result.current.close('   ');

    expect(request).toHaveBeenCalledWith(expect.objectContaining({ body: {} }));
  });

  it('reads the list again whether it was closed or refused', async () => {
    const { result } = renderHook(() => useUserRequestClose('request-1'));

    await result.current.close('');
    expect(invalidateQueries).toHaveBeenCalledWith({ queryKey: ['user-requests', 'admin', 'more_data'] });

    invalidateQueries.mockClear();
    request.mockRejectedValue({ status: 409, message: 'Request already closed' });
    await expect(result.current.close('')).rejects.toEqual({ status: 409, message: 'Request already closed' });
    expect(invalidateQueries).toHaveBeenCalledWith({ queryKey: ['user-requests', 'admin', 'more_data'] });
  });
});
