import { act, fireEvent, render, screen } from '@testing-library/react';
import { MyPrivateDatasetRequests } from '../../../src/pages/Profile/DataRequests/MyPrivateDatasetRequests/MyPrivateDatasetRequests';
import { useMyAccessRequestRows, type MyAccessRequestRow } from 'hooks/useMyAccessRequestRows';
import { useUserRequestWithdraw } from 'hooks/useUserRequestWithdraw';
import useNotifications from 'hooks/useNotifications';

jest.mock('hooks/useMyAccessRequestRows', () => ({ useMyAccessRequestRows: jest.fn() }));
jest.mock('hooks/useUserRequestWithdraw', () => ({ useUserRequestWithdraw: jest.fn() }));
jest.mock('hooks/useNotifications', () => ({ __esModule: true, default: jest.fn() }));

// Each option a button, which selects only that one
jest.mock('primereact/multiselect', () => ({
  MultiSelect: ({ value, onChange, options, placeholder }: any) => (
    <div data-testid={`multiselect-${placeholder}`} data-selected={JSON.stringify(value)}>
      {options.map((option: { label: string; value: string }) => (
        <button key={option.value} onClick={() => onChange({ value: [option.value] })}>
          {option.label}
        </button>
      ))}
    </div>
  ),
}));

jest.mock('components/Profile/MyAccessRequestsTable/MyAccessRequestsTable', () => ({
  MyAccessRequestsTable: ({ rows, isFiltered, onDelete }: any) => (
    <ul data-testid="my-access-requests-table" data-filtered={isFiltered}>
      {rows.map((row: MyAccessRequestRow) => (
        <li key={row.id}>
          {row.id}
          <button onClick={() => onDelete(row)}>Delete {row.id}</button>
        </li>
      ))}
    </ul>
  ),
}));

jest.mock('components/Profile/DeleteAccessRequestDialog/DeleteAccessRequestDialog', () => ({
  DeleteAccessRequestDialog: ({ row, isDeleting, onConfirm, onCancel }: any) => (
    <div data-testid="delete-dialog" data-row={row.id} data-deleting={isDeleting}>
      <button onClick={onCancel}>Cancel</button>
      <button onClick={onConfirm}>Confirm</button>
    </div>
  ),
}));

const row = (id: string, overrides: Partial<MyAccessRequestRow> = {}): MyAccessRequestRow => ({
  id,
  requestId: id.split('/')[0],
  datasetSlug: id.split('/')[1],
  datasetName: `Dataset ${id.split('/')[1]}`,
  message: null,
  createdAt: '2026-11-17T13:09:21.000Z',
  status: 'pending',
  reason: null,
  otherPendingDatasetNames: [],
  ...overrides,
});

const rows = [row('r1/a'), row('r2/b', { status: 'approved' }), row('r3/c', { status: 'denied' })];

const withdraw = jest.fn();
const showNotification = jest.fn();
const listed = () => screen.getAllByRole('listitem').map(li => li.firstChild?.textContent);

