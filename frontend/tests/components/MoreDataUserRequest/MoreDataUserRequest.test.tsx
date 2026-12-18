import { act, fireEvent, render, screen } from '@testing-library/react';
import { MoreDataUserRequest } from 'components/MoreDataUserRequest/MoreDataUserRequest/MoreDataUserRequest';
import useAvailability from 'hooks/useAvailability';
import { useMapDescription } from 'hooks/useMapDescription';
import {
  MORE_DATA_LOCATION_MAX_LENGTH,
  MORE_DATA_REQUESTED_DATA_MAX_LENGTH,
  useMoreDataUserRequestCreate,
} from 'hooks/useMoreDataUserRequestCreate';
import { useAuthContext } from '../../../src/auth/AuthContextProvider';

jest.mock('../../../src/auth/AuthContextProvider', () => ({
  useAuthContext: jest.fn(),
}));
jest.mock('hooks/useAvailability', () => ({ __esModule: true, default: jest.fn() }));
jest.mock('hooks/useMapDescription', () => ({ useMapDescription: jest.fn() }));
jest.mock('hooks/useMoreDataUserRequestCreate', () => ({
  ...jest.requireActual('hooks/useMoreDataUserRequestCreate'),
  useMoreDataUserRequestCreate: jest.fn(),
}));

jest.mock('components/SignInDialog/SignInDialog', () => ({
  SignInDialog: ({ message, onClose }: any) => (
    <div data-testid="sign-in-dialog" onClick={onClose}>
      {message}
    </div>
  ),
}));
jest.mock('components/MoreDataUserRequest/RequestDataDialog/RequestDataDialog', () => ({
  RequestDataDialog: ({ initialValues, isWaiting, isSubmitting, sendError, onSubmit }: any) => (
    <div
      data-testid="request-form"
      data-location={initialValues.location}
      data-requested-data={initialValues.requestedData}
      data-waiting={isWaiting}
      data-submitting={isSubmitting}
    >
      {sendError && <p data-testid="send-error">{sendError}</p>}
      <button onClick={() => onSubmit(FORM_VALUES)}>send</button>
    </div>
  ),
}));
jest.mock('components/MoreDataUserRequest/RequestDataSentDialog/RequestDataSentDialog', () => ({
  RequestDataSentDialog: ({ onClose }: any) => <div data-testid="sent-dialog" onClick={onClose} />,
}));

const FORM_VALUES = { location: 'Nakuru, Kenya', requestedData: 'pH, Leptosols', reason: 'A soil carbon study' };

