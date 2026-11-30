import { render, screen, fireEvent } from '@testing-library/react';
import { SignInDialog } from 'components/SignInDialog/SignInDialog';
import { useAvailabilitySigninState } from 'hooks/useAvailabilitySigninState';
import { useAuthContext } from '../../../src/auth/AuthContextProvider';

jest.mock('../../../src/auth/AuthContextProvider', () => ({
  useAuthContext: jest.fn(),
}));

jest.mock('hooks/useAvailabilitySigninState', () => ({
  useAvailabilitySigninState: jest.fn(),
}));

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
  const availabilityState = { availabilityMap: { locationName: 'Nakuru, Kenya' }, availability: { searchValue: '' } };

  beforeEach(() => {
    jest.clearAllMocks();
    (useAuthContext as jest.Mock).mockReturnValue({ login });
    (useAvailabilitySigninState as jest.Mock).mockReturnValue(() => availabilityState);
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

  it("closes and logs in on Log in, carrying the map's selection and filters", () => {
    render(<SignInDialog visible={true} onClose={onClose} />);

    fireEvent.click(screen.getByRole('button', { name: 'Log in' }));

    expect(onClose).toHaveBeenCalledTimes(1);
    expect(login).toHaveBeenCalledWith(availabilityState);
  });

  it("carries the page's own state beside them", () => {
    const pageState = { downloadSummary: { datasetIds: ['a'], format: 'gpkg' } };
    render(<SignInDialog visible={true} pageState={pageState} onClose={onClose} />);

    fireEvent.click(screen.getByRole('button', { name: 'Log in' }));

    expect(login).toHaveBeenCalledWith({ ...availabilityState, ...pageState });
  });
});
