import fs from 'node:fs';
import path from 'node:path';
import { fireEvent, render, screen } from '@testing-library/react';
import i18next from 'i18next';
import { initReactI18next } from 'react-i18next';
import { DeleteSavedSearchDialog } from 'components/Profile/DeleteSavedSearchDialog/DeleteSavedSearchDialog';
import type { MySavedSearchRow } from 'hooks/useMySavedSearchRows';

// The real react-i18next, set up as the app sets it up (escapeValue off), so the test sees the
// text Trans really shows: the name is typed by the user and may hold a '<'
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

const row: MySavedSearchRow = {
  id: 's1',
  name: 'Nitrogen in Tanzania',
  location: 'Tanzania',
  areaM2: 945_087_000_000,
  filtersApplied: 'pH',
  createdAt: '2026-11-17T13:09:21.000Z',
  showInFilterPanel: false,
  filterId: 'full-s1',
  mapLinkSearch: 'filterId=full-s1',
};

describe('DeleteSavedSearchDialog', () => {
  beforeAll(async () => {
    await i18next.use(initReactI18next).init({
      lng: 'en',
      resources: { en: { profile } },
      interpolation: { escapeValue: false },
      showSupportNotice: false,
    });
  });

  it('asks before deleting the saved search, naming it, with Cancel and Delete', () => {
    const onConfirm = jest.fn();
    const onCancel = jest.fn();
    render(<DeleteSavedSearchDialog row={row} isDeleting={false} onConfirm={onConfirm} onCancel={onCancel} />);

    expect(screen.getByTestId('mock-dialog')).toHaveAttribute('data-header', 'Delete saved search');
    expect(screen.getByTestId('dialog-content')).toHaveTextContent(
      'Are you sure you want to delete your saved search "Nitrogen in Tanzania"?',
    );
    expect(screen.getByText('"Nitrogen in Tanzania"').tagName).toBe('STRONG');

    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(onCancel).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole('button', { name: 'Delete' }));
    expect(onConfirm).toHaveBeenCalledTimes(1);
  });

  it('shows a name with markup as typed', () => {
    render(
      <DeleteSavedSearchDialog
        row={{ ...row, name: '<b>pH</b> & <i>trees' }}
        isDeleting={false}
        onConfirm={jest.fn()}
        onCancel={jest.fn()}
      />,
    );

    expect(screen.getByText('"<b>pH</b> & <i>trees"').tagName).toBe('STRONG');
  });

  it('shows the deletion in progress', () => {
    render(<DeleteSavedSearchDialog row={row} isDeleting onConfirm={jest.fn()} onCancel={jest.fn()} />);

    expect(screen.getByTestId('mock-dialog')).toHaveAttribute('data-loading', 'true');
  });
});
