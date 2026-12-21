import { fireEvent, render, screen } from '@testing-library/react';
import { useLocation } from 'react-router';
import { SaveSearchSignInDialog } from 'components/SavedSearches/SaveSearchSignInDialog/SaveSearchSignInDialog';
import { useAuthContext } from '../../../src/auth/AuthContextProvider';

jest.mock('../../../src/auth/AuthContextProvider', () => ({ useAuthContext: jest.fn() }));
jest.mock('react-router', () => ({ useLocation: jest.fn() }));

const mockMapLinkPath = '/?filterId=full-id&coverageFilterId=coverage-id&bbox=1,2,3,4&coverageMap=true';
jest.mock('hooks/useMapLink', () => ({ useMapLinkPath: () => mockMapLinkPath }));

jest.mock('components/Dialog/Dialog', () => ({
  Dialog: ({ header, secondaryText, primaryText, onPrimary, onSecondary, children }: any) => (
    <div data-testid="mock-dialog" data-header={header}>
      <div data-testid="dialog-content">{children}</div>
      <button onClick={onSecondary}>{secondaryText}</button>
      <button onClick={onPrimary}>{primaryText}</button>
    </div>
  ),
}));

describe('SaveSearchSignInDialog', () => {
  const login = jest.fn();
  const signup = jest.fn();
  const onClose = jest.fn();

  beforeEach(() => {
    jest.clearAllMocks();
    (useAuthContext as jest.Mock).mockReturnValue({ login, signup });
    (useLocation as jest.Mock).mockReturnValue({ pathname: '/' });
  });

  it('says saved searches are for registered users', () => {
    render(<SaveSearchSignInDialog onClose={onClose} />);

    expect(screen.getByTestId('mock-dialog')).toHaveAttribute('data-header', 'Log in to save searches');
    expect(screen.getByTestId('dialog-content')).toHaveTextContent('Saved searches are available to registered users.');
    expect(screen.getByTestId('dialog-content')).toHaveTextContent('Log in or register to keep this search and open it again at any time.');
  });

  it('logs in back to Home, whose own URL keeps the map', () => {
    render(<SaveSearchSignInDialog onClose={onClose} />);

    fireEvent.click(screen.getByRole('button', { name: 'Log in' }));

    expect(onClose).toHaveBeenCalled();
    expect(login).toHaveBeenCalledWith(undefined);
  });

  it('registers, carrying the map off Home', () => {
    (useLocation as jest.Mock).mockReturnValue({ pathname: '/explore' });
    render(<SaveSearchSignInDialog onClose={onClose} />);

    fireEvent.click(screen.getByRole('button', { name: 'Register' }));

    expect(onClose).toHaveBeenCalled();
    expect(signup).toHaveBeenCalledWith({ mapLink: mockMapLinkPath });
  });
});
