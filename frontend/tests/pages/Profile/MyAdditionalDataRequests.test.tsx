import { act, fireEvent, render, screen } from '@testing-library/react';
import { MyAdditionalDataRequests } from '../../../src/pages/Profile/DataRequests/MyAdditionalDataRequests/MyAdditionalDataRequests';
import { useMyMoreDataRequestRows, type MyMoreDataRequestRow } from 'hooks/useMyMoreDataRequestRows';
import { useUserRequestWithdraw } from 'hooks/useUserRequestWithdraw';
import useNotifications from 'hooks/useNotifications';

jest.mock('hooks/useMyMoreDataRequestRows', () => ({ useMyMoreDataRequestRows: jest.fn() }));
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

jest.mock('components/Profile/MyMoreDataRequestsTable/MyMoreDataRequestsTable', () => ({
  MyMoreDataRequestsTable: ({ rows, isFiltered, onDelete }: any) => (
    <ul data-testid="my-more-data-requests-table" data-filtered={isFiltered}>
      {rows.map((row: MyMoreDataRequestRow) => (
        <li key={row.id}>
          {row.id}
          <button onClick={() => onDelete(row)}>Delete {row.id}</button>
        </li>
      ))}
    </ul>
  ),
}));

jest.mock('components/Profile/DeleteMoreDataRequestDialog/DeleteMoreDataRequestDialog', () => ({
  DeleteMoreDataRequestDialog: ({ row, isDeleting, onConfirm, onCancel }: any) => (
    <div data-testid="delete-dialog" data-row={row.id} data-deleting={isDeleting}>
      <button onClick={onCancel}>Cancel</button>
      <button onClick={onConfirm}>Confirm</button>
    </div>
  ),
}));

const row = (id: string, overrides: Partial<MyMoreDataRequestRow> = {}): MyMoreDataRequestRow => ({
  id,
  locationName: 'My polygon',
  requestedData: 'pH',
  createdAt: '2026-11-17T13:09:21.000Z',
  status: 'pending',
  reason: null,
  ...overrides,
});

const rows = [row('r1'), row('r2', { status: 'finished' })];

const withdraw = jest.fn();
const showNotification = jest.fn();
const listed = () => screen.getAllByRole('listitem').map(li => li.firstChild?.textContent);

describe('MyAdditionalDataRequests', () => {
  beforeEach(() => {
    (useMyMoreDataRequestRows as jest.Mock).mockReturnValue({ rows, isLoading: false, isError: false });
    (useUserRequestWithdraw as jest.Mock).mockReturnValue({ mutateAsync: withdraw, isPending: false });
    (useNotifications as jest.Mock).mockReturnValue({ showNotification });
  });

  afterEach(() => {
    jest.clearAllMocks();
  });

  it('lists every request until a status is picked', () => {
    render(<MyAdditionalDataRequests />);

    expect(listed()).toEqual(['r1', 'r2']);
    expect(screen.getByTestId('my-more-data-requests-table')).toHaveAttribute('data-filtered', 'false');
  });

  it('filters by status, Pending or Closed', () => {
    render(<MyAdditionalDataRequests />);

    const filter = screen.getByTestId('multiselect-All statuses');
    expect(Array.from(filter.querySelectorAll('button')).map(button => button.textContent)).toEqual(['Pending', 'Closed']);

    fireEvent.click(screen.getByRole('button', { name: 'Closed' }));

    expect(listed()).toEqual(['r2']);
    expect(screen.getByTestId('my-more-data-requests-table')).toHaveAttribute('data-filtered', 'true');
  });

  it('shows a loader, not an empty table, while reading', () => {
    (useMyMoreDataRequestRows as jest.Mock).mockReturnValue({ rows: [], isLoading: true, isError: false });
    const { container } = render(<MyAdditionalDataRequests />);

    expect(container.querySelector('.LoaderOverlay')).toHaveClass('Transparent');
    expect(screen.queryByTestId('my-more-data-requests-table')).not.toBeInTheDocument();
  });

  it('says the read failed, rather than showing no requests', () => {
    (useMyMoreDataRequestRows as jest.Mock).mockReturnValue({ rows: [], isLoading: false, isError: true });
    render(<MyAdditionalDataRequests />);

    expect(screen.getByText('Your requests could not be loaded. Please try again later.')).toBeInTheDocument();
    expect(screen.queryByTestId('my-more-data-requests-table')).not.toBeInTheDocument();
  });

  it('asks before deleting, and deletes nothing on Cancel', () => {
    render(<MyAdditionalDataRequests />);

    fireEvent.click(screen.getByRole('button', { name: 'Delete r1' }));
    expect(screen.getByTestId('delete-dialog')).toHaveAttribute('data-row', 'r1');

    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByTestId('delete-dialog')).not.toBeInTheDocument();
    expect(withdraw).not.toHaveBeenCalled();
  });

  it('deletes the request on confirm, then closes the dialog', async () => {
    withdraw.mockResolvedValue(undefined);
    render(<MyAdditionalDataRequests />);

    fireEvent.click(screen.getByRole('button', { name: 'Delete r1' }));
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Confirm' })));

    expect(withdraw).toHaveBeenCalledWith('r1');
    expect(screen.queryByTestId('delete-dialog')).not.toBeInTheDocument();
    expect(showNotification).not.toHaveBeenCalled();
  });

  it('says an admin closed the request meanwhile when the backend refuses it', async () => {
    withdraw.mockRejectedValue(Object.assign(new Error('HTTP 409'), { status: 409 }));
    render(<MyAdditionalDataRequests />);

    fireEvent.click(screen.getByRole('button', { name: 'Delete r1' }));
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Confirm' })));

    expect(showNotification).toHaveBeenCalledWith({
      id: 'more_data_request_delete_failed',
      type: 'error',
      title: 'Request not deleted',
      message: 'An administrator has already closed this request, so it can no longer be deleted.',
    });
    expect(screen.queryByTestId('delete-dialog')).not.toBeInTheDocument();
  });

  it('says the request could not be deleted on any other failure', async () => {
    withdraw.mockRejectedValue(new TypeError('Failed to fetch'));
    render(<MyAdditionalDataRequests />);

    fireEvent.click(screen.getByRole('button', { name: 'Delete r1' }));
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Confirm' })));

    expect(showNotification).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'error', message: 'Your request could not be deleted. Please try again later.' }),
    );
  });
});
