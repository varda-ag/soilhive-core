import { act, fireEvent, render, screen, within } from '@testing-library/react';
import DataCatalogue from '../../src/pages/DataCatalogue';
import { useCatalogueDatasets } from 'hooks/useCatalogueDatasets';
import { trackEvent, trackFilterChange } from 'utilities/analytics';
import { catalogueFilterOptions, normaliseSearchText, type CatalogueDataset, type CatalogueStats } from 'utilities/dataCatalogue';
import type { License } from 'types/backend';

jest.mock('hooks/useCatalogueDatasets', () => ({
  useCatalogueDatasets: jest.fn(),
}));

jest.mock('utilities/analytics', () => ({
  trackEvent: jest.fn(),
  trackFilterChange: jest.fn(),
}));

const property = (name: string) => ({ id: name.toLowerCase(), name });

const catalogueDataset = (id: string, overrides: Partial<CatalogueDataset> = {}): CatalogueDataset => {
  const dataset = {
    id,
    name: `Dataset ${id}`,
    fullName: `Full name ${id}`,
    description: `About ${id}`,
    dataType: 'raster',
    dataTypeLabel: 'Raster',
    soilProperties: [property('pH'), property('Clay')],
    licenses: [] as string[],
    bbox: [10, 40, 20, 50] as CatalogueDataset['bbox'],
    isPrivate: false,
    ...overrides,
  };
  return {
    ...dataset,
    searchText: normaliseSearchText(
      [dataset.name, dataset.fullName, dataset.description, ...dataset.soilProperties.map(({ name }) => name)].join(' '),
    ),
  };
};

const STATS: CatalogueStats = {
  observations: '418,000+',
  years: { range: '1918-2025', first: 1918 },
  rasterLayers: '1,279',
  depth: '0-2m',
};

const LICENSES = [
  { id: 'cc-by-4-0', name: 'CC BY 4.0' },
  { id: 'odbl-v1-0', name: 'ODbL v1.0' },
] as License[];

const mockCatalogue = (datasets: CatalogueDataset[], overrides: Partial<ReturnType<typeof useCatalogueDatasets>> = {}) =>
  (useCatalogueDatasets as jest.Mock).mockReturnValue({
    datasets,
    stats: STATS,
    filterOptions: catalogueFilterOptions(datasets, LICENSES),
    isLoading: false,
    isError: false,
    ...overrides,
  });

const twelve = Array.from({ length: 12 }, (_, i) => catalogueDataset(String(i + 1).padStart(2, '0')));

const visibleCards = () => screen.getAllByTestId('sh-catalogue-card').filter(card => !card.hasAttribute('hidden'));

const SOIL_PROPERTIES = 0;
const DATA_TYPE = 1;
const ACCESS = 2;
const LICENSE = 3;
const filter = (index: number) => screen.getAllByTestId('sh-ui-dropdown')[index];

/** Opens one filter, clicks each option named, and closes it */
const choose = (index: number, ...names: string[]) => {
  fireEvent.click(filter(index).firstElementChild!);
  names.forEach(name => fireEvent.click(within(screen.getByTestId('sh-ui-menu')).getByText(name)));
  fireEvent.click(filter(index).firstElementChild!);
};

const pills = (container: HTMLElement) => Array.from(container.querySelectorAll('.Pill > .Label'), label => label.textContent);

const lucas = catalogueDataset('lucas', {
  name: 'LUCAS',
  dataType: 'point',
  dataTypeLabel: 'Point',
  isPrivate: true,
  soilProperties: [property('Nitrogen')],
});
const wosis = catalogueDataset('wosis', {
  name: 'WoSIS',
  dataType: 'point',
  dataTypeLabel: 'Point',
  soilProperties: [property('Nitrogen')],
});
const soilGrids = catalogueDataset('soilgrids', { name: 'SoilGrids', licenses: ['cc-by-4-0'] });
const openSoil = catalogueDataset('opensoil', { name: 'OpenSoil', licenses: ['cc-by-4-0', 'odbl-v1-0'] });

const moreFiltersButton = () => screen.queryByTestId('sh-catalogue-more-filters');
const cardNames = () => visibleCards().map(card => card.querySelector('h2')?.textContent);

