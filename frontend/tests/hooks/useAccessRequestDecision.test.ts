import { renderHook } from '@testing-library/react';
import { useAccessRequestDecision } from 'hooks/useAccessRequestDecision';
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

describe('useAccessRequestDecision', () => {
  beforeEach(() => {
    request.mockResolvedValue({ id: 'request-1' });
  });

  afterEach(() => {
    jest.clearAllMocks();
    invalidateQueries.mockReset();
  });

  it("approves one Dataset of the request, with the admin's message trimmed, and no toast of its own", async () => {
    const { result } = renderHook(() => useAccessRequestDecision('request-1'));

    await result.current.decide({ datasetSlug: 'ds-a', approve: true, reason: '  Cite the dataset.  ' });

    expect(request).toHaveBeenCalledWith(
      expect.objectContaining({
        url: 'https://api.example.com/access-requests/request-1/decisions',
        method: 'POST',
        body: { decisions: [{ dataset: 'ds-a', approve: true, reason: 'Cite the dataset.' }] },
        showErrorNotification: false,
      }),
    );
  });

  it('sends no reason when the admin wrote none', async () => {
    const { result } = renderHook(() => useAccessRequestDecision('request-1'));

    await result.current.decide({ datasetSlug: 'ds-a', approve: false, reason: '   ' });

    expect(request).toHaveBeenCalledWith(expect.objectContaining({ body: { decisions: [{ dataset: 'ds-a', approve: false }] } }));
  });

  it("reads the admins' list again, and the Dataset's access list after an approval", async () => {
    const { result } = renderHook(() => useAccessRequestDecision('request-1'));

    await result.current.decide({ datasetSlug: 'ds-a', approve: true, reason: '' });

    expect(invalidateQueries).toHaveBeenCalledWith({ queryKey: ['access-requests', 'admin'] });
    expect(invalidateQueries).toHaveBeenCalledWith({ queryKey: ['dataset-entitlements', 'ds-a'] });
  });

  it('returns once the list is read again, so the row is never shown as still pending', async () => {
    let listRead = () => {};
    invalidateQueries.mockImplementation(({ queryKey }) =>
      queryKey[1] === 'admin' ? new Promise<void>(resolve => (listRead = resolve)) : Promise.resolve(),
    );
    const { result } = renderHook(() => useAccessRequestDecision('request-1'));
    let isDone = false;

    const decision = result.current.decide({ datasetSlug: 'ds-a', approve: true, reason: '' }).then(() => (isDone = true));
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(isDone).toBe(false);

    listRead();
    await decision;
    expect(isDone).toBe(true);
  });

  it("leaves the Dataset's access list alone after a denial", async () => {
    const { result } = renderHook(() => useAccessRequestDecision('request-1'));

    await result.current.decide({ datasetSlug: 'ds-a', approve: false, reason: '' });

    expect(invalidateQueries).toHaveBeenCalledWith({ queryKey: ['access-requests', 'admin'] });
    expect(invalidateQueries).not.toHaveBeenCalledWith({ queryKey: ['dataset-entitlements', 'ds-a'] });
  });

  it('reads the list again when the backend refuses, e.g. another admin decided first, and rethrows', async () => {
    const refusal = { status: 409, message: "'Ds A' was already decided" };
    request.mockRejectedValue(refusal);
    const { result } = renderHook(() => useAccessRequestDecision('request-1'));

    await expect(result.current.decide({ datasetSlug: 'ds-a', approve: false, reason: '' })).rejects.toBe(refusal);

    expect(invalidateQueries).toHaveBeenCalledWith({ queryKey: ['access-requests', 'admin'] });
  });
});
