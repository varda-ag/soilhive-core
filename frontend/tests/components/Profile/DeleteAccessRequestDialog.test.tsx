import fs from 'node:fs';
import path from 'node:path';
import { fireEvent, render, screen } from '@testing-library/react';
import i18next from 'i18next';
import { initReactI18next } from 'react-i18next';
import { DeleteAccessRequestDialog } from 'components/Profile/DeleteAccessRequestDialog/DeleteAccessRequestDialog';
import type { MyAccessRequestRow } from 'hooks/useMyAccessRequestRows';

// The real react-i18next, set up as the app sets it up (escapeValue off), so the test sees the
// text Trans really shows: a Dataset name may hold a '<'
jest.unmock('react-i18next');

jest.mock('components/Dialog/Dialog', () => ({
  Dialog: ({ header, primaryText, secondaryText, isLoading, onPrimary, onSecondary, children }: any) => (
    <div data-testid="mock-dialog" data-header={header} data-loading={isLoading}>
      <div data-testid="dialog-content">{children}</div>
      <button onClick={onSecondary}>{secondaryText}</button>
      <button onClick={onPrimary}>{primaryText}</button>
    </div>
  ),
}));

const profile = JSON.parse(fs.readFileSync(path.join(process.cwd(), 'public', 'locales', 'en', 'profile.json'), 'utf-8'));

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
  beforeAll(async () => {
    await i18next.use(initReactI18next).init({
      lng: 'en',
      resources: { en: { profile } },
      interpolation: { escapeValue: false },
      showSupportNotice: false,
    });
  });

  it('asks before deleting the request, with Cancel and Delete', () => {
    const onConfirm = jest.fn();
    const onCancel = jest.fn();
    render(<DeleteAccessRequestDialog row={row} isDeleting={false} onConfirm={onConfirm} onCancel={onCancel} />);

    expect(screen.getByTestId('mock-dialog')).toHaveAttribute('data-header', 'Delete request access');
    expect(screen.getByTestId('dialog-content')).toHaveTextContent(
      'Are you sure you want to delete your request for access to the "Downforce Technologies Limited" dataset?',
    );
    expect(screen.getByTestId('dialog-content').querySelector('strong')).toHaveTextContent('"Downforce Technologies Limited"');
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
      'It was sent together with your request for Dataset B, Dataset C, which will be deleted too.',
    );
  });

  it('shows Dataset names holding "<", "&" or tags just as they are written', () => {
    const datasetName = `Plots with pH < 5 & <strong>Lot 3</strong>`;
    const otherName = `Soil 'east' / "west" <1 m`;
    render(
      <DeleteAccessRequestDialog
        row={{ ...row, datasetName, otherPendingDatasetNames: [otherName] }}
        isDeleting={false}
        onConfirm={jest.fn()}
        onCancel={jest.fn()}
      />,
    );

    const strongs = screen.getByTestId('dialog-content').querySelectorAll('strong');
    expect(Array.from(strongs, strong => strong.textContent)).toEqual([`"${datasetName}"`, otherName]);
  });

  it('locks while the request is being deleted', () => {
    render(<DeleteAccessRequestDialog row={row} isDeleting onConfirm={jest.fn()} onCancel={jest.fn()} />);

    expect(screen.getByTestId('mock-dialog')).toHaveAttribute('data-loading', 'true');
  });
});
