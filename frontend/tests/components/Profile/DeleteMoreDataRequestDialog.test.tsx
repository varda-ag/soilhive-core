import fs from 'node:fs';
import path from 'node:path';
import { fireEvent, render, screen } from '@testing-library/react';
import i18next from 'i18next';
import { initReactI18next } from 'react-i18next';
import { DeleteMoreDataRequestDialog } from 'components/Profile/DeleteMoreDataRequestDialog/DeleteMoreDataRequestDialog';
import type { MyMoreDataRequestRow } from 'hooks/useMyMoreDataRequestRows';

// The real react-i18next, set up as the app sets it up (escapeValue off), so the test sees the
// text Trans really shows: the place name is typed by the user and may hold a '<'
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

const row: MyMoreDataRequestRow = {
  id: 'r1',
  locationName: 'Turin, Italy',
  requestedData: 'pH',
  createdAt: '2026-11-17T13:09:21.000Z',
  status: 'pending',
  reason: null,
};

describe('DeleteMoreDataRequestDialog', () => {
  beforeAll(async () => {
    await i18next.use(initReactI18next).init({
      lng: 'en',
      resources: { en: { profile } },
      interpolation: { escapeValue: false },
      showSupportNotice: false,
    });
  });

  it('asks before deleting the request, naming its place, with Cancel and Delete', () => {
    const onConfirm = jest.fn();
    const onCancel = jest.fn();
    render(<DeleteMoreDataRequestDialog row={row} isDeleting={false} onConfirm={onConfirm} onCancel={onCancel} />);

    expect(screen.getByTestId('mock-dialog')).toHaveAttribute('data-header', 'Delete request for additional data');
    expect(screen.getByTestId('dialog-content')).toHaveTextContent(
      'Are you sure you want to delete your request for additional data for "Turin, Italy"?',
    );
    expect(screen.getByTestId('dialog-content').querySelector('strong')).toHaveTextContent('"Turin, Italy"');

    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(onCancel).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole('button', { name: 'Delete' }));
    expect(onConfirm).toHaveBeenCalledTimes(1);
  });

  it('shows a place name holding "<", "&" or tags just as the user typed it', () => {
    const locationName = `Fields with pH < 5 & <strong>Lot 3</strong> 'east' / "west"`;
    render(<DeleteMoreDataRequestDialog row={{ ...row, locationName }} isDeleting={false} onConfirm={jest.fn()} onCancel={jest.fn()} />);

    const strongs = screen.getByTestId('dialog-content').querySelectorAll('strong');
    expect(strongs).toHaveLength(1);
    expect(strongs[0].textContent).toBe(`"${locationName}"`);
  });

  it('locks while the request is being deleted', () => {
    render(<DeleteMoreDataRequestDialog row={row} isDeleting onConfirm={jest.fn()} onCancel={jest.fn()} />);

    expect(screen.getByTestId('mock-dialog')).toHaveAttribute('data-loading', 'true');
  });
});
