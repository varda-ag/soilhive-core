import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { ReactElement } from 'react';
import { MemoryRouter } from 'react-router';
import { AccessRequestReview } from 'components/AdminPortal/AccessRequestsTable/AccessRequestReview/AccessRequestReview';
import { ADMIN_NOTES_SAVE_DELAY_MS } from 'components/AdminPortal/UserRequestAdminNotes/UserRequestAdminNotes';
import type { AccessRequestRow } from 'hooks/useAdminAccessRequests';
import { useAccessRequestDecision } from 'hooks/useAccessRequestDecision';
import useNotifications from 'hooks/useNotifications';
import { useUserRequestAdminNotes } from 'hooks/useUserRequestAdminNotes';
import { TextArea } from 'components/UI';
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
jest.mock('hooks/useUserRequestAdminNotes', () => ({ useUserRequestAdminNotes: jest.fn() }));
jest.mock('hooks/useNotifications', () => ({ __esModule: true, default: jest.fn() }));
// The real TextArea, watched for the label tooltip it gets: the test's SVG icons drop its attributes
jest.mock('components/UI', () => {
  const actual = jest.requireActual('components/UI');
  return { ...actual, TextArea: jest.fn(actual.TextArea) };
});

const decide = jest.fn();
const saveNotes = jest.fn();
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
  adminNotes: null,
  isApprovable: true,
  isDatasetArchived: false,
};

const renderReview = (overrides: Partial<AccessRequestRow> = {}) =>
  render(
    <MemoryRouter>
      <AccessRequestReview row={{ ...row, ...overrides }} />
    </MemoryRouter>,
  );

const messageBox = () => screen.getByRole('textbox', { name: /Optional message to the user/ });
const notesBox = () => screen.getByRole('textbox', { name: /Internal comments for the admin\/s/ });
const typeMessage = (text: string) => fireEvent.change(messageBox(), { target: { value: text } });
const typeNotes = (text: string) => fireEvent.change(notesBox(), { target: { value: text } });
// The line under the box that says how the last save went
const notesStatus = () => screen.getByTestId('sh-user-request-notes-status');
const SAVING = 'Saving…';
const SAVED = 'Saved. Only admins can read them.';
const NOT_SAVED = 'Not saved. Click in the box and out of it to try again.';
// Leaving the box saves the notes
const leaveNotes = async () => {
  await act(async () => {
    fireEvent.blur(notesBox());
  });
};

// Answers a save that a test holds back
let answer = () => {};

