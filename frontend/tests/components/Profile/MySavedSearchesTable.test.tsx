import fs from 'node:fs';
import path from 'node:path';
import { fireEvent, render, screen, within } from '@testing-library/react';
import i18next from 'i18next';
import { initReactI18next } from 'react-i18next';
import { MemoryRouter } from 'react-router';
import { MySavedSearchesTable } from 'components/Profile/MySavedSearchesTable/MySavedSearchesTable';
import type { MySavedSearchRow } from 'hooks/useMySavedSearchRows';
import useNotifications from 'hooks/useNotifications';
import { useSavedSearchGeoJsonDownload } from 'hooks/useSavedSearchGeoJsonDownload';
import { useSavedSearchFilterPanelToggle } from 'hooks/useSavedSearches';

// The real react-i18next, so the test sees the areas as the page writes them
jest.unmock('react-i18next');

jest.mock('hooks/useNotifications', () => ({ __esModule: true, default: jest.fn() }));
jest.mock('hooks/useSavedSearchGeoJsonDownload', () => ({ useSavedSearchGeoJsonDownload: jest.fn() }));
jest.mock('hooks/useSavedSearches', () => ({ useSavedSearchFilterPanelToggle: jest.fn() }));
// Placed after each render, outside the test's act
jest.mock('react-tooltip', () => ({ Tooltip: () => null }));

const profile = JSON.parse(fs.readFileSync(path.join(process.cwd(), 'public', 'locales', 'en', 'profile.json'), 'utf-8'));

// The real table, so the test sees what PrimeReact renders and sorts
const row = (id: string, overrides: Partial<MySavedSearchRow> = {}): MySavedSearchRow => ({
  id,
  name: 'Nitrogen in Tanzania',
  location: 'Tanzania',
  areaM2: 945_087_400_000,
  filtersApplied: 'pH, Nitrogen, Phosphorus, Solisols',
  createdAt: new Date(2026, 10, 17, 13, 9, 21).toISOString(),
  showInFilterPanel: false,
  filterId: `full-${id}`,
  mapLinkSearch: `filterId=full-${id}&coverageFilterId=coverage-${id}`,
  ...overrides,
});

const rows = [
  row('s1'),
  row('s2', { name: 'Vineyards', location: 'My polygon', areaM2: 400_000, filtersApplied: '', showInFilterPanel: true }),
  row('s3', {
    name: 'Austria trees',
    location: 'Austria',
    areaM2: 83_879_000_000,
    createdAt: new Date(2026, 10, 18, 9, 0, 0).toISOString(),
  }),
];

const download = jest.fn();
const toggleFilterPanel = jest.fn();
const showNotification = jest.fn();

const renderTable = (props: Partial<Parameters<typeof MySavedSearchesTable>[0]> = {}) =>
  render(
    <MemoryRouter>
      <MySavedSearchesTable rows={rows} isFiltered={false} onDelete={jest.fn()} {...props} />
    </MemoryRouter>,
  );

const bodyRows = () => screen.getAllByRole('row').slice(1);
const names = () => bodyRows().map(tr => tr.querySelector('td')?.textContent);