describe('MyPrivateDatasetRequests', () => {
  beforeEach(() => {
    (useMyAccessRequestRows as jest.Mock).mockReturnValue({ rows, isLoading: false, isError: false });
    (useUserRequestWithdraw as jest.Mock).mockReturnValue({ mutateAsync: withdraw, isPending: false });
    (useNotifications as jest.Mock).mockReturnValue({ showNotification });
  });

  afterEach(() => {
    jest.clearAllMocks();
  });

  it('lists every request until a status is picked', () => {
    render(<MyPrivateDatasetRequests />);

    expect(listed()).toEqual(['r1/a', 'r2/b', 'r3/c']);
    expect(screen.getByTestId('my-access-requests-table')).toHaveAttribute('data-filtered', 'false');
  });

  it('filters by status, offering only the statuses the user can see', () => {
    render(<MyPrivateDatasetRequests />);

    const filter = screen.getByTestId('multiselect-All statuses');
    expect(Array.from(filter.querySelectorAll('button')).map(button => button.textContent)).toEqual(['Pending', 'Approved', 'Denied']);

    fireEvent.click(screen.getByRole('button', { name: 'Approved' }));

    expect(listed()).toEqual(['r2/b']);
    expect(screen.getByTestId('my-access-requests-table')).toHaveAttribute('data-filtered', 'true');
  });

  it('shows a loader, not an empty table, while reading', () => {
    (useMyAccessRequestRows as jest.Mock).mockReturnValue({ rows: [], isLoading: true, isError: false });
    const { container } = render(<MyPrivateDatasetRequests />);

    expect(container.querySelector('.Loader')).toBeInTheDocument();
    // The spinner alone on white: nothing is under it to dim yet
    expect(container.querySelector('.LoaderOverlay')).toHaveClass('Transparent');
    expect(screen.queryByTestId('my-access-requests-table')).not.toBeInTheDocument();
  });

  it('says the read failed, rather than showing no requests', () => {
    (useMyAccessRequestRows as jest.Mock).mockReturnValue({ rows: [], isLoading: false, isError: true });
    render(<MyPrivateDatasetRequests />);

    expect(screen.getByText('Your requests could not be loaded. Please try again later.')).toBeInTheDocument();
    expect(screen.queryByTestId('my-access-requests-table')).not.toBeInTheDocument();
  });

  it('asks before deleting, and deletes nothing on Cancel', () => {
    render(<MyPrivateDatasetRequests />);

    fireEvent.click(screen.getByRole('button', { name: 'Delete r1/a' }));
    expect(screen.getByTestId('delete-dialog')).toHaveAttribute('data-row', 'r1/a');

    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByTestId('delete-dialog')).not.toBeInTheDocument();
    expect(withdraw).not.toHaveBeenCalled();
  });

  it('deletes the whole request on confirm, then closes the dialog', async () => {
    withdraw.mockResolvedValue(undefined);
    render(<MyPrivateDatasetRequests />);

    fireEvent.click(screen.getByRole('button', { name: 'Delete r1/a' }));
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Confirm' })));

    expect(withdraw).toHaveBeenCalledWith('r1');
    expect(screen.queryByTestId('delete-dialog')).not.toBeInTheDocument();
    expect(showNotification).not.toHaveBeenCalled();
  });

  it('keeps the dialog locked while deleting', () => {
    (useUserRequestWithdraw as jest.Mock).mockReturnValue({ mutateAsync: withdraw, isPending: true });
    render(<MyPrivateDatasetRequests />);

    fireEvent.click(screen.getByRole('button', { name: 'Delete r1/a' }));
    expect(screen.getByTestId('delete-dialog')).toHaveAttribute('data-deleting', 'true');
  });

  it('says an admin answered the request meanwhile when the backend refuses it', async () => {
    withdraw.mockRejectedValue(Object.assign(new Error('HTTP 409'), { status: 409 }));
    render(<MyPrivateDatasetRequests />);

    fireEvent.click(screen.getByRole('button', { name: 'Delete r1/a' }));
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Confirm' })));

    expect(showNotification).toHaveBeenCalledWith({
      id: 'access_request_delete_failed',
      type: 'error',
      title: 'Request not deleted',
      message: 'An administrator has already answered this request, so it can no longer be deleted.',
    });
    expect(screen.queryByTestId('delete-dialog')).not.toBeInTheDocument();
  });

  it('says the request could not be deleted on any other failure', async () => {
    withdraw.mockRejectedValue(new TypeError('Failed to fetch'));
    render(<MyPrivateDatasetRequests />);

    fireEvent.click(screen.getByRole('button', { name: 'Delete r1/a' }));
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Confirm' })));

    expect(showNotification).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'error', message: 'Your request could not be deleted. Please try again later.' }),
    );
  });
});