describe('DataCatalogue', () => {
  afterEach(() => {
    jest.useRealTimers();
    jest.clearAllMocks();
  });

  it('shows 5 cards and keeps the rest in the page, hidden', () => {
    mockCatalogue(twelve);
    render(<DataCatalogue />);

    expect(screen.getAllByTestId('sh-catalogue-card')).toHaveLength(12);
    expect(visibleCards()).toHaveLength(5);
  });

  it('shows 5 more on each "Show more" click, until every card shows', () => {
    mockCatalogue(twelve);
    render(<DataCatalogue />);

    fireEvent.click(screen.getByTestId('sh-catalogue-show-more'));
    expect(visibleCards()).toHaveLength(10);

    fireEvent.click(screen.getByTestId('sh-catalogue-show-more'));
    expect(visibleCards()).toHaveLength(12);
    expect(screen.queryByTestId('sh-catalogue-show-more')).not.toBeInTheDocument();
  });

  it('tags the "Show more" button for analytics', () => {
    mockCatalogue(twelve);
    render(<DataCatalogue />);

    expect(screen.getByTestId('sh-catalogue-show-more')).toHaveAttribute('data-analytics', 'click_on_show_more_button');
  });

  it('shows only the matches, back to the first 5', () => {
    mockCatalogue([...twelve, catalogueDataset('lucas', { name: 'LUCAS', soilProperties: [property('Nitrogen')] })]);
    render(<DataCatalogue />);
    fireEvent.click(screen.getByTestId('sh-catalogue-show-more'));

    fireEvent.change(screen.getByTestId('sh-ui-textinputfield'), { target: { value: 'nitrogen' } });

    expect(visibleCards()).toHaveLength(1);
    expect(visibleCards()[0]).toHaveTextContent('LUCAS');

    fireEvent.change(screen.getByTestId('sh-ui-textinputfield'), { target: { value: '' } });
    expect(visibleCards()).toHaveLength(5);
  });

  it('says so when nothing matches', () => {
    mockCatalogue(twelve);
    render(<DataCatalogue />);

    fireEvent.change(screen.getByTestId('sh-ui-textinputfield'), { target: { value: 'nothing like this' } });

    expect(visibleCards()).toHaveLength(0);
    expect(screen.getByText('No datasets match your search')).toBeInTheDocument();
    expect(screen.queryByTestId('sh-catalogue-show-more')).not.toBeInTheDocument();
  });

  it("shows each Dataset's visibility, and no tag", () => {
    mockCatalogue([catalogueDataset('a'), catalogueDataset('b', { isPrivate: true })]);
    render(<DataCatalogue />);

    const [publicCard, privateCard] = screen.getAllByTestId('sh-catalogue-card');
    expect(within(publicCard).getByText(/^Visibility:/)).toHaveTextContent('Visibility: Public');
    const visibility = within(privateCard).getByText(/^Visibility:/);
    expect(visibility).toHaveTextContent('Visibility: Private');
    // On the right of the data type
    expect(visibility.previousElementSibling).toHaveTextContent('Data type: Raster');
    expect(privateCard.querySelector('h2')).toHaveTextContent(/^Dataset b$/);
  });

  it("opens a Dataset's metadata page in a new tab, tagged for analytics", () => {
    mockCatalogue([catalogueDataset('lucas-2018')]);
    render(<DataCatalogue />);

    const link = screen.getByTestId('sh-catalogue-card-metadata');
    expect(link).toHaveAttribute('href', '/datasets/lucas-2018');
    expect(link).toHaveAttribute('target', '_blank');
    expect(link).toHaveAttribute('data-analytics', 'click_on_metadata_button');
    expect(link).toHaveAttribute('data-analytics-value', 'lucas-2018');
  });

  it('shows the card fields and the four figures', () => {
    mockCatalogue([catalogueDataset('a')]);
    render(<DataCatalogue />);

    const card = screen.getByTestId('sh-catalogue-card');
    expect(card).toHaveTextContent('Full name a');
    expect(card).toHaveTextContent('Data type: Raster');
    expect(card).toHaveTextContent('Soil properties: pH, Clay');
    expect(screen.getByTestId('sh-catalogue-map-box')).toBeInTheDocument();

    const stats = screen.getByTestId('sh-catalogue-stats');
    expect(stats).toHaveTextContent('418,000+');
    expect(stats).toHaveTextContent('1918-2025');
    expect(stats).toHaveTextContent('1,279');
    expect(stats).toHaveTextContent('0-2m');
  });

  it('shows a message instead of the figures and cards when the Datasets fail to load', () => {
    mockCatalogue([], { isError: true });
    render(<DataCatalogue />);

    expect(screen.getByText("We couldn't load the datasets, please try again later.")).toBeInTheDocument();
    expect(screen.queryByTestId('sh-catalogue-stats')).not.toBeInTheDocument();
  });

  it('reports a search once the text settles', () => {
    jest.useFakeTimers();
    mockCatalogue([...twelve, catalogueDataset('lucas', { soilProperties: [property('Nitrogen')] })]);
    render(<DataCatalogue />);

    fireEvent.change(screen.getByTestId('sh-ui-textinputfield'), { target: { value: 'nitrogen' } });
    expect(trackEvent).not.toHaveBeenCalled();

    act(() => jest.advanceTimersByTime(1000));
    expect(trackEvent).toHaveBeenCalledTimes(1);
    expect(trackEvent).toHaveBeenCalledWith('catalogue_search', { catalogue_search_text: 'nitrogen', result_count: 1 });
  });

  it('does not report a search under 2 characters', () => {
    jest.useFakeTimers();
    mockCatalogue(twelve);
    render(<DataCatalogue />);

    fireEvent.change(screen.getByTestId('sh-ui-textinputfield'), { target: { value: 'n' } });
    act(() => jest.advanceTimersByTime(1000));

    expect(trackEvent).not.toHaveBeenCalled();
  });

  it('shows only the Datasets with any of the soil properties picked', () => {
    mockCatalogue([...twelve, lucas]);
    render(<DataCatalogue />);

    choose(SOIL_PROPERTIES, 'Nitrogen');

    expect(visibleCards()).toHaveLength(1);
    expect(visibleCards()[0]).toHaveTextContent('LUCAS');
    expect(filter(SOIL_PROPERTIES)).toHaveTextContent('Nitrogen');

    choose(SOIL_PROPERTIES, 'pH');
    expect(visibleCards()).toHaveLength(5);
    expect(screen.getByTestId('sh-catalogue-show-more')).toBeInTheDocument();
  });

  it('needs every filter used, and the search, to match', () => {
    mockCatalogue([...twelve, lucas, wosis]);
    render(<DataCatalogue />);

    choose(DATA_TYPE, 'Point');
    expect(visibleCards().map(card => card.querySelector('h2')?.textContent)).toEqual(['LUCAS', 'WoSIS']);

    choose(ACCESS, 'Private');
    expect(visibleCards().map(card => card.querySelector('h2')?.textContent)).toEqual(['LUCAS']);

    fireEvent.change(screen.getByTestId('sh-ui-textinputfield'), { target: { value: 'wosis' } });
    expect(visibleCards()).toHaveLength(0);
    expect(screen.getByText('No datasets match your search')).toBeInTheDocument();
  });

  it('goes back to the first 5 when a filter changes', () => {
    mockCatalogue([...twelve, lucas]);
    render(<DataCatalogue />);
    fireEvent.click(screen.getByTestId('sh-catalogue-show-more'));
    expect(visibleCards()).toHaveLength(10);

    choose(DATA_TYPE, 'Raster');

    expect(visibleCards()).toHaveLength(5);
  });

  it('offers only the values the listed Datasets have', () => {
    mockCatalogue([...twelve, wosis]);
    render(<DataCatalogue />);

    fireEvent.click(filter(ACCESS).firstElementChild!);

    expect(
      within(screen.getByTestId('sh-ui-menu'))
        .getAllByTestId('sh-ui-menuoption')
        .map(option => option.textContent),
    ).toEqual(['Public']);
  });

  it('reports each value picked or dropped, soil properties by name and the rest by code', () => {
    mockCatalogue([...twelve, lucas]);
    render(<DataCatalogue />);

    choose(SOIL_PROPERTIES, 'Nitrogen');
    expect(trackFilterChange).toHaveBeenLastCalledWith('catalogue_filter_change', 'soil_property', [], ['Nitrogen']);

    choose(SOIL_PROPERTIES, 'Nitrogen');
    expect(trackFilterChange).toHaveBeenLastCalledWith('catalogue_filter_change', 'soil_property', ['Nitrogen'], []);

    choose(DATA_TYPE, 'Point');
    expect(trackFilterChange).toHaveBeenLastCalledWith('catalogue_filter_change', 'data_type', [], ['point']);

    choose(ACCESS, 'Private');
    expect(trackFilterChange).toHaveBeenLastCalledWith('catalogue_filter_change', 'data_access', [], ['private']);
  });

  it('shows a pill for each value picked, in the order picked', () => {
    mockCatalogue([...twelve, lucas]);
    const { container } = render(<DataCatalogue />);
    expect(pills(container)).toEqual([]);

    choose(SOIL_PROPERTIES, 'pH');
    choose(DATA_TYPE, 'Point');
    choose(ACCESS, 'Private');
    choose(SOIL_PROPERTIES, 'Nitrogen');

    expect(pills(container)).toEqual(['pH', 'Point', 'Private', 'Nitrogen']);
    expect(container.querySelector('.Pills > .Pill.Outlined')).toBeInTheDocument();
  });

  it('drops the pill when its value is unpicked in the filter', () => {
    mockCatalogue([...twelve, lucas]);
    const { container } = render(<DataCatalogue />);

    choose(SOIL_PROPERTIES, 'pH', 'Nitrogen');
    choose(SOIL_PROPERTIES, 'pH');

    expect(pills(container)).toEqual(['Nitrogen']);
  });

  it("unpicks the value when its pill's X is clicked", () => {
    mockCatalogue([...twelve, lucas]);
    const { container } = render(<DataCatalogue />);
    choose(DATA_TYPE, 'Point');
    choose(SOIL_PROPERTIES, 'Nitrogen');
    expect(visibleCards()).toHaveLength(1);

    fireEvent.click(screen.getByLabelText('Remove Nitrogen'));

    expect(pills(container)).toEqual(['Point']);
    expect(filter(SOIL_PROPERTIES)).not.toHaveTextContent('Nitrogen');
    expect(trackFilterChange).toHaveBeenLastCalledWith('catalogue_filter_change', 'soil_property', ['Nitrogen'], []);

    fireEvent.click(screen.getByLabelText('Remove Point'));

    expect(pills(container)).toEqual([]);
    expect(visibleCards()).toHaveLength(5);
  });

  it('counts the filtered results in a reported search', () => {
    jest.useFakeTimers();
    mockCatalogue([...twelve, lucas, wosis]);
    render(<DataCatalogue />);
    choose(ACCESS, 'Private');

    fireEvent.change(screen.getByTestId('sh-ui-textinputfield'), { target: { value: 'nitrogen' } });
    act(() => jest.advanceTimersByTime(1000));

    expect(trackEvent).toHaveBeenCalledWith('catalogue_search', { catalogue_search_text: 'nitrogen', result_count: 1 });
  });

  it('offers no "Show more filters" while no listed Dataset has a license', () => {
    mockCatalogue(twelve);
    render(<DataCatalogue />);

    expect(moreFiltersButton()).not.toBeInTheDocument();
    expect(screen.getAllByTestId('sh-ui-dropdown')).toHaveLength(3);
  });

  it('shows License on "Show more filters", and the button no more', () => {
    mockCatalogue([...twelve, soilGrids]);
    render(<DataCatalogue />);
    expect(screen.getAllByTestId('sh-ui-dropdown')).toHaveLength(3);

    fireEvent.click(moreFiltersButton()!);

    expect(filter(LICENSE)).toHaveTextContent('License');
    expect(moreFiltersButton()).not.toBeInTheDocument();
  });

  it('offers the licenses the listed Datasets have, by short name', () => {
    mockCatalogue([...twelve, soilGrids, openSoil]);
    render(<DataCatalogue />);
    fireEvent.click(moreFiltersButton()!);

    fireEvent.click(filter(LICENSE).firstElementChild!);

    expect(
      within(screen.getByTestId('sh-ui-menu'))
        .getAllByTestId('sh-ui-menuoption')
        .map(option => option.textContent),
    ).toEqual(['CC BY 4.0', 'ODbL v1.0']);
  });

  it('shows only the Datasets listing any of the licenses picked, with a pill each', () => {
    mockCatalogue([...twelve, soilGrids, openSoil]);
    const { container } = render(<DataCatalogue />);
    fireEvent.click(moreFiltersButton()!);

    choose(LICENSE, 'ODbL v1.0');
    expect(cardNames()).toEqual(['OpenSoil']);
    expect(pills(container)).toEqual(['ODbL v1.0']);

    choose(LICENSE, 'CC BY 4.0');
    // In the order mocked: the A–Z sort is toCatalogueDatasets', not the page's
    expect(cardNames()).toEqual(['SoilGrids', 'OpenSoil']);
    expect(pills(container)).toEqual(['ODbL v1.0', 'CC BY 4.0']);
  });

  it('reports a license picked or dropped by its short name', () => {
    mockCatalogue([...twelve, soilGrids]);
    render(<DataCatalogue />);
    fireEvent.click(moreFiltersButton()!);

    choose(LICENSE, 'CC BY 4.0');
    expect(trackFilterChange).toHaveBeenLastCalledWith('catalogue_filter_change', 'data_license', [], ['CC BY 4.0']);

    fireEvent.click(screen.getByLabelText('Remove CC BY 4.0'));
    expect(trackFilterChange).toHaveBeenLastCalledWith('catalogue_filter_change', 'data_license', ['CC BY 4.0'], []);
    expect(visibleCards()).toHaveLength(5);
  });

  it('names /datasets as the canonical URL while shown', () => {
    mockCatalogue(twelve);
    const { unmount } = render(<DataCatalogue />);

    expect(document.head.querySelector('link[rel="canonical"]')).toHaveAttribute('href', `${window.location.origin}/datasets`);

    unmount();
    expect(document.head.querySelector('link[rel="canonical"]')).toBeNull();
  });
});
