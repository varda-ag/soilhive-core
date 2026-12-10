import { fireEvent, render, screen, within } from '@testing-library/react';
import { MyMoreDataRequestsTable } from 'components/Profile/MyMoreDataRequestsTable/MyMoreDataRequestsTable';
import type { MyMoreDataRequestRow } from 'hooks/useMyMoreDataRequestRows';

// The real table, so the test sees PrimeReact open and close the rows
const row = (id: string, overrides: Partial<MyMoreDataRequestRow> = {}): MyMoreDataRequestRow => ({
  id,
  locationName: 'My polygon',
  requestedData: 'pH, Organic matter, Leptosols',
  createdAt: new Date(2026, 10, 17, 13, 9, 21).toISOString(),
  status: 'pending',
  reason: null,
  ...overrides,
});

const rows = [
  row('r1', { locationName: 'Tanzania', status: 'finished', reason: 'Hi, we found data for this area.' }),
  row('r2', { locationName: 'Turin, Italy', status: 'finished' }),
  row('r3', { locationName: 'Méntrida, Spain' }),
];

const bodyRows = () => screen.getAllByRole('row').slice(1);
const expandButtons = () => screen.getAllByTestId('sh-my-user-request-expand');

describe('MyMoreDataRequestsTable', () => {
  it('names its columns as in the design', () => {
    render(<MyMoreDataRequestsTable rows={rows} isFiltered={false} onDelete={jest.fn()} />);

    // Without the sort icons' mock text
    const headings = screen.getAllByRole('columnheader').map(th => th.textContent?.replace('mock-svg', '').trim());
    expect(headings).toEqual(['', 'Location', 'Requested data', 'Request date', 'Status', '']);
  });

  it('shows each request with its place, requested data, date and status', () => {
    render(<MyMoreDataRequestsTable rows={rows} isFiltered={false} onDelete={jest.fn()} />);

    const [first, , third] = bodyRows();
    expect(within(first).getByText('Tanzania')).toBeInTheDocument();
    expect(within(first).getByText('pH, Organic matter, Leptosols')).toBeInTheDocument();
    expect(within(first).getByText('17 Nov 2026')).toBeInTheDocument();
    expect(within(first).getByText('13:09:21')).toBeInTheDocument();
    expect(within(first).getByText('Closed')).toBeInTheDocument();
    expect(within(third).getByText('Pending')).toBeInTheDocument();
  });

  it('shows a long requested data in full, line breaks kept', () => {
    const requestedData = `Requested data: ${'pH, '.repeat(200)}\n\nWhy: a study`;
    render(<MyMoreDataRequestsTable rows={[row('r1', { requestedData })]} isFiltered={false} onDelete={jest.fn()} />);

    const cell = screen.getByText((_, element) => element?.tagName === 'SPAN' && element.textContent === requestedData);
    expect(cell).toHaveClass('Text');
  });

  it("opens a row on the admin's message and closes it again", () => {
    render(<MyMoreDataRequestsTable rows={rows} isFiltered={false} onDelete={jest.fn()} />);

    expect(expandButtons()[0]).toBeEnabled();
    expect(expandButtons()[0]).toHaveAccessibleName('Show the message from the admin');

    fireEvent.click(expandButtons()[0]);
    const message = screen.getByTestId('sh-my-user-request-message');
    expect(message).toHaveTextContent('Message from the admin');
    expect(message).toHaveTextContent('Hi, we found data for this area.');
    expect(expandButtons()[0]).toHaveAttribute('aria-expanded', 'true');

    fireEvent.click(expandButtons()[0]);
    expect(screen.queryByTestId('sh-my-user-request-message')).not.toBeInTheDocument();
  });

  it("can't open a row the admin left no message on", () => {
    render(<MyMoreDataRequestsTable rows={rows} isFiltered={false} onDelete={jest.fn()} />);

    for (const button of expandButtons().slice(1)) {
      expect(button).toBeDisabled();
      expect(button).toHaveAccessibleName('No message from the admin');
    }
  });

  it('offers to delete only a pending request, never a closed one', () => {
    const onDelete = jest.fn();
    render(<MyMoreDataRequestsTable rows={rows} isFiltered={false} onDelete={onDelete} />);

    const [closedWithMessage, closed, pending] = bodyRows();
    for (const tr of [closedWithMessage, closed]) {
      expect(within(tr).queryByTestId('sh-my-user-request-delete')).not.toBeInTheDocument();
      // Nothing at all in their last cell, not even the text "false"
      const cells = within(tr).getAllByRole('cell');
      expect(cells[cells.length - 1]).toBeEmptyDOMElement();
    }

    fireEvent.click(within(pending).getByRole('button', { name: 'Delete this request' }));
    expect(onDelete).toHaveBeenCalledWith(rows[2]);
  });

  it('sorts by status, pending first, and by place', () => {
    render(<MyMoreDataRequestsTable rows={rows} isFiltered={false} onDelete={jest.fn()} />);

    fireEvent.click(screen.getByRole('columnheader', { name: /Status/ }));
    expect(bodyRows().map(tr => within(tr).getByTestId('sh-ui-tag').textContent)).toEqual(['Pending', 'Closed', 'Closed']);

    fireEvent.click(screen.getByRole('columnheader', { name: /Location/ }));
    const places = rows.map(r => r.locationName);
    expect(bodyRows().map(tr => places.find(place => within(tr).queryByText(place)))).toEqual([
      'Méntrida, Spain',
      'Tanzania',
      'Turin, Italy',
    ]);
  });

  it('says when there are no requests at all, or none with the chosen status', () => {
    const { rerender } = render(<MyMoreDataRequestsTable rows={[]} isFiltered={false} onDelete={jest.fn()} />);
    expect(screen.getByText("You haven't requested any additional data yet.")).toBeInTheDocument();

    rerender(<MyMoreDataRequestsTable rows={[]} isFiltered onDelete={jest.fn()} />);
    expect(screen.getByText('None of your requests has the selected status.')).toBeInTheDocument();
  });
});
