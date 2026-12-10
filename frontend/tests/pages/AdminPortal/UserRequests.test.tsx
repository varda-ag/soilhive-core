import { fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router';
import { UserRequests } from '../../../src/pages/AdminPortal/UserRequests/UserRequests';
import { useAdminAccessRequests, type AccessRequestRow } from 'hooks/useAdminAccessRequests';

jest.mock('hooks/useAdminAccessRequests', () => ({ useAdminAccessRequests: jest.fn() }));
jest.mock('../../../src/pages/AdminPortal/UserRequests/MoreDataRequests/MoreDataRequests', () => ({
  MoreDataRequests: () => <div data-testid="more-data-requests" />,
}));

// Each option a button, which selects only that one
jest.mock('primereact/multiselect', () => ({
  MultiSelect: ({ value, onChange, options, placeholder }: any) => (
    <div data-testid={`multiselect-${placeholder}`} data-selected={JSON.stringify(value)}>
      {options.map((option: { label: string; value: string }) => (
        <button key={option.value} onClick={() => onChange({ value: [option.value] })}>
          {option.label}
        </button>
      ))}
    </div>
  ),
}));

jest.mock('components/AdminPortal/AccessRequestsTable/AccessRequestsTable', () => ({
  AccessRequestsTable: ({ rows, isFiltered }: { rows: AccessRequestRow[]; isFiltered: boolean }) => (
    <ul data-testid="access-requests-table" data-filtered={isFiltered}>
      {rows.map(row => (
        <li key={row.id}>{row.id}</li>
      ))}
    </ul>
  ),
}));

const row = (id: string, overrides: Partial<AccessRequestRow> = {}): AccessRequestRow => ({
  id,
  requestId: id.split('/')[0],
  requesterName: 'Someone',
  email: 'someone@example.com',
  country: null,
  organisation: null,
  organisationWebsite: null,
  message: null,
  createdAt: '2026-11-17T13:09:21.000Z',
  datasetSlug: id.split('/')[1],
  datasetName: `Dataset ${id.split('/')[1].toUpperCase()}`,
  status: 'pending',
  reason: null,
  adminNotes: null,
  isApprovable: true,
  isDatasetArchived: false,
  ...overrides,
});

const rows = [
  row('r1/b', { requesterName: 'Matthew Honington', email: 'matthew@soillab.org' }),
  row('r2/a', { requesterName: 'Gabriella Vargas', email: 'gabriella@org.com', status: 'approved' }),
  row('r3/b', { requesterName: 'Don Pimpon', email: 'don@soillab.org', status: 'denied' }),
];

function Location() {
  return <div data-testid="location">{useLocation().pathname}</div>;
}

const renderPage = (path = '/admin/user-requests') =>
  render(
    <MemoryRouter initialEntries={[path]}>
      <Routes>
        <Route path="/admin/user-requests/*" element={<UserRequests />} />
      </Routes>
      <Location />
    </MemoryRouter>,
  );

const shownRows = () => Array.from(screen.getByTestId('access-requests-table').querySelectorAll('li')).map(li => li.textContent);

describe('UserRequests', () => {
  beforeEach(() => {
    (useAdminAccessRequests as jest.Mock).mockReturnValue({ rows, isLoading: false, isError: false });
  });

  afterEach(() => {
    jest.clearAllMocks();
  });

  it('opens on the private datasets tab', () => {
    renderPage();

    expect(screen.getByTestId('location')).toHaveTextContent('/admin/user-requests/private-datasets');
    expect(screen.getByRole('button', { name: 'Private datasets' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Users requested access to private datasets' })).toBeInTheDocument();
  });

  it('opens the additional data tab from its tab, and from its address', () => {
    const { unmount } = renderPage();

    fireEvent.click(screen.getByRole('button', { name: 'Additional data' }));
    expect(screen.getByTestId('location')).toHaveTextContent('/admin/user-requests/additional-data');
    expect(screen.getByTestId('more-data-requests')).toBeInTheDocument();
    unmount();

    renderPage('/admin/user-requests/additional-data');
    expect(screen.getByTestId('more-data-requests')).toBeInTheDocument();
    expect(screen.queryByTestId('access-requests-table')).not.toBeInTheDocument();
  });

  it('goes back to the first tab from an unknown one', () => {
    renderPage('/admin/user-requests/unknown');

    expect(screen.getByTestId('location')).toHaveTextContent('/admin/user-requests/private-datasets');
  });

  it('shows every request until something is searched or filtered', () => {
    renderPage();

    expect(shownRows()).toEqual(['r1/b', 'r2/a', 'r3/b']);
    expect(screen.getByTestId('access-requests-table')).toHaveAttribute('data-filtered', 'false');
  });

  it("searches the requesters' names and emails", () => {
    renderPage();
    const search = screen.getByPlaceholderText('Search by name or email');

    fireEvent.change(search, { target: { value: 'gabriella' } });
    expect(shownRows()).toEqual(['r2/a']);
    expect(screen.getByTestId('access-requests-table')).toHaveAttribute('data-filtered', 'true');

    fireEvent.change(search, { target: { value: 'SOILLAB.ORG' } });
    expect(shownRows()).toEqual(['r1/b', 'r3/b']);
  });

  it('filters by status', () => {
    renderPage();

    fireEvent.click(screen.getByRole('button', { name: 'Declined' }));

    expect(shownRows()).toEqual(['r3/b']);
    expect(screen.getByTestId('access-requests-table')).toHaveAttribute('data-filtered', 'true');
  });

  it('filters by Dataset, from the Datasets that have requests, by name', () => {
    renderPage();
    const datasetFilter = screen.getByTestId('multiselect-All private datasets');

    expect(Array.from(datasetFilter.querySelectorAll('button')).map(button => button.textContent)).toEqual(['Dataset A', 'Dataset B']);

    fireEvent.click(screen.getByRole('button', { name: 'Dataset B' }));
    expect(shownRows()).toEqual(['r1/b', 'r3/b']);
  });

  it('offers every status in the status filter', () => {
    renderPage();
    const statusFilter = screen.getByTestId('multiselect-All statuses');

    expect(Array.from(statusFilter.querySelectorAll('button')).map(button => button.textContent)).toEqual([
      'Pending',
      'Approved',
      'Declined',
      'Withdrawn',
    ]);
  });

  it('shows a loader while the requests are read', () => {
    (useAdminAccessRequests as jest.Mock).mockReturnValue({ rows: [], isLoading: true, isError: false });

    renderPage();

    expect(screen.queryByTestId('access-requests-table')).not.toBeInTheDocument();
    expect(screen.queryByPlaceholderText('Search by name or email')).not.toBeInTheDocument();
  });

  // Not an empty list ("No access requests yet") nor the latest 200 alone, which may leave out old
  // pending requests
  it.each([
    ['neither list', []],
    ['only one of the two lists', rows],
  ])("says the requests couldn't be read when %s could be", (_, readRows) => {
    (useAdminAccessRequests as jest.Mock).mockReturnValue({ rows: readRows, isLoading: false, isError: true });

    renderPage();

    expect(screen.getByText("The access requests couldn't be loaded. Reload the page to try again.")).toBeInTheDocument();
    expect(screen.queryByTestId('access-requests-table')).not.toBeInTheDocument();
    expect(screen.queryByPlaceholderText('Search by name or email')).not.toBeInTheDocument();
  });
});
