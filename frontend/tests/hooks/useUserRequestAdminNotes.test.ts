import { renderHook } from '@testing-library/react';
import { useUserRequestAdminNotes } from 'hooks/useUserRequestAdminNotes';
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

const LIST = ['user-requests', 'admin', 'more_data'];

describe('useUserRequestAdminNotes', () => {
  beforeEach(() => {
    request.mockResolvedValue({ id: 'request-1', admin_notes: 'Ask the owner.' });
  });

  afterEach(() => {
    jest.clearAllMocks();
  });

  it("replaces the whole request's notes, trimmed, with no toast of its own", async () => {
    const { result } = renderHook(() => useUserRequestAdminNotes('request/1', LIST));

    await result.current.saveNotes('  Ask the owner.  ');

    expect(request).toHaveBeenCalledWith(
      expect.objectContaining({
        url: 'https://api.example.com/user-requests/request%2F1/admin-notes',
        method: 'PUT',
        body: { admin_notes: 'Ask the owner.' },
        showErrorNotification: false,
      }),
    );
  });

  it('sends blank notes to clear them', async () => {
    const { result } = renderHook(() => useUserRequestAdminNotes('request-1', LIST));

    await result.current.saveNotes('   ');

    expect(request).toHaveBeenCalledWith(expect.objectContaining({ body: { admin_notes: '' } }));
  });

  it("reads the admins' list it is in again, so the request's other rows show the same notes", async () => {
    const { result } = renderHook(() => useUserRequestAdminNotes('request-1', LIST));

    await result.current.saveNotes('Ask the owner.');

    expect(invalidateQueries).toHaveBeenCalledWith({ queryKey: LIST });
  });

  it('lets the caller say why they were not saved, and reads nothing again', async () => {
    request.mockRejectedValue({ status: 404, message: 'Not found' });
    const { result } = renderHook(() => useUserRequestAdminNotes('request-1', LIST));

    await expect(result.current.saveNotes('Ask the owner.')).rejects.toEqual({ status: 404, message: 'Not found' });
    expect(invalidateQueries).not.toHaveBeenCalled();
  });
});
