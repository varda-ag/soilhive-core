import { fireEvent, render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { MoreDataRequestsTable } from 'components/AdminPortal/MoreDataRequestsTable/MoreDataRequestsTable';
import type { MoreDataRequestRow } from 'hooks/useAdminMoreDataRequests';

jest.mock('components/AdminPortal/MoreDataRequestsTable/MoreDataRequestReview/MoreDataRequestReview', () => ({
  MoreDataRequestReview: ({ row }: { row: MoreDataRequestRow }) => <div data-testid="review">{row.id}</div>,
}));

const row = (id: string, overrides: Partial<MoreDataRequestRow> = {}): MoreDataRequestRow => ({
  id,
  requesterName: 'Matthew Honington',
  email: 'matthew@soillab.org',
  locationName: 'My polygon',
  mapLinkSearch: 'filterId=f1&coverageFilterId=c1&selectionType=drawn-polygon&locationName=My%20polygon',
  requestedData: 'pH, Organic matter',
  message: null,
  createdAt: '2026-11-17T13:09:21.000Z',
  status: 'pending',
  reason: null,
  adminNotes: null,
  ...overrides,
});

const renderTable = (rows: MoreDataRequestRow[], isFiltered = false) =>
  render(
    <MemoryRouter>
      <MoreDataRequestsTable rows={rows} isFiltered={isFiltered} />
    </MemoryRouter>,
  );

describe('MoreDataRequestsTable', () => {
  it('shows the columns of the design', () => {
    renderTable([row('r1')]);

    for (const name of ['Requester', 'Location', 'Request date', 'Requested data', 'Status']) {
      expect(screen.getByRole('columnheader', { name: new RegExp(name) })).toBeInTheDocument();
    }
  });

  it("links the place to the requester's map, in a new tab", () => {
    renderTable([row('r1')]);

    const link = screen.getByRole('link', { name: 'My polygon' });
    expect(link).toHaveAttribute('href', '/?filterId=f1&coverageFilterId=c1&selectionType=drawn-polygon&locationName=My%20polygon');
    expect(link).toHaveAttribute('target', '_blank');
    expect(link).toHaveAttribute('rel', 'noopener noreferrer');
  });

  it('shows the place as text when the request has no Filter', () => {
    renderTable([row('r1', { locationName: 'Nakuru', mapLinkSearch: null })]);

    expect(screen.getByText('Nakuru')).toBeInTheDocument();
    expect(screen.queryByRole('link')).not.toBeInTheDocument();
  });

  it('shows the requester, the data asked for and each status by name', () => {
    renderTable([
      row('r1', { status: 'pending' }),
      row('r2', { status: 'finished', requesterName: 'joe@example.com', email: 'joe@example.com' }),
      row('r3', { status: 'withdrawn' }),
    ]);

    expect(screen.getAllByText('matthew@soillab.org')).toHaveLength(2);
    // No email under a name that is the email
    expect(screen.getAllByText('joe@example.com')).toHaveLength(1);
    expect(screen.getAllByText('pH, Organic matter')).toHaveLength(3);
    expect(screen.getByText('Pending')).toBeInTheDocument();
    expect(screen.getByText('Closed')).toBeInTheDocument();
    expect(screen.getByText('Withdrawn')).toBeInTheDocument();
  });

  it('opens and closes a row with Review, several at once', () => {
    renderTable([row('r1'), row('r2')]);
    const [first, second] = screen.getAllByTestId('sh-more-data-request-review-toggle');

    fireEvent.click(first!);
    fireEvent.click(second!);
    expect(screen.getAllByTestId('review').map(review => review.textContent)).toEqual(['r1', 'r2']);
    expect(first).toHaveAttribute('aria-expanded', 'true');

    fireEvent.click(first!);
    expect(screen.getAllByTestId('review').map(review => review.textContent)).toEqual(['r2']);
  });

  it('says there are no requests yet, or none that match', () => {
    const { unmount } = renderTable([]);
    expect(screen.getByText('No requests for additional data yet')).toBeInTheDocument();
    unmount();

    renderTable([], true);
    expect(screen.getByText('No requests for additional data match your search or filters')).toBeInTheDocument();
  });

  it('shows the date and time the request was sent', () => {
    renderTable([row('r1')]);

    const time = screen.getByText('17 Nov 2026').closest('time')!;
    expect(time).toHaveAttribute('dateTime', '2026-11-17T13:09:21.000Z');
    expect(within(time).getAllByText(/\d\d:09:21/)).toHaveLength(1);
  });
});
