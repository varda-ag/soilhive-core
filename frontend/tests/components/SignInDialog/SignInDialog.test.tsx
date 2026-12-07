import { render, screen, fireEvent } from '@testing-library/react';
import { useLocation } from 'react-router';
import { SignInDialog } from 'components/SignInDialog/SignInDialog';
import { useAuthContext } from '../../../src/auth/AuthContextProvider';

jest.mock('../../../src/auth/AuthContextProvider', () => ({
  useAuthContext: jest.fn(),
}));

jest.mock('react-router', () => ({ useLocation: jest.fn() }));

const mockMapLinkPath = '/?filterId=full-id&coverageFilterId=coverage-id&bbox=1,2,3,4&coverageMap=true';
jest.mock('hooks/useMapLink', () => ({ useMapLinkPath: () => mockMapLinkPath }));

jest.mock('components/Dialog/Dialog', () => ({
  Dialog: ({ visible, header, ariaLabel, closeOnOverlay, secondaryText, primaryText, onPrimary, onSecondary, children }: any) =>
    visible ? (
      <div data-testid="mock-dialog" aria-label={ariaLabel} data-header={header ?? 'none'} data-close-on-overlay={closeOnOverlay}>
        <div data-testid="dialog-content">{children}</div>
        <button onClick={onSecondary}>{secondaryText}</button>
        <button onClick={onPrimary}>{primaryText}</button>
      </div>
    ) : null,
}));

describe('SignInDialog', () => {
  const login = jest.fn();
  const onClose = jest.fn();
  const pageState = { downloadSummary: { datasetIds: ['a'], format: 'gpkg' } };

  beforeEach(() => {
    jest.clearAllMocks();
    (useAuthContext as jest.Mock).mockReturnValue({ login });
    (useLocation as jest.Mock).mockReturnValue({ pathname: '/download' });
  });

  it('renders nothing while not visible', () => {
    render(<SignInDialog visible={false} onClose={onClose} />);

    expect(screen.queryByTestId('mock-dialog')).not.toBeInTheDocument();
  });

  it('asks to log in, as the legacy platform did: no title bar, Cancel and Log in, closed by a click outside', () => {
    render(<SignInDialog visible={true} onClose={onClose} />);

    const dialog = screen.getByTestId('mock-dialog');
    expect(dialog).toHaveAttribute('aria-label', 'Please log in to download.');
    expect(dialog).toHaveAttribute('data-header', 'none');
    expect(dialog).toHaveAttribute('data-close-on-overlay', 'true');
    expect(screen.getByTestId('dialog-content')).toHaveTextContent('Please log in to download.');
    expect(screen.getByRole('button', { name: 'Cancel' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Log in' })).toBeInTheDocument();
  });

  it('says what else the visitor logs in for when given a message', () => {
    render(<SignInDialog visible={true} message="Please log in to request access to this dataset." onClose={onClose} />);

    expect(screen.getByTestId('mock-dialog')).toHaveAttribute('aria-label', 'Please log in to request access to this dataset.');
    expect(screen.getByTestId('dialog-content')).toHaveTextContent('Please log in to request access to this dataset.');
    expect(screen.getByTestId('dialog-content')).not.toHaveTextContent('Please log in to download.');
  });

  it('closes without logging in on Cancel', () => {
    render(<SignInDialog visible={true} onClose={onClose} />);

    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));

    expect(onClose).toHaveBeenCalledTimes(1);
    expect(login).not.toHaveBeenCalled();
  });

  it("closes and logs in on Log in off Home, carrying Home's Map link for its state and Back (docs/adr/0089)", () => {
    render(<SignInDialog visible={true} onClose={onClose} />);

    fireEvent.click(screen.getByRole('button', { name: 'Log in' }));

    expect(onClose).toHaveBeenCalledTimes(1);
    expect(login).toHaveBeenCalledWith({ mapLink: mockMapLinkPath });
  });

  it("carries the page's own state beside it", () => {
    render(<SignInDialog visible={true} pageState={pageState} onClose={onClose} />);

    fireEvent.click(screen.getByRole('button', { name: 'Log in' }));

    expect(login).toHaveBeenCalledWith({ mapLink: mockMapLinkPath, ...pageState });
  });

  it('carries no Map link on Home, whose URL the sign-in returns to is one', () => {
    (useLocation as jest.Mock).mockReturnValue({ pathname: '/' });
    render(<SignInDialog visible={true} onClose={onClose} />);

    fireEvent.click(screen.getByRole('button', { name: 'Log in' }));

    expect(login).toHaveBeenCalledWith({});
  });
});
