import { fireEvent, render, screen, within } from '@testing-library/react';
import { MyAccessRequestsTable } from 'components/Profile/MyAccessRequestsTable/MyAccessRequestsTable';
import type { MyAccessRequestRow } from 'hooks/useMyAccessRequestRows';

// The real table, so the test sees PrimeReact open and close the rows
const row = (id: string, overrides: Partial<MyAccessRequestRow> = {}): MyAccessRequestRow => ({
  id,
  requestId: id.split('/')[0],
  datasetSlug: id.split('/')[1],
  datasetName: `Dataset ${id.split('/')[1].toUpperCase()}`,
  message: 'Comparing soil acidity projections with field measurements',
  createdAt: new Date(2026, 10, 17, 13, 9, 21).toISOString(),
  status: 'pending',
  reason: null,
  otherPendingDatasetNames: [],
  ...overrides,
});

const rows = [
  row('r1/a', { status: 'approved', reason: 'Hi, we contacted the data owner.' }),
  row('r2/b', { status: 'denied' }),
  row('r3/c', { status: 'pending', message: null }),
];

const bodyRows = () => screen.getAllByRole('row').slice(1);
const expandButtons = () => screen.getAllByTestId('sh-my-access-request-expand');

describe('MyAccessRequestsTable', () => {
  it('names its columns as in the design', () => {
    render(<MyAccessRequestsTable rows={rows} isFiltered={false} onDelete={jest.fn()} />);

    // Without the sort icons' mock text
    const headings = screen.getAllByRole('columnheader').map(th => th.textContent?.replace('mock-svg', '').trim());
    expect(headings).toEqual(['', 'Requested dataset', 'Intended use', 'Request date', 'Status', '']);
  });

  it('shows each request with its Dataset, intended use, date and status', () => {
    render(<MyAccessRequestsTable rows={rows} isFiltered={false} onDelete={jest.fn()} />);

    const [first, second, third] = bodyRows();
    expect(within(first).getByText('Dataset A')).toBeInTheDocument();
    expect(within(first).getByText('Comparing soil acidity projections with field measurements')).toBeInTheDocument();
    expect(within(first).getByText('17 Nov 2026')).toBeInTheDocument();
    expect(within(first).getByText('13:09:21')).toBeInTheDocument();
    expect(within(first).getByText('Approved')).toBeInTheDocument();
    expect(within(second).getByText('Denied')).toBeInTheDocument();
    expect(within(third).getByText('Pending')).toBeInTheDocument();
    // A request from before the form asked for an intended use
    expect(within(third).getByText('—')).toBeInTheDocument();
  });

  it("opens a row on the admin's message and closes it again", () => {
    render(<MyAccessRequestsTable rows={rows} isFiltered={false} onDelete={jest.fn()} />);

    expect(expandButtons()[0]).toBeEnabled();
    expect(expandButtons()[0]).toHaveAttribute('aria-expanded', 'false');
    expect(expandButtons()[0]).toHaveAccessibleName('Show the message from the admin');

    fireEvent.click(expandButtons()[0]);
    const message = screen.getByTestId('sh-my-access-request-message');
    expect(message).toHaveTextContent('Message from the admin');
    expect(message).toHaveTextContent('Hi, we contacted the data owner.');
    expect(expandButtons()[0]).toHaveAttribute('aria-expanded', 'true');
    expect(expandButtons()[0]).toHaveAccessibleName('Hide the message from the admin');

    fireEvent.click(expandButtons()[0]);
    expect(screen.queryByTestId('sh-my-access-request-message')).not.toBeInTheDocument();
  });

  it("can't open a row the admin left no message on", () => {
    render(
      <MyAccessRequestsTable
        rows={[row('r1/a', { status: 'denied', reason: '  ' }), row('r2/b')]}
        isFiltered={false}
        onDelete={jest.fn()}
      />,
    );

    for (const button of expandButtons()) {
      expect(button).toBeDisabled();
      expect(button).toHaveAccessibleName('No message from the admin');
      expect(button).not.toHaveAttribute('aria-expanded');
    }
  });

  it('offers to delete only a pending request, which the backend can still withdraw', () => {
    const onDelete = jest.fn();
    render(<MyAccessRequestsTable rows={rows} isFiltered={false} onDelete={onDelete} />);

    const [approved, denied, pending] = bodyRows();
    expect(within(approved).queryByTestId('sh-my-access-request-delete')).not.toBeInTheDocument();
    expect(within(denied).queryByTestId('sh-my-access-request-delete')).not.toBeInTheDocument();
    // Nothing at all in their last cell, not even the text "false"
    for (const tr of [approved, denied]) {
      const cells = within(tr).getAllByRole('cell');
      expect(cells[cells.length - 1]).toBeEmptyDOMElement();
    }

    fireEvent.click(within(pending).getByRole('button', { name: 'Delete this request' }));
    expect(onDelete).toHaveBeenCalledWith(rows[2]);
  });

  it('sorts by status: pending, then approved, then denied', () => {
    render(<MyAccessRequestsTable rows={rows} isFiltered={false} onDelete={jest.fn()} />);

    fireEvent.click(screen.getByRole('columnheader', { name: /Status/ }));

    expect(bodyRows().map(tr => within(tr).getByTestId('sh-ui-tag').textContent)).toEqual(['Pending', 'Approved', 'Denied']);
  });

  it('says when there are no requests at all, or none with the chosen status', () => {
    const { rerender } = render(<MyAccessRequestsTable rows={[]} isFiltered={false} onDelete={jest.fn()} />);
    expect(screen.getByText("You haven't requested access to any private dataset yet.")).toBeInTheDocument();

    rerender(<MyAccessRequestsTable rows={[]} isFiltered onDelete={jest.fn()} />);
    expect(screen.getByText('None of your requests has the selected status.')).toBeInTheDocument();
  });
});