describe('AccessRequestReview', () => {
  beforeEach(() => {
    (useAccessRequestDecision as jest.Mock).mockReturnValue({ decide });
    (useUserRequestAdminNotes as jest.Mock).mockReturnValue({ saveNotes });
    saveNotes.mockResolvedValue({});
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
    expect(useUserRequestAdminNotes).toHaveBeenCalledWith('request-1', ['access-requests', 'admin']);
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

      expect(messageBox()).toHaveAttribute('maxLength', '180');
      typeMessage('Cite it.');
      expect(screen.getByText('172 symbols left')).toBeInTheDocument();
    });

    it('says, on an info icon by the message box, that the requester reads the message on their profile page', () => {
      renderReview();

      expect(TextArea).toHaveBeenCalledWith(
        expect.objectContaining({
          name: 'message',
          label: 'Optional message to the user',
          labelTooltip: 'This comment will be read by the user in the profile page',
          labelTooltipPlace: 'right',
        }),
        undefined,
      );
    });

    it("can't be decided again while a decision is saved and the list read again", () => {
      decide.mockReturnValue(new Promise(() => {}));
      renderReview();

      fireEvent.click(screen.getByTestId('sh-access-request-accept'));

      expect(screen.getByTestId('sh-access-request-accept')).toBeDisabled();
      expect(screen.getByTestId('sh-access-request-decline')).toBeDisabled();
      expect(messageBox()).toBeDisabled();
      expect(notesBox()).toBeEnabled();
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
      expect(messageBox()).toBeEnabled();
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
    expect(screen.queryByRole('textbox', { name: /Optional message to the user/ })).not.toBeInTheDocument();
    expect(screen.queryByTestId('sh-access-request-accept')).not.toBeInTheDocument();
    expect(screen.queryByTestId('sh-access-request-decline')).not.toBeInTheDocument();
  });

  it("says, on an info icon by a decided request's message, that the requester reads it on their profile page", () => {
    renderReview({ status: 'denied', reason: 'Cite the dataset.' });

    const label = screen.getByText('Message to the user');
    expect(within(label).getByTestId('sh-access-request-sent-message-info')).toHaveAttribute(
      'data-tooltip-content',
      'This comment will be read by the user in the profile page',
    );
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

  it('says, on hovering the copy button, what it copies and what for', () => {
    renderReview();

    const copyButton = screen.getByRole('button', { name: "Copy the requester's details" });
    expect(copyButton).toHaveAttribute(
      'data-tooltip-content',
      'You can copy the user info from the request access form to send it to the data owner in plain text.',
    );
    // Not the browser's own tooltip as well
    expect(copyButton).not.toHaveAttribute('title');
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

  describe("the admins' internal comments", () => {
    it.each(['pending', 'approved', 'denied', 'withdrawn'] as const)('shows them on a %s request', status => {
      renderReview({ status, adminNotes: 'Owner asked for the project plan' });

      expect(notesBox()).toHaveValue('Owner asked for the project plan');
      expect(notesBox()).toHaveAttribute('placeholder', 'e.g. “source of data found at link...”');
      expect(notesBox()).toBeEnabled();
    });

    it('come before the message to the user, as in the design', () => {
      renderReview();

      expect(notesBox().compareDocumentPosition(messageBox()) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    });

    it('take up to 180 characters', () => {
      renderReview();

      expect(notesBox()).toHaveAttribute('maxLength', '180');
      typeNotes('Ask the owner.');
      expect(screen.getByText('166 symbols left')).toBeInTheDocument();
    });

    it('are saved, trimmed, when the admin leaves the box, and a green line under it says so', async () => {
      renderReview();

      expect(notesStatus()).toBeEmptyDOMElement();
      typeNotes('  Source of data found at the owner’s site  ');
      await leaveNotes();

      expect(saveNotes).toHaveBeenCalledWith('Source of data found at the owner’s site');
      expect(notesStatus()).toHaveTextContent(SAVED);
      expect(within(notesStatus()).getByTestId('sh-form-message-icon-success')).toBeInTheDocument();
      // Not in a toast, which got in the way after every pause in writing
      expect(showNotification).not.toHaveBeenCalled();
      expect(decide).not.toHaveBeenCalled();
    });

    it('keep the line while the admin writes more, until the next save says how it went', async () => {
      saveNotes.mockResolvedValueOnce({}).mockRejectedValueOnce({ status: 500 });
      renderReview();

      typeNotes('Ask the owner.');
      await leaveNotes();
      typeNotes('Ask the owner for the plan.');
      expect(notesStatus()).toHaveTextContent(SAVED);

      await leaveNotes();
      expect(notesStatus()).toHaveTextContent(NOT_SAVED);
      expect(notesStatus()).not.toHaveTextContent(SAVED);
    });

    it("aren't saved again when the admin leaves the box without changing them", async () => {
      renderReview({ adminNotes: 'Ask the owner.' });

      await leaveNotes();
      typeNotes('Ask the owner.  ');
      await leaveNotes();
      expect(saveNotes).not.toHaveBeenCalled();

      typeNotes('Asked the owner.');
      await leaveNotes();
      await leaveNotes();
      expect(saveNotes).toHaveBeenCalledTimes(1);
    });

    it('are cleared when the admin empties the box', async () => {
      renderReview({ adminNotes: 'Ask the owner.' });

      typeNotes('   ');
      await leaveNotes();

      expect(saveNotes).toHaveBeenCalledWith('');
    });

    it("say in a red line under the box when they couldn't be saved, keep what was typed, and are saved on leaving the box again", async () => {
      saveNotes.mockRejectedValueOnce({ status: 500, message: 'Something broke' });
      renderReview();

      typeNotes('Ask the owner.');
      await leaveNotes();

      expect(notesStatus()).toHaveTextContent(NOT_SAVED);
      expect(within(notesStatus()).getByTestId('sh-form-message-icon-error')).toBeInTheDocument();
      expect(showNotification).not.toHaveBeenCalled();
      expect(notesBox()).toHaveValue('Ask the owner.');

      await leaveNotes();
      expect(saveNotes).toHaveBeenCalledTimes(2);
      expect(notesStatus()).toHaveTextContent(SAVED);
    });

    it.each([
      ['saved', () => saveNotes.mockImplementationOnce(() => new Promise(resolve => (answer = () => resolve({})))), SAVED],
      [
        'not saved',
        () => saveNotes.mockImplementationOnce(() => new Promise((_, reject) => (answer = () => reject({ status: 500 })))),
        NOT_SAVED,
      ],
    ])('say "Saving…" while the save is under way, then that they were %s', async (_, answerLater, outcome) => {
      answerLater();
      renderReview();

      typeNotes('Ask the owner.');
      await leaveNotes();
      expect(notesStatus()).toHaveTextContent(SAVING);
      expect(within(notesStatus()).getByTestId('sh-form-message-icon-pending')).toBeInTheDocument();

      await act(async () => answer());
      expect(notesStatus()).toHaveTextContent(outcome);
      expect(notesStatus()).not.toHaveTextContent(SAVING);
    });

    it("drop the red line when the admin puts back the saved ones, as there's nothing left to save", async () => {
      saveNotes.mockRejectedValueOnce({ status: 500 });
      renderReview({ adminNotes: 'Saved' });

      typeNotes('Changed');
      await leaveNotes();
      expect(notesStatus()).toHaveTextContent(NOT_SAVED);

      typeNotes('Saved');
      await leaveNotes();
      expect(saveNotes).toHaveBeenCalledTimes(1);
      expect(notesStatus()).toBeEmptyDOMElement();
    });

    // By another admin, or on the request's row for another Dataset
    it('show the ones saved somewhere else, unless the admin changed them here and has not saved them', () => {
      const { rerender } = renderReview({ adminNotes: 'First' });
      const rerenderWith = (adminNotes: string | null) =>
        rerender(
          <MemoryRouter>
            <AccessRequestReview row={{ ...row, adminNotes }} />
          </MemoryRouter>,
        );

      rerenderWith('Second');
      expect(notesBox()).toHaveValue('Second');

      typeNotes('Mine, not saved yet');
      rerenderWith('Third');
      expect(notesBox()).toHaveValue('Mine, not saved yet');
    });

    it('show the ones saved here once the list is read again', async () => {
      const { rerender } = renderReview({ adminNotes: null });

      typeNotes('Ask the owner.');
      await leaveNotes();
      rerender(
        <MemoryRouter>
          <AccessRequestReview row={{ ...row, adminNotes: 'Ask the owner.' }} />
        </MemoryRouter>,
      );

      expect(notesBox()).toHaveValue('Ask the owner.');
      await leaveNotes();
      expect(saveNotes).toHaveBeenCalledTimes(1);
    });

    // The admin may never leave the box (SP-6014)
    describe('while the admin is still in the box', () => {
      // Lets the timer and the save after it run
      const wait = async (ms: number) => {
        await act(async () => {
          jest.advanceTimersByTime(ms);
        });
      };
      const rerenderWith = (rerender: (ui: ReactElement) => void, adminNotes: string | null) =>
        rerender(
          <MemoryRouter>
            <AccessRequestReview row={{ ...row, adminNotes }} />
          </MemoryRouter>,
        );

      beforeEach(() => {
        jest.useFakeTimers();
      });

      afterEach(() => {
        jest.useRealTimers();
      });

      it('are saved once the admin stops writing for a second, and not while they write', async () => {
        renderReview();

        typeNotes('Ask');
        await wait(ADMIN_NOTES_SAVE_DELAY_MS - 1);
        typeNotes('Ask the owner.');
        await wait(ADMIN_NOTES_SAVE_DELAY_MS - 1);
        expect(saveNotes).not.toHaveBeenCalled();

        await wait(1);
        expect(saveNotes).toHaveBeenCalledTimes(1);
        expect(saveNotes).toHaveBeenCalledWith('Ask the owner.');
        expect(notesStatus()).toHaveTextContent(SAVED);
        expect(showNotification).not.toHaveBeenCalled();
      });

      it('are saved once when the admin leaves the box before stopping', async () => {
        renderReview();

        typeNotes('Ask the owner.');
        await leaveNotes();
        await wait(ADMIN_NOTES_SAVE_DELAY_MS);

        expect(saveNotes).toHaveBeenCalledTimes(1);
      });

      it('save nothing when the row is only opened', async () => {
        render(
          <MemoryRouter>
            <AccessRequestReview row={{ ...row, adminNotes: 'Saved' }} unsavedNotes="Not saved yet" />
          </MemoryRouter>,
        );

        await wait(ADMIN_NOTES_SAVE_DELAY_MS * 3);
        expect(saveNotes).not.toHaveBeenCalled();
      });

      it('are saved one at a time, so the latest reach the backend last', async () => {
        let answerFirst = () => {};
        let answerSecond = () => {};
        saveNotes
          .mockImplementationOnce(() => new Promise<void>(resolve => (answerFirst = resolve)))
          .mockImplementationOnce(() => new Promise<void>(resolve => (answerSecond = resolve)));
        renderReview();

        typeNotes('Ask the owner.');
        await wait(ADMIN_NOTES_SAVE_DELAY_MS);
        typeNotes('Ask the owner for the plan.');
        await wait(ADMIN_NOTES_SAVE_DELAY_MS);
        await leaveNotes();
        expect(saveNotes).toHaveBeenCalledTimes(1);

        await act(async () => answerFirst());
        expect(saveNotes).toHaveBeenCalledTimes(2);
        expect(saveNotes).toHaveBeenLastCalledWith('Ask the owner for the plan.');
        // Only the latest say how it went: the ones before them are replaced anyway
        expect(notesStatus()).toHaveTextContent(SAVING);

        await act(async () => answerSecond());
        expect(notesStatus()).toHaveTextContent(SAVED);
      });

      it("aren't sent over and over when the save fails, and leaving the box tries again", async () => {
        saveNotes.mockRejectedValueOnce({ status: 503 });
        renderReview();

        typeNotes('Ask the owner.');
        await wait(ADMIN_NOTES_SAVE_DELAY_MS);
        expect(notesStatus()).toHaveTextContent(NOT_SAVED);
        await wait(ADMIN_NOTES_SAVE_DELAY_MS * 5);
        expect(saveNotes).toHaveBeenCalledTimes(1);

        await leaveNotes();
        expect(saveNotes).toHaveBeenCalledTimes(2);
        expect(notesStatus()).toHaveTextContent(SAVED);
      });

      it('keep the space the admin just typed when the list is read again after the save', async () => {
        const { rerender } = renderReview();

        typeNotes('Ask the ');
        await wait(ADMIN_NOTES_SAVE_DELAY_MS);
        expect(saveNotes).toHaveBeenCalledWith('Ask the');
        rerenderWith(rerender, 'Ask the');

        expect(notesBox()).toHaveValue('Ask the ');
      });
    });

    // The table keeps them while the row is closed, as closing it removes this panel
    describe('that a save failed on', () => {
      const onUnsavedNotesChange = jest.fn();
      const renderWithUnsaved = (unsavedNotes?: string, adminNotes: string | null = 'Saved') =>
        render(
          <MemoryRouter>
            <AccessRequestReview row={{ ...row, adminNotes }} unsavedNotes={unsavedNotes} onUnsavedNotesChange={onUnsavedNotesChange} />
          </MemoryRouter>,
        );

      it('are told to the table as typed', async () => {
        saveNotes.mockRejectedValueOnce({ status: 500 });
        renderWithUnsaved();

        typeNotes('  Not saved yet ');
        await leaveNotes();

        expect(onUnsavedNotesChange).toHaveBeenCalledWith('request-1/ds-a', '  Not saved yet ');
      });

      it('are shown in place of the saved ones, with the red line, and saved on leaving the box', async () => {
        renderWithUnsaved('Not saved yet');

        expect(notesBox()).toHaveValue('Not saved yet');
        expect(notesStatus()).toHaveTextContent(NOT_SAVED);
        await leaveNotes();
        expect(saveNotes).toHaveBeenCalledWith('Not saved yet');
        expect(onUnsavedNotesChange).toHaveBeenLastCalledWith('request-1/ds-a', null);
        expect(notesStatus()).toHaveTextContent(SAVED);
      });

      it('show the red line even when the admin had emptied the box', () => {
        renderWithUnsaved('');

        expect(notesBox()).toHaveValue('');
        expect(notesStatus()).toHaveTextContent(NOT_SAVED);
      });

      it('are dropped when the admin puts back the saved ones', async () => {
        renderWithUnsaved('Not saved yet');

        typeNotes('Saved');
        await leaveNotes();

        expect(saveNotes).not.toHaveBeenCalled();
        expect(onUnsavedNotesChange).toHaveBeenCalledWith('request-1/ds-a', null);
        expect(notesStatus()).toBeEmptyDOMElement();
      });
    });
  });
});
