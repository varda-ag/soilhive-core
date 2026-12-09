import { act, fireEvent, render, screen } from '@testing-library/react';
import { MoreDataRequests } from '../../../src/pages/AdminPortal/UserRequests/MoreDataRequests/MoreDataRequests';
import { useAdminMoreDataRequests, type MoreDataRequestRow } from 'hooks/useAdminMoreDataRequests';
import useTheme from 'hooks/useTheme';

jest.mock('hooks/useAdminMoreDataRequests', () => ({ useAdminMoreDataRequests: jest.fn() }));
jest.mock('hooks/useTheme', () => ({ __esModule: true, default: jest.fn() }));

// Each option a button, which selects only that one
jest.mock('primereact/multiselect', () => ({
  MultiSelect: ({ onChange, options, placeholder }: any) => (
    <div data-testid={`multiselect-${placeholder}`}>
      {options.map((option: { label: string; value: string }) => (
        <button key={option.value} onClick={() => onChange({ value: [option.value] })}>
          {option.label}
        </button>
      ))}
    </div>
  ),
}));

jest.mock('components/AdminPortal/MoreDataRequestsTable/MoreDataRequestsTable', () => ({
  MoreDataRequestsTable: ({ rows, isFiltered }: { rows: MoreDataRequestRow[]; isFiltered: boolean }) => (
    <ul data-testid="more-data-requests-table" data-filtered={isFiltered}>
      {rows.map(row => (
        <li key={row.id}>{row.id}</li>
      ))}
    </ul>
  ),
}));

const row = (id: string, overrides: Partial<MoreDataRequestRow> = {}): MoreDataRequestRow => ({
  id,
  requesterName: 'Someone',
  email: 'someone@example.com',
  locationName: 'My polygon',
  mapLinkSearch: null,
  requestedData: 'pH',
  message: null,
  createdAt: '2026-11-17T13:09:21.000Z',
  status: 'pending',
  reason: null,
  adminNotes: null,
  ...overrides,
});

const rows = [
  row('r1', { requesterName: 'Matthew Honington', email: 'matthew@soillab.org' }),
  row('r2', { requesterName: 'Gabriella Vargas', email: 'gabriella@org.com', status: 'finished' }),
  row('r3', { requesterName: 'Don Pimpon', email: 'don@soillab.org', status: 'withdrawn' }),
];

const saveMoreDataRequestsEnabled = jest.fn();
const mockTheme = (moreData?: boolean) =>
  (useTheme as jest.Mock).mockReturnValue({
    themeConfig: { userRequests: moreData === undefined ? undefined : { moreData } },
    saveMoreDataRequestsEnabled,
  });

const toggle = () => screen.getByRole('checkbox', { name: 'Allow user requests for additional soil data' });
const shownRows = () => Array.from(screen.getByTestId('more-data-requests-table').querySelectorAll('li')).map(li => li.textContent);

describe('MoreDataRequests', () => {
  beforeEach(() => {
    mockTheme(false);
    (useAdminMoreDataRequests as jest.Mock).mockReturnValue({ rows, isLoading: false, isError: false });
    saveMoreDataRequestsEnabled.mockResolvedValue(undefined);
  });

  afterEach(() => {
    jest.clearAllMocks();
  });

  it('shows the toggle off unless the theme config turns requests on', () => {
    mockTheme(undefined);
    const { unmount } = render(<MoreDataRequests />);
    expect(toggle()).not.toBeChecked();
    unmount();

    mockTheme(true);
    render(<MoreDataRequests />);
    expect(toggle()).toBeChecked();
  });

  it('saves the toggle as soon as it is flipped, and takes no second flip meanwhile', async () => {
    let answer = () => {};
    saveMoreDataRequestsEnabled.mockReturnValue(new Promise<void>(resolve => (answer = resolve)));
    render(<MoreDataRequests />);

    fireEvent.click(toggle());

    expect(saveMoreDataRequestsEnabled).toHaveBeenCalledWith(true);
    expect(toggle()).toBeChecked();
    expect(toggle()).toBeDisabled();

    mockTheme(true);
    await act(async () => answer());
    expect(toggle()).toBeChecked();
    expect(toggle()).toBeEnabled();
  });

  it('puts the toggle back when the save fails', async () => {
    saveMoreDataRequestsEnabled.mockRejectedValue(new Error('Forbidden'));
    render(<MoreDataRequests />);

    await act(async () => fireEvent.click(toggle()));

    expect(toggle()).not.toBeChecked();
    expect(toggle()).toBeEnabled();
  });

  it('shows the requests with requests turned off, as pending ones can still be closed', () => {
    render(<MoreDataRequests />);

    expect(screen.getByRole('heading', { name: 'Requests from users for additional soil data' })).toBeInTheDocument();
    expect(shownRows()).toEqual(['r1', 'r2', 'r3']);
    expect(screen.getByTestId('more-data-requests-table')).toHaveAttribute('data-filtered', 'false');
  });

  it("searches the requesters' names and emails", () => {
    render(<MoreDataRequests />);
    const search = screen.getByPlaceholderText('Search by name or email');

    fireEvent.change(search, { target: { value: 'gabriella' } });
    expect(shownRows()).toEqual(['r2']);
    expect(screen.getByTestId('more-data-requests-table')).toHaveAttribute('data-filtered', 'true');

    fireEvent.change(search, { target: { value: 'SOILLAB.ORG' } });
    expect(shownRows()).toEqual(['r1', 'r3']);
  });

  it('filters by status, from pending, closed and withdrawn', () => {
    render(<MoreDataRequests />);
    const statusFilter = screen.getByTestId('multiselect-All statuses');

    expect(Array.from(statusFilter.querySelectorAll('button')).map(button => button.textContent)).toEqual([
      'Pending',
      'Closed',
      'Withdrawn',
    ]);

    fireEvent.click(screen.getByRole('button', { name: 'Closed' }));
    expect(shownRows()).toEqual(['r2']);
  });

  it("says the requests couldn't be read, keeping the toggle", () => {
    (useAdminMoreDataRequests as jest.Mock).mockReturnValue({ rows: [], isLoading: false, isError: true });

    render(<MoreDataRequests />);

    expect(screen.getByText("The requests for additional data couldn't be loaded. Reload the page to try again.")).toBeInTheDocument();
    expect(screen.queryByTestId('more-data-requests-table')).not.toBeInTheDocument();
    expect(toggle()).toBeInTheDocument();
  });
});
