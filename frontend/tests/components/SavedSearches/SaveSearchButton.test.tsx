import { fireEvent, render, screen } from '@testing-library/react';
import { SaveSearchButton } from 'components/SavedSearches/SaveSearchButton/SaveSearchButton';
import { SaveSearchContext } from 'components/SavedSearches/SaveSearchContext';
import { useCurrentSearch } from 'hooks/useCurrentSearch';
import { useAuthContext } from '../../../src/auth/AuthContextProvider';

jest.mock('../../../src/auth/AuthContextProvider', () => ({ useAuthContext: jest.fn() }));
jest.mock('hooks/useCurrentSearch', () => ({ useCurrentSearch: jest.fn() }));

const renderButton = (open: (() => void) | undefined) => {
  render(
    <SaveSearchContext.Provider value={open}>
      <SaveSearchButton />
    </SaveSearchContext.Provider>,
  );
  return open;
};

describe('SaveSearchButton', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    (useAuthContext as jest.Mock).mockReturnValue({ isAuthenticated: true });
    (useCurrentSearch as jest.Mock).mockReturnValue({ savedSearch: undefined });
  });

  it('opens the save form', () => {
    const open = renderButton(jest.fn());

    fireEvent.click(screen.getByRole('button', { name: 'Save search' }));

    expect(open).toHaveBeenCalled();
  });

  it('offers to update a search that is saved already', () => {
    (useCurrentSearch as jest.Mock).mockReturnValue({ savedSearch: { id: 'saved-1' } });
    renderButton(jest.fn());

    expect(screen.getByRole('button', { name: 'Update saved search' })).toBeInTheDocument();
  });

  it('opens the form for a guest too, which asks them to log in', () => {
    (useAuthContext as jest.Mock).mockReturnValue({ isAuthenticated: false });
    const open = renderButton(jest.fn());

    fireEvent.click(screen.getByRole('button', { name: 'Save search' }));

    expect(open).toHaveBeenCalled();
    expect(useCurrentSearch).not.toHaveBeenCalled();
  });

  it('is not shown where no page holds the form', () => {
    renderButton(undefined);

    expect(screen.queryByTestId('sh-save-search-button')).not.toBeInTheDocument();
  });
});
