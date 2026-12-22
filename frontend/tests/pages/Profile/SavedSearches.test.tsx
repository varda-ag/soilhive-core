import { act, fireEvent, render, screen } from '@testing-library/react';
import { SavedSearches } from '../../../src/pages/Profile/SavedSearches/SavedSearches';
import { useMySavedSearchRows, type MySavedSearchRow } from 'hooks/useMySavedSearchRows';
import { useDeleteSavedSearch } from 'hooks/useSavedSearches';
import useNotifications from 'hooks/useNotifications';

jest.mock('hooks/useMySavedSearchRows', () => ({ useMySavedSearchRows: jest.fn() }));
jest.mock('hooks/useSavedSearches', () => ({ useDeleteSavedSearch: jest.fn() }));
jest.mock('hooks/useNotifications', () => ({ __esModule: true, default: jest.fn() }));

jest.mock('components/Profile/MySavedSearchesTable/MySavedSearchesTable', () => ({
  MySavedSearchesTable: ({ rows, isFiltered, onDelete }: any) => (
    <ul data-testid="my-saved-searches-table" data-filtered={isFiltered}>
      {rows.map((row: MySavedSearchRow) => (
        <li key={row.id}>
          {row.id}
          <button onClick={() => onDelete(row)}>Delete {row.id}</button>
        </li>
      ))}
    </ul>
  ),
}));

jest.mock('components/Profile/DeleteSavedSearchDialog/DeleteSavedSearchDialog', () => ({
  DeleteSavedSearchDialog: ({ row, isDeleting, onConfirm, onCancel }: any) => (
    <div data-testid="delete-dialog" data-row={row.id} data-deleting={isDeleting}>
      <button onClick={onCancel}>Cancel</button>
      <button onClick={onConfirm}>Confirm</button>
    </div>
  ),
}));

const row = (id: string, overrides: Partial<MySavedSearchRow> = {}): MySavedSearchRow => ({
  id,
  name: 'Nitrogen in Tanzania',
  location: 'Tanzania',
  areaM2: 945_087_000_000,
  filtersApplied: 'pH',
  createdAt: '2026-11-17T13:09:21.000Z',
  showInFilterPanel: false,
  filterId: `full-${id}`,
  mapLinkSearch: `filterId=full-${id}`,
  ...overrides,
});

const rows = [row('s1'), row('s2', { name: 'Vineyards', location: 'Turin, Italy' }), row('s3', { name: 'Trees', location: 'My polygon' })];

const deleteSavedSearch = jest.fn();
const showNotification = jest.fn();
const listed = () => screen.getAllByRole('listitem').map(li => li.firstChild?.textContent);
const search = (text: string) => fireEvent.change(screen.getByPlaceholderText('Search by name or location'), { target: { value: text } });

