import { act, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { AccessRequestsTable } from 'components/AdminPortal/AccessRequestsTable/AccessRequestsTable';
import type { AccessRequestRow } from 'hooks/useAdminAccessRequests';

// The real table and review panel: a row's panel is removed when the row is closed, and the
// internal comments a failed save left must not go with it
const saveNotes = jest.fn();
const showNotification = jest.fn();
jest.mock('hooks/useAccessRequestDecision', () => ({ useAccessRequestDecision: () => ({ decide: jest.fn() }) }));
jest.mock('hooks/useUserRequestAdminNotes', () => ({ useUserRequestAdminNotes: () => ({ saveNotes }) }));
jest.mock('hooks/useNotifications', () => ({ __esModule: true, default: () => ({ showNotification }) }));

const row = (overrides: Partial<AccessRequestRow> = {}): AccessRequestRow => ({
  id: 'request-1/ds-a',
  requestId: 'request-1',
  requesterName: 'Anna',
  email: 'anna@example.com',
  country: 'IT',
  organisation: 'Soil Lab',
  organisationWebsite: null,
  message: 'A soil project',
  createdAt: '2026-11-17T13:09:21.000Z',
  datasetSlug: 'ds-a',
  datasetName: 'Dataset a',
  status: 'denied',
  reason: null,
  adminNotes: null,
  isApprovable: true,
  isDatasetArchived: false,
  ...overrides,
});

const table = (rows: AccessRequestRow[]) => (
  <MemoryRouter>
    <AccessRequestsTable rows={rows} isFiltered={false} />
  </MemoryRouter>
);

const reviewButton = () => screen.getByTestId('sh-access-request-review-toggle');
const notesBox = () => screen.getByRole('textbox', { name: /Internal comments for the admin\/s/ });
const notesStatus = () => screen.getByTestId('sh-access-request-notes-status');
const typeNotes = (text: string) => fireEvent.change(notesBox(), { target: { value: text } });
const leaveNotes = async () => {
  await act(async () => {
    fireEvent.blur(notesBox());
  });
};
// Closing it with Review doesn't leave the box: after a failed save it isn't focused any more
const closeAndOpen = () => {
  fireEvent.click(reviewButton());
  expect(screen.queryByRole('textbox')).not.toBeInTheDocument();
  fireEvent.click(reviewButton());
};

describe("AccessRequestsTable, a row's unsaved internal comments", () => {
  afterEach(() => {
    jest.clearAllMocks();
  });

  it('are shown again when the row is opened again after a failed save, and saved on leaving the box', async () => {
    saveNotes.mockRejectedValueOnce({ status: 500 });
    render(table([row()]));

    fireEvent.click(reviewButton());
    typeNotes('Owner says yes, see link');
    await leaveNotes();
    expect(notesStatus()).toHaveTextContent('Not saved.');

    closeAndOpen();
    expect(notesBox()).toHaveValue('Owner says yes, see link');
    expect(notesStatus()).toHaveTextContent('Not saved.');

    saveNotes.mockResolvedValueOnce({});
    await leaveNotes();
    expect(saveNotes).toHaveBeenLastCalledWith('Owner says yes, see link');
    expect(notesStatus()).toHaveTextContent('Saved.');
    expect(showNotification).not.toHaveBeenCalled();
  });

  it('are forgotten once they are saved', async () => {
    saveNotes.mockRejectedValueOnce({ status: 500 });
    const { rerender } = render(table([row()]));

    fireEvent.click(reviewButton());
    typeNotes('Ask the owner.');
    await leaveNotes();
    saveNotes.mockResolvedValueOnce({});
    typeNotes('Asked the owner.');
    await leaveNotes();
    // The list read again after the save
    rerender(table([row({ adminNotes: 'Asked the owner.' })]));

    closeAndOpen();
    expect(notesBox()).toHaveValue('Asked the owner.');
    expect(notesStatus()).toBeEmptyDOMElement();
  });

  it('are forgotten when the admin puts back the saved ones', async () => {
    saveNotes.mockRejectedValueOnce({ status: 500 });
    render(table([row({ adminNotes: 'Saved' })]));

    fireEvent.click(reviewButton());
    typeNotes('Changed');
    await leaveNotes();
    closeAndOpen();
    expect(notesBox()).toHaveValue('Changed');

    typeNotes('Saved');
    await leaveNotes();
    expect(saveNotes).toHaveBeenCalledTimes(1);

    closeAndOpen();
    expect(notesBox()).toHaveValue('Saved');
  });

  it("are the row's own: the request's row for another Dataset doesn't show them", async () => {
    saveNotes.mockRejectedValueOnce({ status: 500 });
    render(table([row(), row({ id: 'request-1/ds-b', datasetSlug: 'ds-b', datasetName: 'Dataset b' })]));

    const [first, second] = screen.getAllByTestId('sh-access-request-review-toggle');
    fireEvent.click(first);
    typeNotes('Only on Dataset a');
    await leaveNotes();
    fireEvent.click(first);
    fireEvent.click(second);

    expect(notesBox()).toHaveValue('');
  });
});
