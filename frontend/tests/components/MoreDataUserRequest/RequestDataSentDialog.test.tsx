import { fireEvent, render, screen } from '@testing-library/react';
import { useNavigate } from 'react-router';
import { RequestDataSentDialog } from 'components/MoreDataUserRequest/RequestDataSentDialog/RequestDataSentDialog';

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

describe('RequestDataSentDialog', () => {
  const onClose = jest.fn();
  const navigate = jest.fn();

  beforeEach(() => {
    jest.clearAllMocks();
    (useNavigate as jest.Mock).mockReturnValue(navigate);
  });

  it('says the request was sent and where to follow it, with Close and Go to profile page', () => {
    render(<RequestDataSentDialog onClose={onClose} />);

    expect(screen.getByTestId('mock-dialog')).toHaveAttribute('data-header', 'Request sent');
    expect(screen.getByTestId('dialog-content')).toHaveTextContent(
      "Thank you! We'll do our best to make this data available on the platform. You can check its status in your profile page.",
    );
    expect(screen.getAllByRole('button').map(button => button.textContent)).toEqual(['Close', 'Go to profile page']);

    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(navigate).not.toHaveBeenCalled();
  });

  it("opens the profile page's Additional data tab and closes the popup", () => {
    render(<RequestDataSentDialog onClose={onClose} />);

    fireEvent.click(screen.getByRole('button', { name: 'Go to profile page' }));

    expect(navigate).toHaveBeenCalledWith('/profile/data-requests/additional-data');
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});
