import { fireEvent, render, screen, within } from '@testing-library/react';
import { RequestDataDialog } from 'components/MoreDataUserRequest/RequestDataDialog/RequestDataDialog';
import { MORE_DATA_LOCATION_MAX_LENGTH, MORE_DATA_REASON_MAX_LENGTH } from 'hooks/useMoreDataUserRequestCreate';
import useTheme from 'hooks/useTheme';

jest.mock('hooks/useTheme', () => ({
  __esModule: true,
  default: jest.fn(),
}));

jest.mock('react-i18next', () => ({
  ...jest.requireActual('../../__mocks__/react-i18next'),
  // Shows the key and the link it was given
  Trans: ({ i18nKey, components }: { i18nKey: string; components: { a?: React.ReactElement } }) => (
    <span data-testid={`trans-${i18nKey}`}>
      {i18nKey}
      {components.a}
    </span>
  ),
}));

jest.mock('components/Dialog/Dialog', () => ({
  Dialog: ({ header, isLoading, isPrimaryDisabled, primaryText, secondaryText, onPrimary, onSecondary, children }: any) => (
    <div data-testid="mock-dialog" data-header={header} data-loading={isLoading}>
      {children}
      <button onClick={onSecondary}>{secondaryText}</button>
      <button disabled={isLoading || isPrimaryDisabled} onClick={onPrimary}>
        {primaryText}
      </button>
    </div>
  ),
}));

const LOCATION = 'Location';
const REQUESTED_DATA = 'What kind of data are you looking for?';
const REASON = 'Would you like to share why you need this data?';

const renderDialog = (
  props: {
    initialValues?: { location: string; requestedData: string };
    isWaiting?: boolean;
    isSubmitting?: boolean;
    sendError?: string;
  } = {},
) => {
  const handlers = { onClose: jest.fn(), onSubmit: jest.fn() };
  render(<RequestDataDialog initialValues={{ location: '', requestedData: '' }} {...props} {...handlers} />);
  return handlers;
};

// The label wraps its field (FormFieldWrapper), so a field is found by its label text
const fieldOf = (label: string) => within(screen.getByText(label).closest('label')!).getByRole('textbox') as HTMLInputElement;
const fill = (label: string, value: string) => fireEvent.change(fieldOf(label), { target: { value } });
const submitButton = () => screen.getByRole('button', { name: 'Request data' });

describe('RequestDataDialog', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    (useTheme as jest.Mock).mockReturnValue({ themeConfig: { privacyPolicyHtml: '<p>Policy</p>' } });
  });

  it('starts with what the map knows, every field editable, and no reason', () => {
    renderDialog({ initialValues: { location: 'Nakuru, Kenya', requestedData: 'pH, Leptosols' } });

    expect(screen.getByTestId('mock-dialog')).toHaveAttribute('data-header', 'Request soil data');
    expect(fieldOf(LOCATION)).toHaveValue('Nakuru, Kenya');
    expect(fieldOf(REQUESTED_DATA)).toHaveValue('pH, Leptosols');
    expect(fieldOf(REASON)).toHaveValue('');
    [LOCATION, REQUESTED_DATA, REASON].forEach(label => expect(fieldOf(label)).toBeEnabled());
    expect(screen.getByText(`${MORE_DATA_REASON_MAX_LENGTH} symbols left`)).toBeInTheDocument();
  });

  it('can only be sent with a location and the data wanted, and sends what was typed', () => {
    const { onSubmit } = renderDialog();
    expect(submitButton()).toBeDisabled();

    fill(LOCATION, 'Nakuru, Kenya');
    expect(submitButton()).toBeDisabled();
    fill(REQUESTED_DATA, '   ');
    expect(submitButton()).toBeDisabled();
    fill(REQUESTED_DATA, 'pH');
    expect(submitButton()).toBeEnabled();

    fill(REASON, 'A soil carbon study');
    fireEvent.click(submitButton());

    expect(onSubmit).toHaveBeenCalledWith({ location: 'Nakuru, Kenya', requestedData: 'pH', reason: 'A soil carbon study' });
  });

  it('says a location is too long for the backend, and holds the request', () => {
    renderDialog({ initialValues: { location: 'x'.repeat(MORE_DATA_LOCATION_MAX_LENGTH + 1), requestedData: 'pH' } });

    // The test double of t does not fill in {{max}}
    expect(screen.getByText('Use up to {{max}} characters')).toBeInTheDocument();
    expect(submitButton()).toBeDisabled();
  });

  it('says a reason is too long for the backend, and holds the request', () => {
    renderDialog({ initialValues: { location: 'Nakuru, Kenya', requestedData: 'pH' } });
    expect(submitButton()).toBeEnabled();

    // The box stops typing at the limit, but not every way of filling it
    fill(REASON, 'x'.repeat(MORE_DATA_REASON_MAX_LENGTH + 1));

    expect(screen.getByText('Use up to {{max}} characters')).toBeInTheDocument();
    expect(submitButton()).toBeDisabled();

    fill(REASON, 'x'.repeat(MORE_DATA_REASON_MAX_LENGTH));

    expect(screen.queryByText('Use up to {{max}} characters')).not.toBeInTheDocument();
    expect(submitButton()).toBeEnabled();
  });

  it('holds the request while the map saves its filter', () => {
    renderDialog({ initialValues: { location: 'Nakuru, Kenya', requestedData: 'pH' }, isWaiting: true });

    expect(submitButton()).toBeDisabled();
  });

  it('locks while the request is being sent', () => {
    renderDialog({ initialValues: { location: 'Nakuru, Kenya', requestedData: 'pH' }, isSubmitting: true });

    expect(screen.getByTestId('mock-dialog')).toHaveAttribute('data-loading', 'true');
  });

  it('says why the last request was refused', () => {
    renderDialog({ sendError: "Couldn't send the request. Please try again." });

    expect(screen.getByText("Couldn't send the request. Please try again.")).toBeInTheDocument();
  });

  it('closes on Cancel', () => {
    const { onClose } = renderDialog();

    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));

    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('links the privacy policy, and asks no consent to emails, which the service does not send', () => {
    renderDialog();

    expect(within(screen.getByTestId('trans-more_data_user_request.form.privacy')).getByRole('link')).toHaveAttribute(
      'href',
      expect.stringContaining('privacy'),
    );
    expect(screen.queryByText(/consent/i)).not.toBeInTheDocument();
  });

  it('leaves out the privacy policy sentence when the service has none', () => {
    (useTheme as jest.Mock).mockReturnValue({ themeConfig: { privacyPolicyHtml: '' } });
    renderDialog();

    expect(screen.queryByTestId('trans-more_data_user_request.form.privacy')).not.toBeInTheDocument();
  });
});
