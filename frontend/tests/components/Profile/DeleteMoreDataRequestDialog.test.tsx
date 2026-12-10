import { fireEvent, render, screen } from '@testing-library/react';
import { DeleteMoreDataRequestDialog } from 'components/Profile/DeleteMoreDataRequestDialog/DeleteMoreDataRequestDialog';
import type { MyMoreDataRequestRow } from 'hooks/useMyMoreDataRequestRows';

// The shared test double of react-i18next, with a Trans that shows the names it is given
jest.mock('react-i18next', () => ({
  ...jest.requireActual('../../__mocks__/react-i18next'),
  Trans: ({ i18nKey, values }: { i18nKey: string; values?: Record<string, string> }) => (
    <span>{[i18nKey, ...Object.values(values ?? {})].join(' | ')}</span>
  ),
}));

jest.mock('components/Dialog/Dialog', () => ({
  Dialog: ({ header, primaryText, secondaryText, isLoading, onPrimary, onSecondary, children }: any) => (
    <div data-testid="mock-dialog" data-header={header} data-loading={isLoading}>
      <div data-testid="dialog-content">{children}</div>
      <button onClick={onSecondary}>{secondaryText}</button>
      <button onClick={onPrimary}>{primaryText}</button>
    </div>
  ),
}));

const row: MyMoreDataRequestRow = {
  id: 'r1',
  locationName: 'Turin, Italy',
  requestedData: 'pH',
  createdAt: '2026-11-17T13:09:21.000Z',
  status: 'pending',
  reason: null,
};

describe('DeleteMoreDataRequestDialog', () => {
  it('asks before deleting the request, naming its place, with Cancel and Delete', () => {
    const onConfirm = jest.fn();
    const onCancel = jest.fn();
    render(<DeleteMoreDataRequestDialog row={row} isDeleting={false} onConfirm={onConfirm} onCancel={onCancel} />);

    expect(screen.getByTestId('mock-dialog')).toHaveAttribute('data-header', 'Delete request for additional data');
    expect(screen.getByTestId('dialog-content')).toHaveTextContent('additional_data.delete_dialog.text | Turin, Italy');

    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(onCancel).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole('button', { name: 'Delete' }));
    expect(onConfirm).toHaveBeenCalledTimes(1);
  });

  it('locks while the request is being deleted', () => {
    render(<DeleteMoreDataRequestDialog row={row} isDeleting onConfirm={jest.fn()} onCancel={jest.fn()} />);

    expect(screen.getByTestId('mock-dialog')).toHaveAttribute('data-loading', 'true');
  });
});
