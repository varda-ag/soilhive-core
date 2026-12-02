import { fireEvent, render, screen, within } from '@testing-library/react';
import { AccessRequestsTable } from 'components/AdminPortal/AccessRequestsTable/AccessRequestsTable';
import type { AccessRequestRow } from 'hooks/useAdminAccessRequests';

// The real table, so the test sees PrimeReact open and close the rows
jest.mock('components/AdminPortal/AccessRequestsTable/AccessRequestReview/AccessRequestReview', () => ({
  AccessRequestReview: ({ row }: { row: AccessRequestRow }) => <div data-testid="review">Review of {row.id}</div>,
}));

const row = (id: string, overrides: Partial<AccessRequestRow> = {}): AccessRequestRow => ({
  id,
  requestId: id.split('/')[0],
  requesterName: `Requester ${id}`,
  email: `${id.split('/')[0]}@example.com`,
  country: 'IT',
  organisation: 'Soil Lab',
  organisationWebsite: null,
  message: 'A soil project',
  createdAt: '2026-11-17T13:09:21.000Z',
  datasetSlug: id.split('/')[1],
  datasetName: `Dataset ${id.split('/')[1]}`,
  status: 'pending',
  reason: null,
  adminNotes: null,
  isApprovable: true,
  isDatasetArchived: false,
  ...overrides,
});

const rows = [
  row('r1/a', { requesterName: 'Bianca', status: 'denied' }),
  row('r2/b', { requesterName: 'Anna', status: 'pending' }),
  row('r3/c', { requesterName: 'Carla', status: 'approved' }),
];

const reviewButtons = () => screen.getAllByTestId('sh-access-request-review-toggle');
const requesterNames = () =>
  screen
    .getAllByRole('row')
    .slice(1)
    .map(tr => tr.querySelector('.RequesterName')?.textContent);

describe('AccessRequestsTable', () => {
  it('shows each request with its requester, Dataset and status', () => {
    render(<AccessRequestsTable rows={rows} isFiltered={false} />);

    const [, firstRow] = screen.getAllByRole('row');
    expect(within(firstRow).getByText('Bianca')).toBeInTheDocument();
    expect(within(firstRow).getByText('r1@example.com')).toBeInTheDocument();
    expect(within(firstRow).getByText('Dataset a')).toBeInTheDocument();
    expect(within(firstRow).getByText('Declined')).toBeInTheDocument();
    expect(screen.getByText('Pending')).toBeInTheDocument();
    expect(screen.getByText('Approved')).toBeInTheDocument();
  });

  it('names its columns as in the design', () => {
    render(<AccessRequestsTable rows={rows} isFiltered={false} />);

    // Without the sort icons' mock text
    const headings = screen.getAllByRole('columnheader').map(th => th.textContent?.replace('mock-svg', '').trim());
    expect(headings).toEqual(['Requester', 'Dataset', 'Request date', 'Status', '']);
  });

  it("shows the email once when it's all the request has for a name", () => {
    render(<AccessRequestsTable rows={[row('r1/a', { requesterName: 'r1@example.com' })]} isFiltered={false} />);

    expect(screen.getAllByText('r1@example.com')).toHaveLength(1);
  });

  it('opens a row with Review and closes it with Review again', () => {
    render(<AccessRequestsTable rows={rows} isFiltered={false} />);

    expect(reviewButtons()[0]).toHaveAttribute('aria-expanded', 'false');

    fireEvent.click(reviewButtons()[0]);
    expect(screen.getByTestId('review')).toHaveTextContent('Review of r1/a');
    expect(reviewButtons()[0]).toHaveAttribute('aria-expanded', 'true');

    fireEvent.click(reviewButtons()[0]);
    expect(screen.queryByTestId('review')).not.toBeInTheDocument();
    expect(reviewButtons()[0]).toHaveAttribute('aria-expanded', 'false');
  });

  it('keeps a row open when another one is opened', () => {
    render(<AccessRequestsTable rows={rows} isFiltered={false} />);

    fireEvent.click(reviewButtons()[0]);
    fireEvent.click(reviewButtons()[2]);

    expect(screen.getAllByTestId('review').map(review => review.textContent)).toEqual(['Review of r1/a', 'Review of r3/c']);
  });

  it('sorts by status from pending to withdrawn, and back', () => {
    render(<AccessRequestsTable rows={[...rows, row('r4/d', { requesterName: 'Dora', status: 'withdrawn' })]} isFiltered={false} />);

    fireEvent.click(screen.getByText('Status'));
    expect(requesterNames()).toEqual(['Anna', 'Carla', 'Bianca', 'Dora']);

    fireEvent.click(screen.getByText('Status'));
    expect(requesterNames()).toEqual(['Dora', 'Bianca', 'Carla', 'Anna']);
  });

  it('sorts by requester', () => {
    render(<AccessRequestsTable rows={rows} isFiltered={false} />);

    fireEvent.click(screen.getByText('Requester'));

    expect(requesterNames()).toEqual(['Anna', 'Bianca', 'Carla']);
  });

  it('says there are no requests yet, or none for the search and filters', () => {
    const { rerender } = render(<AccessRequestsTable rows={[]} isFiltered={false} />);
    expect(screen.getByText('No access requests yet')).toBeInTheDocument();

    rerender(<AccessRequestsTable rows={[]} isFiltered />);
    expect(screen.getByText('No access requests match your search or filters')).toBeInTheDocument();
  });
});
