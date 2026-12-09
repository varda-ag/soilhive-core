import { fireEvent, render, screen } from '@testing-library/react';
import { DeleteAccessRequestDialog } from 'components/Profile/DeleteAccessRequestDialog/DeleteAccessRequestDialog';
import type { MyAccessRequestRow } from 'hooks/useMyAccessRequestRows';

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

const row: MyAccessRequestRow = {
  id: 'r1/a',
  requestId: 'r1',
  datasetSlug: 'a',
  datasetName: 'Downforce Technologies Limited',
  message: null,
  createdAt: '2026-11-17T13:09:21.000Z',
  status: 'pending',
  reason: null,
  otherPendingDatasetNames: [],
};

describe('DeleteAccessRequestDialog', () => {
  it('asks before deleting the request, with Cancel and Delete', () => {
    const onConfirm = jest.fn();
    const onCancel = jest.fn();
    render(<DeleteAccessRequestDialog row={row} isDeleting={false} onConfirm={onConfirm} onCancel={onCancel} />);

    expect(screen.getByTestId('mock-dialog')).toHaveAttribute('data-header', 'Delete request access');
    expect(screen.getByTestId('dialog-content')).toHaveTextContent('private_datasets.delete_dialog.text | Downforce Technologies Limited');
    expect(screen.queryByTestId('sh-delete-access-request-others')).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(onCancel).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole('button', { name: 'Delete' }));
    expect(onConfirm).toHaveBeenCalledTimes(1);
  });

  it('says which other Datasets of the same request go with it', () => {
    render(
      <DeleteAccessRequestDialog
        row={{ ...row, otherPendingDatasetNames: ['Dataset B', 'Dataset C'] }}
        isDeleting={false}
        onConfirm={jest.fn()}
        onCancel={jest.fn()}
      />,
    );

    expect(screen.getByTestId('sh-delete-access-request-others')).toHaveTextContent(
      'private_datasets.delete_dialog.also_deleted | Dataset B, Dataset C',
    );
  });

  it('locks while the request is being deleted', () => {
    render(<DeleteAccessRequestDialog row={row} isDeleting onConfirm={jest.fn()} onCancel={jest.fn()} />);

    expect(screen.getByTestId('mock-dialog')).toHaveAttribute('data-loading', 'true');
  });
});