describe('SavedSearches', () => {
  beforeEach(() => {
    (useMySavedSearchRows as jest.Mock).mockReturnValue({ rows, isLoading: false, isError: false });
    (useDeleteSavedSearch as jest.Mock).mockReturnValue({ mutateAsync: deleteSavedSearch, isPending: false });
    (useNotifications as jest.Mock).mockReturnValue({ showNotification });
  });

  afterEach(() => {
    jest.clearAllMocks();
  });

  it('says what the page is for, without the soil analysis it does not offer', () => {
    render(<SavedSearches />);

    expect(screen.getByRole('heading', { name: 'My saved searches' })).toBeInTheDocument();
    expect(
      screen.getByText(
        'On this page you can manage your saved searches: download the GeoJSON file, add it to the filter panel in the map, go to the search in the map or delete it.',
      ),
    ).toBeInTheDocument();
  });

  it('lists every saved search until something is typed in the search box', () => {
    render(<SavedSearches />);

    expect(listed()).toEqual(['s1', 's2', 's3']);
    expect(screen.getByTestId('my-saved-searches-table')).toHaveAttribute('data-filtered', 'false');
  });

  it('finds saved searches by name or by location, whatever the case', () => {
    render(<SavedSearches />);

    search('  vine ');
    expect(listed()).toEqual(['s2']);
    expect(screen.getByTestId('my-saved-searches-table')).toHaveAttribute('data-filtered', 'true');

    search('MY POLYGON');
    expect(listed()).toEqual(['s3']);

    search('tanzania');
    expect(listed()).toEqual(['s1']);

    search('Kenya');
    expect(screen.queryAllByRole('listitem')).toEqual([]);
    expect(screen.getByTestId('my-saved-searches-table')).toHaveAttribute('data-filtered', 'true');

    search('');
    expect(listed()).toEqual(['s1', 's2', 's3']);
  });

  it('shows a loader, not an empty table, while reading', () => {
    (useMySavedSearchRows as jest.Mock).mockReturnValue({ rows: [], isLoading: true, isError: false });
    const { container } = render(<SavedSearches />);

    expect(container.querySelector('.LoaderOverlay')).toHaveClass('Transparent');
    expect(screen.queryByTestId('my-saved-searches-table')).not.toBeInTheDocument();
    expect(screen.queryByPlaceholderText('Search by name or location')).not.toBeInTheDocument();
  });

  it('says the read failed, rather than showing no saved searches', () => {
    (useMySavedSearchRows as jest.Mock).mockReturnValue({ rows: [], isLoading: false, isError: true });
    render(<SavedSearches />);

    expect(screen.getByText('Your saved searches could not be loaded. Please try again later.')).toBeInTheDocument();
    expect(screen.queryByTestId('my-saved-searches-table')).not.toBeInTheDocument();
  });

  it('asks before deleting, and deletes nothing on Cancel', () => {
    render(<SavedSearches />);

    fireEvent.click(screen.getByRole('button', { name: 'Delete s2' }));
    expect(screen.getByTestId('delete-dialog')).toHaveAttribute('data-row', 's2');

    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByTestId('delete-dialog')).not.toBeInTheDocument();
    expect(deleteSavedSearch).not.toHaveBeenCalled();
  });

  it('deletes the saved search on confirm, then closes the dialog', async () => {
    deleteSavedSearch.mockResolvedValue(undefined);
    render(<SavedSearches />);

    fireEvent.click(screen.getByRole('button', { name: 'Delete s2' }));
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Confirm' })));

    expect(deleteSavedSearch).toHaveBeenCalledWith('s2');
    expect(screen.queryByTestId('delete-dialog')).not.toBeInTheDocument();
    expect(showNotification).not.toHaveBeenCalled();
  });

  it('says nothing when the saved search was already deleted, e.g. in another tab', async () => {
    deleteSavedSearch.mockRejectedValue(Object.assign(new Error('HTTP 404'), { status: 404 }));
    render(<SavedSearches />);

    fireEvent.click(screen.getByRole('button', { name: 'Delete s1' }));
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Confirm' })));

    expect(showNotification).not.toHaveBeenCalled();
    expect(screen.queryByTestId('delete-dialog')).not.toBeInTheDocument();
  });

  it('says the deletion failed otherwise', async () => {
    deleteSavedSearch.mockRejectedValue(Object.assign(new Error('HTTP 500'), { status: 500 }));
    render(<SavedSearches />);

    fireEvent.click(screen.getByRole('button', { name: 'Delete s1' }));
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Confirm' })));

    expect(showNotification).toHaveBeenCalledWith({
      id: 'saved_search_delete_failed',
      type: 'error',
      title: 'Saved search not deleted',
      message: 'Your saved search could not be deleted. Please try again later.',
    });
    expect(screen.queryByTestId('delete-dialog')).not.toBeInTheDocument();
  });

  it('shows the deletion in progress in the dialog', () => {
    (useDeleteSavedSearch as jest.Mock).mockReturnValue({ mutateAsync: deleteSavedSearch, isPending: true });
    render(<SavedSearches />);

    fireEvent.click(screen.getByRole('button', { name: 'Delete s1' }));

    expect(screen.getByTestId('delete-dialog')).toHaveAttribute('data-deleting', 'true');
  });
});
