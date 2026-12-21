import { fireEvent, render, screen, within } from '@testing-library/react';
import { SaveSearchDialog } from 'components/SavedSearches/SaveSearchDialog/SaveSearchDialog';
import { SAVED_SEARCH_NAME_MAX_LENGTH } from 'hooks/useSavedSearches';

jest.mock('hooks/useSavedSearches', () => ({ SAVED_SEARCH_NAME_MAX_LENGTH: 200 }));

jest.mock('components/Dialog/Dialog', () => ({
  Dialog: ({ header, isLoading, isPrimaryDisabled, primaryText, secondaryText, onPrimary, onSecondary, children }: any) => (
    <div data-testid="mock-dialog" data-header={header} data-loading={isLoading}>
      {children}
      <button onClick={onSecondary}>{secondaryText}</button>
      <button disabled={isLoading || isPrimaryDisabled} onClick={onPrimary}>
        {primaryText}
      </button>
    </div>
  ),
}));

const nameField = () => within(screen.getByText('Name your search').closest('label')!).getByRole('textbox') as HTMLInputElement;
const filterPanelBox = () => screen.getByRole('checkbox', { name: 'Show this search in the filter panel' });

const renderDialog = (props: Partial<React.ComponentProps<typeof SaveSearchDialog>> = {}) => {
  const handlers = { onClose: jest.fn(), onSubmit: jest.fn() };
  render(<SaveSearchDialog initialName="My polygon, pH" initialShowInFilterPanel={false} isUpdate={false} {...props} {...handlers} />);
  return handlers;
};

describe('SaveSearchDialog', () => {
  it('saves under the name it starts with, or one typed, out of the filter panel unless ticked', () => {
    const { onSubmit } = renderDialog();
    expect(screen.getByTestId('mock-dialog')).toHaveAttribute('data-header', 'Save your search for later');
    // The mock renders a Trans as its key
    expect(screen.getByText('saved_searches.dialog.text')).toBeInTheDocument();
    expect(nameField()).toHaveValue('My polygon, pH');
    expect(filterPanelBox()).not.toBeChecked();

    fireEvent.change(nameField(), { target: { value: '  Kenya trial  ' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save search' }));

    expect(onSubmit).toHaveBeenCalledWith({ name: 'Kenya trial', showInFilterPanel: false });
  });

  it('saves it listed in the filter panel once ticked', () => {
    const { onSubmit } = renderDialog();

    fireEvent.click(filterPanelBox());
    fireEvent.click(screen.getByRole('button', { name: 'Save search' }));

    expect(onSubmit).toHaveBeenCalledWith({ name: 'My polygon, pH', showInFilterPanel: true });
  });

  it('says "Update" for a search that is saved already, ticked as it was saved', () => {
    renderDialog({ isUpdate: true, initialShowInFilterPanel: true });

    expect(screen.getByTestId('mock-dialog')).toHaveAttribute('data-header', 'Update saved search');
    expect(screen.getByRole('button', { name: 'Update search' })).toBeEnabled();
    expect(filterPanelBox()).toBeChecked();
  });

  it('takes no empty name, nor one too long', () => {
    renderDialog({ initialName: '' });
    expect(screen.getByRole('button', { name: 'Save search' })).toBeDisabled();

    fireEvent.change(nameField(), { target: { value: 'x'.repeat(SAVED_SEARCH_NAME_MAX_LENGTH + 1) } });
    expect(screen.getByRole('button', { name: 'Save search' })).toBeDisabled();
    expect(screen.getByText('Use at most {{max}} characters.')).toBeInTheDocument();
  });

  it('waits for the map saving its filters', () => {
    renderDialog({ isWaiting: true });

    expect(screen.getByRole('button', { name: 'Save search' })).toBeDisabled();
  });

  it('shows why the last save failed', () => {
    renderDialog({ saveError: 'The search could not be saved.' });

    expect(screen.getByText('The search could not be saved.')).toBeInTheDocument();
  });

  it('closes on Cancel', () => {
    const { onClose } = renderDialog();

    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));

    expect(onClose).toHaveBeenCalled();
  });
});
