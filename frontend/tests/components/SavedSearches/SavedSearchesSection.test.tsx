import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { SavedSearchesSection } from 'components/SavedSearches/SavedSearchesSection/SavedSearchesSection';
import { MapLinkOpenerContext } from 'components/MapLinkGate/MapLinkGate';
import useNotifications from 'hooks/useNotifications';
import { useDeleteSavedSearch, useFilterPanelSavedSearches } from 'hooks/useSavedSearches';
import { useAuthContext } from '../../../src/auth/AuthContextProvider';

jest.mock('../../../src/auth/AuthContextProvider', () => ({ useAuthContext: jest.fn() }));
jest.mock('hooks/useNotifications', () => ({ __esModule: true, default: jest.fn() }));
jest.mock('hooks/useSavedSearches', () => ({ useFilterPanelSavedSearches: jest.fn(), useDeleteSavedSearch: jest.fn() }));
// The gate itself is not under test: only its context is used
jest.mock('components/MapLinkGate/MapLinkGate', () => ({
  MapLinkOpenerContext: jest.requireActual('react').createContext(undefined),
}));

const mapLink = (filterId: string, selectionType: string | null) => ({
  filter_id: filterId,
  coverage_filter_id: `${filterId}-coverage`,
  bbox: [35, -1, 37, 1],
  selection_type: selectionType,
  location_name: null,
  datasets: [],
  all_datasets: false,
  search: '',
  coverage_map: null,
});
const savedSearch = (id: string, name: string, selectionType: string | null, showInFilterPanel = true) => ({
  id,
  name,
  show_in_filter_panel: showInFilterPanel,
  map_link: mapLink(id, selectionType),
  area_m2: 1_254_500_000,
  parameters: {},
  created_at: '',
  updated_at: '',
});
const kenya = savedSearch('kenya', 'Kenya', 'drawn-polygon');
const meru = savedSearch('meru', 'Meru, pH', null);

describe('SavedSearchesSection', () => {
  const openMapLink = jest.fn();
  const deleteSavedSearch = jest.fn();
  const showNotification = jest.fn();

  const renderSection = () =>
    render(
      <MapLinkOpenerContext.Provider value={openMapLink}>
        <SavedSearchesSection />
      </MapLinkOpenerContext.Provider>,
    );

  const itemOf = (name: string) => screen.getByText(name).closest('li')!;

  beforeEach(() => {
    jest.clearAllMocks();
    (useAuthContext as jest.Mock).mockReturnValue({ isAuthenticated: true });
    (useFilterPanelSavedSearches as jest.Mock).mockReturnValue([kenya, meru]);
    (useDeleteSavedSearch as jest.Mock).mockReturnValue({ mutateAsync: deleteSavedSearch });
    (useNotifications as jest.Mock).mockReturnValue({ showNotification });
    openMapLink.mockResolvedValue(undefined);
    deleteSavedSearch.mockResolvedValue(undefined);
  });

  it('lists the saved searches the filter panel shows, in the order given, with how many there are and their areas', () => {
    renderSection();

    expect(screen.getByText('Saved searches')).toBeInTheDocument();
    expect(screen.getByTestId('sh-saved-searches-count')).toHaveTextContent('2');
    const names = within(screen.getByTestId('sh-saved-searches-list'))
      .getAllByTestId('sh-saved-search-open')
      .map(item => item.textContent);
    expect(names[0]).toContain('Kenya');
    expect(names[1]).toContain('Meru, pH');
    // The mock leaves {{area}} as it is; a search of the map view alone has no area
    expect(within(itemOf('Kenya')).getByText('Area covered - {{area}} km²')).toBeInTheDocument();
    expect(within(itemOf('Meru, pH')).queryByText(/Area covered/)).not.toBeInTheDocument();
  });

  it('finds saved searches by name', () => {
    renderSection();

    fireEvent.change(screen.getByPlaceholderText('Search by name'), { target: { value: 'mer' } });

    expect(screen.queryByText('Kenya')).not.toBeInTheDocument();
    expect(screen.getByText('Meru, pH')).toBeInTheDocument();

    fireEvent.change(screen.getByPlaceholderText('Search by name'), { target: { value: 'nothing' } });
    expect(screen.getByText('No saved search matches this name.')).toBeInTheDocument();
  });

  it('opens a saved search in place of what the map shows, with its area card open', async () => {
    renderSection();

    await act(async () => fireEvent.click(within(itemOf('Kenya')).getByTestId('sh-saved-search-open')));

    expect(openMapLink).toHaveBeenCalledWith('filterId=kenya&coverageFilterId=kenya-coverage&bbox=35,-1,37,1&selectionType=drawn-polygon', {
      showAreaInfo: true,
    });
  });

  it('deletes a saved search without opening it', async () => {
    renderSection();

    await act(async () => fireEvent.click(within(itemOf('Kenya')).getByRole('button', { name: 'Delete saved search' })));

    expect(deleteSavedSearch).toHaveBeenCalledWith('kenya');
    expect(openMapLink).not.toHaveBeenCalled();
  });

  it('says when a saved search could not be deleted', async () => {
    deleteSavedSearch.mockRejectedValue(new Error('boom'));
    renderSection();

    await act(async () => fireEvent.click(within(itemOf('Kenya')).getByRole('button', { name: 'Delete saved search' })));

    expect(showNotification).toHaveBeenCalledWith(expect.objectContaining({ type: 'error' }));
  });

  it('is not shown with none to list', () => {
    (useFilterPanelSavedSearches as jest.Mock).mockReturnValue([]);
    const { container } = renderSection();

    expect(container).toBeEmptyDOMElement();
  });

  it('is not shown to a guest', () => {
    (useAuthContext as jest.Mock).mockReturnValue({ isAuthenticated: false });
    renderSection();

    expect(screen.queryByText('Saved searches')).not.toBeInTheDocument();
  });
});
