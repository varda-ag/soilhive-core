import { render, screen } from '@testing-library/react';
import type { Polygon } from 'geojson';
import { useApiQuery } from 'hooks/useApiQuery';
import useNotifications from 'hooks/useNotifications';
import useTheme from 'hooks/useTheme';
import { MapLinkGate } from 'components/MapLinkGate/MapLinkGate';
import { setRestoredPageState } from '../../../src/auth/signinPageState';
import { setRestoredMapLink, useRestoredMapLink } from '../../../src/utilities/restoredMapLink';

jest.mock('hooks/useApiQuery', () => ({ useApiQuery: jest.fn() }));
jest.mock('hooks/useNotifications', () => ({ __esModule: true, default: jest.fn() }));
jest.mock('hooks/useTheme', () => ({ __esModule: true, default: jest.fn() }));

const nakuru: Polygon = {
  type: 'Polygon',
  coordinates: [
    [
      [36, -0.4],
      [36.2, -0.4],
      [36.2, -0.2],
      [36, -0.4],
    ],
  ],
};
const full = { id: 'full-id', filter: { geometries: [nakuru], parameters: { soil_properties: ['ph'], visibility: 'public' } } };
const coverage = { id: 'coverage-id', filter: { geometries: [nakuru], parameters: { soil_properties: ['ph'] } } };
const LINK = '?filterId=full-id&coverageFilterId=coverage-id&bbox=35,-1,37,1&selectionType=country&locationName=Nakuru&coverageMap=true';

type Answer = { data?: unknown; isError?: boolean; isPending?: boolean };
let answers: Record<string, Answer>;

// The page the gate holds back, showing what it starts from
function Page() {
  const map = useRestoredMapLink('map');
  const filters = useRestoredMapLink('filters');
  return <div data-testid="page">{map ? `${map.locationName} on ${filters?.full.id}` : 'plain'}</div>;
}

const renderGate = () =>
  render(
    <MapLinkGate>
      <Page />
    </MapLinkGate>,
  );

describe('MapLinkGate', () => {
  const showNotification = jest.fn();

  beforeEach(() => {
    jest.clearAllMocks();
    answers = { 'full-id': { data: full }, 'coverage-id': { data: coverage } };
    (useApiQuery as jest.Mock).mockImplementation(({ queryKey, enabled }) =>
      enabled ? { isPending: false, isError: false, ...answers[queryKey[1]] } : { isPending: true, isError: false },
    );
    (useNotifications as jest.Mock).mockReturnValue({ showNotification });
    (useTheme as jest.Mock).mockReturnValue({
      themeConfig: { daiConfig: { isEnabled: true, defaultValue: false } },
      isLoadingThemeConfig: false,
    });
  });

  afterEach(() => {
    window.history.replaceState(null, '', '/');
    setRestoredPageState(undefined);
    setRestoredMapLink(undefined);
  });

  it('shows the page at once when Home is opened with no Map link', () => {
    window.history.replaceState(null, '', '/?utm_source=newsletter');

    renderGate();

    expect(screen.getByTestId('page')).toHaveTextContent('plain');
    expect(useApiQuery).toHaveBeenCalledWith(expect.objectContaining({ enabled: false }));
  });

  it("mounts Home on the link's own Filters, read without an error notification", () => {
    window.history.replaceState(null, '', `/${LINK}`);

    renderGate();

    expect(screen.getByTestId('page')).toHaveTextContent('Nakuru on full-id');
    expect(useApiQuery).toHaveBeenCalledWith(
      expect.objectContaining({ endpoint: '/data-filters/full-id', method: 'GET', notFoundAsNull: true, showErrorNotification: false }),
    );
    expect(useApiQuery).toHaveBeenCalledWith(expect.objectContaining({ endpoint: '/data-filters/coverage-id', method: 'GET' }));
    expect(showNotification).not.toHaveBeenCalled();
  });

  it('shows nothing while a Filter or the theme config is loading', () => {
    window.history.replaceState(null, '', `/${LINK}`);
    answers['coverage-id'] = { isPending: true };

    const { rerender } = renderGate();
    expect(screen.queryByTestId('page')).not.toBeInTheDocument();

    answers['coverage-id'] = { data: coverage };
    (useTheme as jest.Mock).mockReturnValue({ themeConfig: {}, isLoadingThemeConfig: true });
    rerender(
      <MapLinkGate>
        <Page />
      </MapLinkGate>,
    );
    expect(screen.queryByTestId('page')).not.toBeInTheDocument();
  });

  it.each([
    ['the full Filter is gone', { 'full-id': { data: null } }, LINK],
    ['the coverage Filter is gone', { 'coverage-id': { data: null } }, LINK],
    ['a Filter cannot be read', { 'full-id': { isError: true } }, LINK],
    ['the link names no coverage Filter', {}, '?filterId=full-id'],
    ['the coverage Filter is not the full one without Data type and Data access', { 'coverage-id': { data: full } }, LINK],
  ])('opens plain Home with a warning when %s, creating no Filter', (_, broken, link) => {
    window.history.replaceState(null, '', `/${link}`);
    Object.assign(answers, broken);

    renderGate();

    expect(screen.getByTestId('page')).toHaveTextContent('plain');
    expect(showNotification).toHaveBeenCalledWith({
      id: 'map-link-unavailable',
      type: 'warning',
      title: 'This map link no longer works',
      message: 'Its filters are no longer available, so the map opens without them.',
    });
    expect(useApiQuery).not.toHaveBeenCalledWith(expect.objectContaining({ method: 'POST' }));
  });

  it("opens the Map link a sign-in started off Home carried, not the page's own query", () => {
    window.history.replaceState(null, '', '/explore?filterId=explore-filter&datasets=a');
    setRestoredPageState({ mapLink: `/${LINK}` });

    renderGate();

    expect(screen.getByTestId('page')).toHaveTextContent('Nakuru on full-id');
    expect(useApiQuery).not.toHaveBeenCalledWith(expect.objectContaining({ endpoint: '/data-filters/explore-filter' }));
  });

  it("ignores another page's query when no sign-in carried a Map link", () => {
    window.history.replaceState(null, '', '/explore?filterId=explore-filter');

    renderGate();

    expect(screen.getByTestId('page')).toHaveTextContent('plain');
    expect(showNotification).not.toHaveBeenCalled();
  });
});
