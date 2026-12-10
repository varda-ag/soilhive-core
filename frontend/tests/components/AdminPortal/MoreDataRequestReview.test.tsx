import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MoreDataRequestReview } from 'components/AdminPortal/MoreDataRequestsTable/MoreDataRequestReview/MoreDataRequestReview';
import type { MoreDataRequestRow } from 'hooks/useAdminMoreDataRequests';
import useNotifications from 'hooks/useNotifications';
import { useUserRequestAdminNotes } from 'hooks/useUserRequestAdminNotes';
import { useUserRequestClose } from 'hooks/useUserRequestClose';

jest.mock('hooks/useUserRequestClose', () => ({ useUserRequestClose: jest.fn() }));
jest.mock('hooks/useUserRequestAdminNotes', () => ({ useUserRequestAdminNotes: jest.fn() }));
jest.mock('hooks/useNotifications', () => ({ __esModule: true, default: jest.fn() }));

const close = jest.fn();
const saveNotes = jest.fn();
const showNotification = jest.fn();

const row: MoreDataRequestRow = {
  id: 'request-1',
  requesterName: 'Matthew Honington',
  email: 'matthew.honington@soillab.org',
  locationName: 'My polygon',
  mapLinkSearch: null,
  requestedData: 'pH, Organic matter, Leptosols',
  message: 'A soil carbon study',
  createdAt: '2026-11-17T13:09:21.000Z',
  status: 'pending',
  reason: null,
  adminNotes: null,
};

const renderReview = (overrides: Partial<MoreDataRequestRow> = {}) => render(<MoreDataRequestReview row={{ ...row, ...overrides }} />);

const messageBox = () => screen.getByRole('textbox', { name: /Optional message to the user/ });
const closeButton = () => screen.getByTestId('sh-more-data-request-close');

describe('MoreDataRequestReview', () => {
  beforeEach(() => {
    (useUserRequestClose as jest.Mock).mockReturnValue({ close });
    (useUserRequestAdminNotes as jest.Mock).mockReturnValue({ saveNotes });
    (useNotifications as jest.Mock).mockReturnValue({ showNotification });
    close.mockResolvedValue({});
  });

  afterEach(() => {
    jest.clearAllMocks();
  });

  it('shows all the data asked for and why', () => {
    renderReview();

    expect(screen.getByText('Requested data')).toBeInTheDocument();
    expect(screen.getByText('pH, Organic matter, Leptosols')).toBeInTheDocument();
    expect(screen.getByText('Reason for the request')).toBeInTheDocument();
    expect(screen.getByText('A soil carbon study')).toBeInTheDocument();
  });

  it('shows a dash when the requester gave no reason', () => {
    renderReview({ message: null });

    expect(screen.getByText('—')).toBeInTheDocument();
  });

  it("keeps the admins' notes on the request, read again from its own list", () => {
    renderReview();

    expect(screen.getByRole('textbox', { name: /Internal comments for the admin\/s/ })).toBeInTheDocument();
    expect(useUserRequestAdminNotes).toHaveBeenCalledWith('request-1', ['user-requests', 'admin', 'more_data']);
  });

  it("closes a pending request with the admin's message and says so", async () => {
    renderReview();

    fireEvent.change(messageBox(), { target: { value: 'We added the data' } });
    await act(async () => fireEvent.click(closeButton()));

    expect(close).toHaveBeenCalledWith('We added the data');
    expect(showNotification).toHaveBeenCalledWith(expect.objectContaining({ type: 'success', title: 'Request closed' }));
  });

  it('says why the backend refused, and lets the admin try again', async () => {
    close.mockRejectedValue({ status: 409, message: 'This request is no longer pending' });
    renderReview();

    await act(async () => fireEvent.click(closeButton()));

    expect(showNotification).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'error', title: 'Request not closed', message: 'This request is no longer pending' }),
    );
    await waitFor(() => expect(closeButton()).toBeEnabled());
  });

  it('says only that it failed on a server error', async () => {
    close.mockRejectedValue({ status: 500, message: 'relation does not exist' });
    renderReview();

    await act(async () => fireEvent.click(closeButton()));

    expect(showNotification).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'error', message: "The request couldn't be closed. Try again." }),
    );
  });

  it('shows the message sent with a closed request, and nothing to close it with', () => {
    renderReview({ status: 'finished', reason: 'We added the data' });

    expect(screen.getByText('Message to the user')).toBeInTheDocument();
    expect(screen.getByText('We added the data')).toBeInTheDocument();
    expect(screen.queryByTestId('sh-more-data-request-close')).not.toBeInTheDocument();
    expect(screen.queryByRole('textbox', { name: /Optional message to the user/ })).not.toBeInTheDocument();
  });

  it('says a withdrawn request was withdrawn, with nothing to close it with', () => {
    renderReview({ status: 'withdrawn' });

    expect(screen.getByText('The user withdrew this request.')).toBeInTheDocument();
    expect(screen.queryByTestId('sh-more-data-request-close')).not.toBeInTheDocument();
  });
});
