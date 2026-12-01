import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { AccessRequestReview } from 'components/AdminPortal/AccessRequestsTable/AccessRequestReview/AccessRequestReview';
import type { AccessRequestRow } from 'hooks/useAdminAccessRequests';
import { useAccessRequestDecision } from 'hooks/useAccessRequestDecision';
import useNotifications from 'hooks/useNotifications';
import { handleError } from '../../../src/api-client/error';

jest.mock('react-i18next', () => {
  const mock = jest.requireActual('../../__mocks__/react-i18next');
  const { cloneElement } = jest.requireActual('react');
  return {
    ...mock,
    // With its {{values}} filled in, as i18next does
    useTranslation: (ns: string) => {
      const translation = mock.useTranslation(ns);
      const t = (key: string, values?: Record<string, string>) =>
        translation.t(key).replace(/{{(\w+)}}/g, (_: string, name: string) => values?.[name] ?? '');
      return { ...translation, t };
    },
    // The sentence with its link, as the real Trans makes it
    Trans: ({ t, i18nKey, components }: { t: (key: string) => string; i18nKey: string; components: { a: React.ReactElement } }) => {
      const [before, linkText, after] = t(i18nKey).split(/<\/?a>/);
      return (
        <>
          {before}
          {cloneElement(components.a, {}, linkText)}
          {after}
        </>
      );
    },
  };
});
jest.mock('hooks/useAccessRequestDecision', () => ({ useAccessRequestDecision: jest.fn() }));
jest.mock('hooks/useNotifications', () => ({ __esModule: true, default: jest.fn() }));

const decide = jest.fn();
const showNotification = jest.fn();
const writeText = jest.fn();

const row: AccessRequestRow = {
  id: 'request-1/ds-a',
  requestId: 'request-1',
  requesterName: 'Matthew Honington',
  email: 'matthew.honington@soillab.org',
  country: 'IT',
  organisation: 'Soil Lab SL',
  organisationWebsite: 'https://soillab.org/',
  message: 'Comparing soil acidity projections with field measurements.',
  createdAt: '2026-11-17T13:09:21.000Z',
  datasetSlug: 'ds-a',
  datasetName: 'Downforce Technologies Limited',
  status: 'pending',
  reason: null,
  isApprovable: true,
  isDatasetArchived: false,
};

const renderReview = (overrides: Partial<AccessRequestRow> = {}) =>
  render(
    <MemoryRouter>
      <AccessRequestReview row={{ ...row, ...overrides }} />
    </MemoryRouter>,
  );

const typeMessage = (text: string) => fireEvent.change(screen.getByTestId('sh-ui-textareafield'), { target: { value: text } });

