import { act, fireEvent, render, screen } from '@testing-library/react';
import { SaveSearch } from 'components/SavedSearches/SaveSearch/SaveSearch';
import { useCurrentSearch } from 'hooks/useCurrentSearch';
import useNotifications from 'hooks/useNotifications';
import { useSavedSearches, useSaveSearch } from 'hooks/useSavedSearches';
import { useAuthContext } from '../../../src/auth/AuthContextProvider';

jest.mock('../../../src/auth/AuthContextProvider', () => ({ useAuthContext: jest.fn() }));
jest.mock('hooks/useCurrentSearch', () => ({ useCurrentSearch: jest.fn() }));
jest.mock('hooks/useNotifications', () => ({ __esModule: true, default: jest.fn() }));
jest.mock('hooks/useSavedSearches', () => ({
  SAVED_SEARCH_NAME_MAX_LENGTH: 10,
  useSavedSearches: jest.fn(),
  useSaveSearch: jest.fn(),
}));
jest.mock('components/SavedSearches/SaveSearchDialog/SaveSearchDialog', () => ({
  SaveSearchDialog: ({ initialName, initialShowInFilterPanel, isUpdate, isWaiting, saveError, onSubmit }: any) => (
    <div
      data-testid="save-form"
      data-name={initialName}
      data-in-panel={initialShowInFilterPanel}
      data-update={isUpdate}
      data-waiting={isWaiting}
    >
      {saveError && <p data-testid="save-error">{saveError}</p>}
      <button onClick={() => onSubmit({ name: 'Kenya trial', showInFilterPanel: true })}>save</button>
    </div>
  ),
}));
jest.mock('components/SavedSearches/SaveSearchSignInDialog/SaveSearchSignInDialog', () => ({
  SaveSearchSignInDialog: () => <div data-testid="sign-in" />,
}));

const LINK = 'filterId=full-id&coverageFilterId=coverage-id';
const saved = { id: 'saved-1', name: 'Old name', show_in_filter_panel: true };

describe('SaveSearch', () => {
  const saveSearch = jest.fn();
  const showNotification = jest.fn();
  const onClose = jest.fn();

  beforeEach(() => {
    jest.clearAllMocks();
    (useAuthContext as jest.Mock).mockReturnValue({ isAuthenticated: true });
    (useSavedSearches as jest.Mock).mockReturnValue({ isPending: false });
    (useSaveSearch as jest.Mock).mockReturnValue({ mutateAsync: saveSearch, isPending: false });
    (useNotifications as jest.Mock).mockReturnValue({ showNotification });
    (useCurrentSearch as jest.Mock).mockReturnValue({ mapLink: LINK, summary: 'My polygon' });
  });

  const submit = () => act(async () => fireEvent.click(screen.getByText('save')));

  it('saves a new search under the name typed, then says so and closes', async () => {
    saveSearch.mockResolvedValue({});
    render(<SaveSearch onClose={onClose} />);
    expect(screen.getByTestId('save-form')).toHaveAttribute('data-name', 'My polygon');
    expect(screen.getByTestId('save-form')).toHaveAttribute('data-update', 'false');
    expect(screen.getByTestId('save-form')).toHaveAttribute('data-in-panel', 'false');

    await submit();

    expect(saveSearch).toHaveBeenCalledWith({ id: undefined, name: 'Kenya trial', showInFilterPanel: true, mapLink: LINK });
    expect(showNotification).toHaveBeenCalledWith(expect.objectContaining({ type: 'success', title: 'Search saved' }));
    expect(onClose).toHaveBeenCalled();
  });

  it('updates the saved search the map already shows: its name and its search', async () => {
    saveSearch.mockResolvedValue({});
    (useCurrentSearch as jest.Mock).mockReturnValue({ mapLink: LINK, summary: 'My polygon', savedSearch: saved });
    render(<SaveSearch onClose={onClose} />);
    expect(screen.getByTestId('save-form')).toHaveAttribute('data-name', 'Old name');
    expect(screen.getByTestId('save-form')).toHaveAttribute('data-update', 'true');
    expect(screen.getByTestId('save-form')).toHaveAttribute('data-in-panel', 'true');

    await submit();

    expect(saveSearch).toHaveBeenCalledWith({ id: 'saved-1', name: 'Kenya trial', showInFilterPanel: true, mapLink: LINK });
  });

  it('cuts a long name to what the form takes', () => {
    (useCurrentSearch as jest.Mock).mockReturnValue({ mapLink: LINK, summary: 'My polygon, pH, Trees' });
    render(<SaveSearch onClose={onClose} />);

    expect(screen.getByTestId('save-form')).toHaveAttribute('data-name', 'My polygon');
  });

  it('waits for the map saving its filters', () => {
    (useCurrentSearch as jest.Mock).mockReturnValue({ mapLink: undefined, summary: 'My polygon' });
    render(<SaveSearch onClose={onClose} />);

    expect(screen.getByTestId('save-form')).toHaveAttribute('data-waiting', 'true');
  });

  it('keeps the form open and says why when the save fails', async () => {
    saveSearch.mockRejectedValue(new Error('boom'));
    render(<SaveSearch onClose={onClose} />);

    await submit();

    expect(screen.getByTestId('save-error')).toHaveTextContent('The search could not be saved. Please try again.');
    expect(onClose).not.toHaveBeenCalled();
  });

  it('says so when the user has as many saved searches as the backend keeps', async () => {
    saveSearch.mockRejectedValue({ status: 429 });
    render(<SaveSearch onClose={onClose} />);

    await submit();

    expect(screen.getByTestId('save-error')).toHaveTextContent('You already have 100 saved searches. Delete one to save another.');
    expect(onClose).not.toHaveBeenCalled();
  });

  it('waits for the saved searches, which say whether to update', () => {
    (useSavedSearches as jest.Mock).mockReturnValue({ isPending: true });
    render(<SaveSearch onClose={onClose} />);

    expect(screen.queryByTestId('save-form')).not.toBeInTheDocument();
  });

  it('waits for the names a new name starts with', () => {
    (useCurrentSearch as jest.Mock).mockReturnValue({ mapLink: LINK, summary: undefined });
    render(<SaveSearch onClose={onClose} />);

    expect(screen.queryByTestId('save-form')).not.toBeInTheDocument();
  });

  it('opens a saved search at once, as its name is known', () => {
    (useCurrentSearch as jest.Mock).mockReturnValue({ mapLink: LINK, summary: undefined, savedSearch: saved });
    render(<SaveSearch onClose={onClose} />);

    expect(screen.getByTestId('save-form')).toHaveAttribute('data-name', 'Old name');
  });

  it('asks a guest to log in', () => {
    (useAuthContext as jest.Mock).mockReturnValue({ isAuthenticated: false });
    render(<SaveSearch onClose={onClose} />);

    expect(screen.getByTestId('sign-in')).toBeInTheDocument();
    expect(screen.queryByTestId('save-form')).not.toBeInTheDocument();
  });
});
