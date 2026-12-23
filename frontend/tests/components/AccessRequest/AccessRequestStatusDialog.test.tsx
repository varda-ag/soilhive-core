import { render, screen, fireEvent } from '@testing-library/react';
import { useNavigate } from 'react-router';
import { AccessRequestStatusDialog } from 'components/AccessRequest/AccessRequestStatusDialog/AccessRequestStatusDialog';

jest.mock('react-router', () => ({ useNavigate: jest.fn() }));

jest.mock('components/Dialog/Dialog', () => ({
  Dialog: ({ header, primaryText, secondaryText, onPrimary, onSecondary, children }: any) => (
    <div data-testid="mock-dialog" data-header={header}>
      <div data-testid="dialog-content">{children}</div>
      {secondaryText && <button onClick={onSecondary}>{secondaryText}</button>}
      <button onClick={onPrimary}>{primaryText}</button>
    </div>
  ),
}));

const buttonNames = () => screen.getAllByRole('button').map(button => button.textContent);

describe('AccessRequestStatusDialog', () => {
  const onClose = jest.fn();
  const navigate = jest.fn();

  beforeEach(() => {
    jest.clearAllMocks();
    (useNavigate as jest.Mock).mockReturnValue(navigate);
  });

  it('says the request was sent, with Close and Go to profile page', () => {
    render(<AccessRequestStatusDialog status="sent" datasetName="Soil Carbon Kenya" onClose={onClose} />);

    expect(screen.getByTestId('mock-dialog')).toHaveAttribute('data-header', 'Permission for privacy data');
    expect(screen.getByTestId('dialog-content')).toHaveTextContent('You can check your access request status in your profile page.');
    expect(buttonNames()).toEqual(['Close', 'Go to profile page']);

    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(navigate).not.toHaveBeenCalled();
  });

  it('says the dataset is asked for already, with the same two buttons', () => {
    render(<AccessRequestStatusDialog status="alreadyRequested" datasetName="Soil Carbon Kenya" onClose={onClose} />);

    expect(screen.getByTestId('mock-dialog')).toHaveAttribute('data-header', "You can't access this dataset");
    // The test double of Trans renders its key
    expect(screen.getByTestId('dialog-content')).toHaveTextContent('access_request.already_requested.text');
    expect(buttonNames()).toEqual(['Close', 'Go to profile page']);
  });

  it.each(['sent', 'alreadyRequested'] as const)('opens the profile page and closes the popup (%s)', status => {
    render(<AccessRequestStatusDialog status={status} datasetName="Soil Carbon Kenya" onClose={onClose} />);

    fireEvent.click(screen.getByRole('button', { name: 'Go to profile page' }));

    expect(navigate).toHaveBeenCalledWith('/profile/data-requests');
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});