describe('MoreDataUserRequest', () => {
  const createRequest = jest.fn();
  const onClose = jest.fn();

  beforeEach(() => {
    jest.clearAllMocks();
    (useAuthContext as jest.Mock).mockReturnValue({ isAuthenticated: true });
    (useMapDescription as jest.Mock).mockReturnValue({ areaName: 'Nakuru, Kenya', filterDescription: 'pH, Leptosols' });
    (useAvailability as jest.Mock).mockReturnValue({
      filterId: 'filter-1',
      isLoadingFilterId: false,
      coverageFilterId: 'coverage-filter-1',
      isLoadingPartialFilter: false,
    });
    (useMoreDataUserRequestCreate as jest.Mock).mockReturnValue({ mutateAsync: createRequest, isPending: false, isError: false });
  });

  const send = async () => {
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'send' })));
  };

  it('asks a signed-out visitor to log in first', () => {
    (useAuthContext as jest.Mock).mockReturnValue({ isAuthenticated: false });
    render(<MoreDataUserRequest onClose={onClose} />);

    expect(screen.getByTestId('sign-in-dialog')).toHaveTextContent('Please log in to request additional soil data.');
    expect(screen.queryByTestId('request-form')).not.toBeInTheDocument();
    fireEvent.click(screen.getByTestId('sign-in-dialog'));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("starts the form with the map's Area name and Filter description", () => {
    render(<MoreDataUserRequest onClose={onClose} />);

    const form = screen.getByTestId('request-form');
    expect(form).toHaveAttribute('data-location', 'Nakuru, Kenya');
    expect(form).toHaveAttribute('data-requested-data', 'pH, Leptosols');
    expect(form).toHaveAttribute('data-waiting', 'false');
  });

  it('starts with no data when no filter is picked', () => {
    (useMapDescription as jest.Mock).mockReturnValue({ areaName: 'Map view', filterDescription: '' });
    render(<MoreDataUserRequest onClose={onClose} />);

    expect(screen.getByTestId('request-form')).toHaveAttribute('data-location', 'Map view');
    expect(screen.getByTestId('request-form')).toHaveAttribute('data-requested-data', '');
  });

  it('opens once the names in the Filter description have loaded', () => {
    (useMapDescription as jest.Mock).mockReturnValue({ areaName: 'Nakuru, Kenya', filterDescription: undefined });
    const { rerender } = render(<MoreDataUserRequest onClose={onClose} />);
    expect(screen.queryByTestId('request-form')).not.toBeInTheDocument();

    (useMapDescription as jest.Mock).mockReturnValue({ areaName: 'Nakuru, Kenya', filterDescription: 'pH' });
    rerender(<MoreDataUserRequest onClose={onClose} />);
    expect(screen.getByTestId('request-form')).toHaveAttribute('data-requested-data', 'pH');
  });

  it('cuts the Filter description to what the form takes', () => {
    (useMapDescription as jest.Mock).mockReturnValue({
      areaName: 'Nakuru, Kenya',
      filterDescription: 'x'.repeat(MORE_DATA_REQUESTED_DATA_MAX_LENGTH + 10),
    });
    render(<MoreDataUserRequest onClose={onClose} />);

    expect(screen.getByTestId('request-form').getAttribute('data-requested-data')).toHaveLength(MORE_DATA_REQUESTED_DATA_MAX_LENGTH);
  });

  it('cuts a long place name to what the form takes, so it does not open in error', () => {
    (useMapDescription as jest.Mock).mockReturnValue({ areaName: 'x'.repeat(MORE_DATA_LOCATION_MAX_LENGTH + 10), filterDescription: '' });
    render(<MoreDataUserRequest onClose={onClose} />);

    expect(screen.getByTestId('request-form').getAttribute('data-location')).toHaveLength(MORE_DATA_LOCATION_MAX_LENGTH);
  });

  it.each([
    ['full', { filterId: undefined, isLoadingFilterId: true, coverageFilterId: undefined, isLoadingPartialFilter: false }],
    ['coverage', { filterId: 'filter-1', isLoadingFilterId: false, coverageFilterId: undefined, isLoadingPartialFilter: true }],
  ])('waits for the map saving its %s filter', (_label, availability) => {
    (useAvailability as jest.Mock).mockReturnValue(availability);
    render(<MoreDataUserRequest onClose={onClose} />);

    expect(screen.getByTestId('request-form')).toHaveAttribute('data-waiting', 'true');
  });

  it('sends what was typed with the map filters, then says it was sent', async () => {
    createRequest.mockResolvedValue({ id: 'request-1' });
    render(<MoreDataUserRequest onClose={onClose} />);

    await send();

    expect(createRequest).toHaveBeenCalledWith({
      locationName: 'Nakuru, Kenya',
      filterId: 'filter-1',
      coverageFilterId: 'coverage-filter-1',
      requestedData: 'pH, Leptosols',
      reason: 'A soil carbon study',
    });
    expect(screen.getByTestId('sent-dialog')).toBeInTheDocument();
    fireEvent.click(screen.getByTestId('sent-dialog'));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('sends without a filter when the map could not save one', async () => {
    (useAvailability as jest.Mock).mockReturnValue({
      filterId: undefined,
      isLoadingFilterId: false,
      coverageFilterId: undefined,
      isLoadingPartialFilter: false,
    });
    createRequest.mockResolvedValue({ id: 'request-1' });
    render(<MoreDataUserRequest onClose={onClose} />);

    await send();

    expect(createRequest).toHaveBeenCalledWith(expect.objectContaining({ filterId: undefined }));
  });

  it("keeps the form open with the backend's reason for a refusal", async () => {
    createRequest.mockRejectedValue({
      status: 429,
      body: { detail: 'You already have 10 pending requests for more data: wait for an answer, or withdraw one' },
    });
    render(<MoreDataUserRequest onClose={onClose} />);

    await send();

    // The test double of t does not fill in {{reason}}
    expect(screen.getByTestId('send-error')).toHaveTextContent("Couldn't send the request: {{reason}}");
    expect(screen.queryByTestId('sent-dialog')).not.toBeInTheDocument();
  });

  it('asks to try again after a server failure, whose words are not shown', async () => {
    createRequest.mockRejectedValue({ status: 500, body: { detail: 'relation "user_requests" does not exist' } });
    render(<MoreDataUserRequest onClose={onClose} />);

    await send();

    expect(screen.getByTestId('send-error')).toHaveTextContent("Couldn't send the request. Please try again.");
  });
});