describe('MySavedSearchesTable', () => {
  beforeAll(async () => {
    await i18next.use(initReactI18next).init({
      lng: 'en',
      resources: { en: { profile } },
      interpolation: { escapeValue: false },
      showSupportNotice: false,
    });
  });

  beforeEach(() => {
    (useNotifications as jest.Mock).mockReturnValue({ showNotification });
    (useSavedSearchGeoJsonDownload as jest.Mock).mockReturnValue({ mutate: download, isPending: false });
    (useSavedSearchFilterPanelToggle as jest.Mock).mockReturnValue({ mutate: toggleFilterPanel, isPending: false });
  });

  afterEach(() => {
    jest.clearAllMocks();
  });

  it('names its columns as in the design', () => {
    renderTable();

    // Without the sort icons' mock text
    const headings = screen.getAllByRole('columnheader').map(th => th.textContent?.replace('mock-svg', '').trim());
    expect(headings).toEqual(['Name', 'Location', 'Filters applied', 'Creation date', '']);
  });

  it('shows each saved search with its name, place and area, filters and date, newest first as given', () => {
    renderTable();

    expect(names()).toEqual(['Nitrogen in Tanzania', 'Vineyards', 'Austria trees']);
    const [first, second] = bodyRows();
    expect(within(first).getByText('Tanzania')).toBeInTheDocument();
    // Commas between thousands and 2 decimals, as everywhere in the app
    expect(within(first).getByText('945,087.40 km²')).toBeInTheDocument();
    expect(within(first).getByText('pH, Nitrogen, Phosphorus, Solisols')).toBeInTheDocument();
    expect(within(first).getByText('17 Nov 2026')).toBeInTheDocument();
    expect(within(first).getByText('13:09:21')).toBeInTheDocument();
    expect(within(second).getByText('My polygon')).toBeInTheDocument();
    expect(within(second).getByText('0.40 km²')).toBeInTheDocument();
    expect(within(second).getByText('No filters')).toHaveClass('NoFilters');
  });

  it('sorts by name and by creation date', () => {
    renderTable();

    fireEvent.click(screen.getByRole('columnheader', { name: /Name/ }));
    expect(names()).toEqual(['Austria trees', 'Nitrogen in Tanzania', 'Vineyards']);

    fireEvent.click(screen.getByRole('columnheader', { name: /Creation date/ }));
    expect(names()).toEqual(['Nitrogen in Tanzania', 'Vineyards', 'Austria trees']);
  });

  it('gives each row its four actions, named, with no soil analysis', () => {
    renderTable();

    const actions = within(bodyRows()[0]).getAllByRole('button').concat(within(bodyRows()[0]).getAllByRole('link'));
    expect(actions.map(action => action.getAttribute('aria-label')).sort()).toEqual(
      ['Delete saved search', 'Download GeoJSON', 'Show this search in the filter panel', 'Show this search in the map'].sort(),
    );
    for (const action of actions) {
      expect(action).toHaveAttribute('data-tooltip-content', action.getAttribute('aria-label'));
    }
  });

  it("downloads a row's area under its name, and says when that fails", () => {
    download.mockImplementation((_variables, { onError }) => onError(new Error('HTTP 500')));
    renderTable();

    fireEvent.click(within(bodyRows()[0]).getByRole('button', { name: 'Download GeoJSON' }));

    expect(download).toHaveBeenCalledWith({ name: 'Nitrogen in Tanzania', filterId: 'full-s1' }, expect.anything());
    expect(showNotification).toHaveBeenCalledWith({
      id: 'saved_search_download_failed',
      type: 'error',
      title: 'GeoJSON not downloaded',
      message: 'The area of your saved search could not be downloaded. Please try again later.',
    });
  });

  it('adds a saved search to the filter panel, or takes it off, as the bookmark shows', () => {
    renderTable();

    fireEvent.click(within(bodyRows()[0]).getByRole('button', { name: 'Show this search in the filter panel' }));
    expect(toggleFilterPanel).toHaveBeenCalledWith({ id: 's1', showInFilterPanel: true }, expect.anything());

    fireEvent.click(within(bodyRows()[1]).getByRole('button', { name: 'Remove this search from the filter panel' }));
    expect(toggleFilterPanel).toHaveBeenCalledWith({ id: 's2', showInFilterPanel: false }, expect.anything());
  });

  it('says when the filter panel change fails', () => {
    toggleFilterPanel.mockImplementation((_variables, { onError }) => onError(new Error('HTTP 500')));
    renderTable();

    fireEvent.click(within(bodyRows()[0]).getByRole('button', { name: 'Show this search in the filter panel' }));

    expect(showNotification).toHaveBeenCalledWith({
      id: 'saved_search_filter_panel_failed',
      type: 'error',
      title: 'Saved search not changed',
      message: 'Your saved search could not be changed. Please try again later.',
    });
  });

  it('keeps the buttons from being pressed again while their change is in progress', () => {
    (useSavedSearchGeoJsonDownload as jest.Mock).mockReturnValue({ mutate: download, isPending: true });
    (useSavedSearchFilterPanelToggle as jest.Mock).mockReturnValue({ mutate: toggleFilterPanel, isPending: true });
    renderTable();

    expect(within(bodyRows()[0]).getByRole('button', { name: 'Download GeoJSON' })).toBeDisabled();
    expect(within(bodyRows()[0]).getByRole('button', { name: 'Show this search in the filter panel' })).toBeDisabled();
    expect(within(bodyRows()[0]).getByRole('button', { name: 'Delete saved search' })).toBeEnabled();
  });

  it('opens a saved search on the map with its Map link', () => {
    renderTable();

    expect(within(bodyRows()[0]).getByRole('link', { name: 'Show this search in the map' })).toHaveAttribute(
      'href',
      '/?filterId=full-s1&coverageFilterId=coverage-s1',
    );
  });

  it('asks the page to delete a row', () => {
    const onDelete = jest.fn();
    renderTable({ onDelete });

    fireEvent.click(within(bodyRows()[2]).getByRole('button', { name: 'Delete saved search' }));

    expect(onDelete).toHaveBeenCalledWith(rows[2]);
  });

  it('says there are no saved searches, or none matching the search', () => {
    const { unmount } = renderTable({ rows: [] });
    expect(screen.getByText("You haven't saved any searches yet.")).toBeInTheDocument();
    unmount();

    renderTable({ rows: [], isFiltered: true });
    expect(screen.getByText('None of your saved searches matches your search.')).toBeInTheDocument();
  });
});