describe('AccessRequestReview', () => {
  beforeEach(() => {
    (useAccessRequestDecision as jest.Mock).mockReturnValue({ decide });
    (useNotifications as jest.Mock).mockReturnValue({ showNotification });
    decide.mockResolvedValue({});
    writeText.mockResolvedValue(undefined);
    Object.assign(navigator, { clipboard: { writeText } });
  });

  afterEach(() => {
    jest.clearAllMocks();
  });

  it('shows who asked, from where and why', () => {
    renderReview();

    expect(screen.getByRole('heading', { name: 'Matthew Honington' })).toBeInTheDocument();
    expect(screen.getByText('matthew.honington@soillab.org')).toBeInTheDocument();
    expect(screen.getByText('Italy')).toBeInTheDocument();
    expect(screen.getByText('Comparing soil acidity projections with field measurements.')).toBeInTheDocument();
    expect(useAccessRequestDecision).toHaveBeenCalledWith('request-1');
  });

  it("links the organisation to its website, in a new tab, and doesn't link a non-web address", () => {
    const { unmount } = renderReview();

    const link = screen.getByRole('link', { name: 'Soil Lab SL' });
    expect(link).toHaveAttribute('href', 'https://soillab.org/');
    expect(link).toHaveAttribute('target', '_blank');
    expect(link).toHaveAttribute('rel', 'noopener noreferrer');
    unmount();

    renderReview({ organisationWebsite: 'javascript:alert(1)' });
    expect(screen.queryByRole('link', { name: 'Soil Lab SL' })).not.toBeInTheDocument();
    expect(screen.getByText('Soil Lab SL')).toBeInTheDocument();
  });

  it('shows a dash for what a request made before the form asked for it lacks', () => {
    renderReview({ country: null, organisation: null, organisationWebsite: null, message: null });

    expect(screen.getAllByText('—')).toHaveLength(3);
  });

  it("links to the Dataset's settings page, where its access list is", () => {
    renderReview();

    expect(screen.getByRole('link', { name: 'dataset settings page' })).toHaveAttribute('href', '/admin/datasets/edit/ds-a/settings');
    expect(screen.getByText(/You can always manage who can access this dataset/)).toBeInTheDocument();
  });

  it.each(['pending', 'approved'] as const)(
    "doesn't link a deleted Dataset's settings page, which can't load it, on a %s request",
    status => {
      renderReview({ status, isApprovable: false, isDatasetArchived: true });

      expect(screen.queryByRole('link', { name: 'dataset settings page' })).not.toBeInTheDocument();
      expect(screen.getByText('This dataset was deleted, so it has no access list to manage.')).toBeInTheDocument();
    },
  );

  describe('a pending request', () => {
    it('accepts it with the message, and says so', async () => {
      renderReview();

      typeMessage('Cite the dataset.');
      fireEvent.click(screen.getByTestId('sh-access-request-accept'));

      await waitFor(() =>
        expect(showNotification).toHaveBeenCalledWith(
          expect.objectContaining({
            type: 'success',
            title: 'Access accepted',
            message: 'Matthew Honington can now access Downforce Technologies Limited',
          }),
        ),
      );
      expect(decide).toHaveBeenCalledWith({ datasetSlug: 'ds-a', approve: true, reason: 'Cite the dataset.' });
    });

    it('declines it, and says so', async () => {
      renderReview();

      fireEvent.click(screen.getByTestId('sh-access-request-decline'));

      await waitFor(() =>
        expect(showNotification).toHaveBeenCalledWith(
          expect.objectContaining({
            type: 'success',
            title: 'Access declined',
            message: "Matthew Honington's request for Downforce Technologies Limited was declined",
          }),
        ),
      );
      expect(decide).toHaveBeenCalledWith({ datasetSlug: 'ds-a', approve: false, reason: '' });
    });

    it("says why the backend refused the decision, e.g. another admin's decision came first", async () => {
      decide.mockRejectedValue({ status: 409, message: "'Downforce Technologies Limited' was already decided" });
      renderReview();

      fireEvent.click(screen.getByTestId('sh-access-request-decline'));

      await waitFor(() =>
        expect(showNotification).toHaveBeenCalledWith(
          expect.objectContaining({
            type: 'error',
            title: 'Decision not saved',
            message: "'Downforce Technologies Limited' was already decided",
          }),
        ),
      );
      expect(showNotification).toHaveBeenCalledTimes(1);
    });

    it.each([
      ['no connection', new TypeError('Failed to fetch')],
      ['a 401', { status: 401, message: 'Authorization header required' }],
    ])('says the decision was not saved, in its own words, for %s', async (_, error) => {
      decide.mockRejectedValue(error);
      renderReview();

      fireEvent.click(screen.getByTestId('sh-access-request-accept'));

      await waitFor(() =>
        expect(showNotification).toHaveBeenCalledWith(
          expect.objectContaining({ type: 'error', message: "The decision couldn't be saved. Try again." }),
        ),
      );
    });

    // As the api-client makes them: a proxy's HTML page has no message, and the backend's 500 sends
    // the database's own words
    it.each([
      ['a 502 from the proxy', { status: 502, body: '<html><body>502 Bad Gateway</body></html>' }],
      ['a 500', { status: 500, body: JSON.stringify({ detail: 'column "reason" of relation "access_request_items" does not exist' }) }],
    ])('says the decision was not saved, in its own words, for %s', async (_, { status, body }) => {
      const response = {
        status,
        statusText: '',
        json: () => Promise.resolve().then(() => JSON.parse(body)),
        headers: { get: () => null },
      } as unknown as Response;
      decide.mockRejectedValue(await handleError(response));
      renderReview();

      fireEvent.click(screen.getByTestId('sh-access-request-accept'));

      await waitFor(() =>
        expect(showNotification).toHaveBeenCalledWith(
          expect.objectContaining({ type: 'error', message: "The decision couldn't be saved. Try again." }),
        ),
      );
    });

    it('takes a message of up to 180 characters', () => {
      renderReview();

      expect(screen.getByTestId('sh-ui-textareafield')).toHaveAttribute('maxLength', '180');
      typeMessage('Cite it.');
      expect(screen.getByTestId('sh-ui-textarea-counter')).toHaveTextContent('172 symbols left');
    });

    it("can't be decided again while a decision is saved and the list read again", () => {
      decide.mockReturnValue(new Promise(() => {}));
      renderReview();

      fireEvent.click(screen.getByTestId('sh-access-request-accept'));

      expect(screen.getByTestId('sh-access-request-accept')).toBeDisabled();
      expect(screen.getByTestId('sh-access-request-decline')).toBeDisabled();
      expect(screen.getByTestId('sh-ui-textareafield')).toBeDisabled();
    });

    it('can be decided again after a refusal', async () => {
      decide.mockRejectedValue({ status: 500, message: 'Something broke' });
      renderReview();

      fireEvent.click(screen.getByTestId('sh-access-request-accept'));

      await waitFor(() => expect(screen.getByTestId('sh-access-request-accept')).toBeEnabled());
      expect(screen.getByTestId('sh-access-request-decline')).toBeEnabled();
    });

    // The list read after the decision failed, or came back from before it
    it('can be decided again when the row still shows pending after a saved decision', async () => {
      renderReview();

      fireEvent.click(screen.getByTestId('sh-access-request-accept'));

      await waitFor(() => expect(showNotification).toHaveBeenCalledWith(expect.objectContaining({ type: 'success' })));
      expect(screen.getByTestId('sh-access-request-accept')).toBeEnabled();
      expect(screen.getByTestId('sh-access-request-decline')).toBeEnabled();
      expect(screen.getByTestId('sh-ui-textareafield')).toBeEnabled();
    });

    // A toast whose id is already shown is dropped, so each row's toasts have their own
    it('gives its toasts an id of their own, so deciding another row right after still says so', async () => {
      renderReview();
      fireEvent.click(screen.getByTestId('sh-access-request-accept'));
      await waitFor(() =>
        expect(showNotification).toHaveBeenCalledWith(expect.objectContaining({ id: 'access-request-decided-request-1/ds-a' })),
      );

      decide.mockRejectedValue({ status: 409, message: 'Already decided' });
      renderReview({ id: 'request-2/ds-b' });
      fireEvent.click(screen.getAllByTestId('sh-access-request-decline')[1]);
      await waitFor(() =>
        expect(showNotification).toHaveBeenCalledWith(expect.objectContaining({ id: 'access-request-decision-failed-request-2/ds-b' })),
      );
    });

    it('can only be declined when its Dataset is no longer private and published', () => {
      renderReview({ isApprovable: false });

      expect(
        screen.getByText('This dataset is no longer private and published, so this request can only be declined.'),
      ).toBeInTheDocument();
      expect(screen.getByTestId('sh-access-request-accept')).toBeDisabled();
      expect(screen.getByTestId('sh-access-request-decline')).toBeEnabled();
    });
  });

  it.each(['approved', 'denied'] as const)("shows an %s request's message to the requester, and no decision to make", status => {
    renderReview({ status, reason: 'Cite the dataset.' });

    expect(screen.getByText('Message to the user')).toBeInTheDocument();
    expect(screen.getByText('Cite the dataset.')).toBeInTheDocument();
    expect(screen.getByText(/To give or revoke access to this dataset/)).toBeInTheDocument();
    expect(screen.queryByTestId('sh-ui-textareafield')).not.toBeInTheDocument();
    expect(screen.queryByTestId('sh-access-request-accept')).not.toBeInTheDocument();
    expect(screen.queryByTestId('sh-access-request-decline')).not.toBeInTheDocument();
  });

  it('shows no message to the requester when the admin wrote none', () => {
    renderReview({ status: 'approved', reason: null });

    expect(screen.queryByText('Message to the user')).not.toBeInTheDocument();
  });

  it('says a withdrawn request was withdrawn, with no decision to make', () => {
    renderReview({ status: 'withdrawn' });

    expect(screen.getByText('The user withdrew this request.')).toBeInTheDocument();
    expect(screen.queryByTestId('sh-access-request-accept')).not.toBeInTheDocument();
  });

  it("copies the requester's details as plain text, for the data owner", async () => {
    renderReview();

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: "Copy the requester's details" }));
    });

    expect(writeText).toHaveBeenCalledWith(
      [
        'Name: Matthew Honington',
        'Email: matthew.honington@soillab.org',
        'Country: Italy',
        'Organisation: Soil Lab SL',
        'Organisation website: https://soillab.org/',
        'Dataset: Downforce Technologies Limited',
        'Intended use: Comparing soil acidity projections with field measurements.',
      ].join('\n'),
    );
    expect(showNotification).toHaveBeenCalledWith(expect.objectContaining({ type: 'success', title: 'Details copied' }));
  });

  it('leaves out of the copy what the request lacks', async () => {
    renderReview({ country: null, organisation: null, organisationWebsite: null, message: null });

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: "Copy the requester's details" }));
    });

    expect(writeText).toHaveBeenCalledWith(
      'Name: Matthew Honington\nEmail: matthew.honington@soillab.org\nDataset: Downforce Technologies Limited',
    );
  });

  it("says when the browser didn't let the details be copied", async () => {
    writeText.mockRejectedValue(new Error('Not allowed'));
    renderReview();

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: "Copy the requester's details" }));
    });

    expect(showNotification).toHaveBeenCalledWith(expect.objectContaining({ type: 'error', title: "Couldn't copy the details" }));
  });
});
