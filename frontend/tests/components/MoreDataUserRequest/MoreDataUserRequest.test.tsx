import { act, fireEvent, render, screen } from '@testing-library/react';
import { MoreDataUserRequest } from 'components/MoreDataUserRequest/MoreDataUserRequest/MoreDataUserRequest';
import useAvailability from 'hooks/useAvailability';
import useAvailabilityMap from 'hooks/useAvailabilityMap';
import {
  MORE_DATA_LOCATION_MAX_LENGTH,
  MORE_DATA_REQUESTED_DATA_MAX_LENGTH,
  useMoreDataUserRequestCreate,
} from 'hooks/useMoreDataUserRequestCreate';
import { usePickedFilterNames } from 'hooks/usePickedFilterNames';
import { useAuthContext } from '../../../src/auth/AuthContextProvider';

jest.mock('../../../src/auth/AuthContextProvider', () => ({
  useAuthContext: jest.fn(),
}));
jest.mock('hooks/useAvailability', () => ({ __esModule: true, default: jest.fn() }));
jest.mock('hooks/useAvailabilityMap', () => ({ __esModule: true, default: jest.fn() }));
jest.mock('hooks/usePickedFilterNames', () => ({ usePickedFilterNames: jest.fn() }));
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
    (useAvailabilityMap as jest.Mock).mockReturnValue({ locationName: 'Nakuru, Kenya' });
    (useAvailability as jest.Mock).mockReturnValue({
      filterId: 'filter-1',
      isLoadingFilterId: false,
      coverageFilterId: 'coverage-filter-1',
      isLoadingPartialFilter: false,
    });
    (usePickedFilterNames as jest.Mock).mockReturnValue(['pH', 'Leptosols']);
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

  it('starts the form with the place searched for and the filters picked on the map', () => {
    render(<MoreDataUserRequest onClose={onClose} />);

    const form = screen.getByTestId('request-form');
    expect(form).toHaveAttribute('data-location', 'Nakuru, Kenya');
    expect(form).toHaveAttribute('data-requested-data', 'pH, Leptosols');
    expect(form).toHaveAttribute('data-waiting', 'false');
  });

  it.each([
    ['drawn-polygon', 1, 'My polygon'],
    ['h3-cell', 1, 'My map cell'],
    ['country', 1, 'My area'],
    // Nothing selected: the map view, which the map reports as a drawn polygon
    ['drawn-polygon', 0, 'Map view'],
  ])(
    'names a %s (%i selected) the map has no name for, and starts with no data when no filter is picked',
    (selectionType, selected, location) => {
      const selection = { type: 'FeatureCollection', features: Array(selected).fill({ type: 'Feature', geometry: null, properties: {} }) };
      (useAvailabilityMap as jest.Mock).mockReturnValue({ locationName: undefined, selectionType, selection });
      (usePickedFilterNames as jest.Mock).mockReturnValue([]);
      render(<MoreDataUserRequest onClose={onClose} />);

      expect(screen.getByTestId('request-form')).toHaveAttribute('data-location', location);
      expect(screen.getByTestId('request-form')).toHaveAttribute('data-requested-data', '');
    },
  );

  it('cuts the picked filters to what the form takes', () => {
    (usePickedFilterNames as jest.Mock).mockReturnValue(['x'.repeat(MORE_DATA_REQUESTED_DATA_MAX_LENGTH + 10)]);
    render(<MoreDataUserRequest onClose={onClose} />);

    expect(screen.getByTestId('request-form').getAttribute('data-requested-data')).toHaveLength(MORE_DATA_REQUESTED_DATA_MAX_LENGTH);
  });

  it('cuts a long place name to what the form takes, so it does not open in error', () => {
    (useAvailabilityMap as jest.Mock).mockReturnValue({ locationName: 'x'.repeat(MORE_DATA_LOCATION_MAX_LENGTH + 10) });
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
