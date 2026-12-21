import { useContext, useEffect, useState } from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react';
import type { Polygon } from 'geojson';
import useNotifications from 'hooks/useNotifications';
import useTheme from 'hooks/useTheme';
import { MapLinkGate, MapLinkOpenerContext } from 'components/MapLinkGate/MapLinkGate';
import { httpClient } from '../../../src/api-client';
import { queryClientWrapper } from '../../queryClientWrapper';
import { setRestoredPageState } from '../../../src/auth/signinPageState';
import { setRestoredMapLink, useMapLinkAppliedInPlace, useRestoredMapLink } from '../../../src/utilities/restoredMapLink';
import type { RestoredMapLink } from '../../../src/domain/mapLink';

jest.mock('hooks/useNotifications', () => ({ __esModule: true, default: jest.fn() }));
jest.mock('hooks/useTheme', () => ({ __esModule: true, default: jest.fn() }));
jest.mock('../../../src/api-client', () => ({ httpClient: jest.fn() }));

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

// What the backend answers for each Filter: it, null for a 404, an error, or nothing yet
type Answer = { data?: unknown; isError?: boolean; isPending?: boolean };
let answers: Record<string, Answer>;
const answer = ({ url }: { url: string }) => {
  const reply = answers[url.split('/').pop()!];
  if (!reply || reply.data === null) return Promise.reject({ status: 404 });
  if (reply.isPending) return new Promise(() => {});
  if (reply.isError) return Promise.reject({ status: 500 });
  return Promise.resolve(reply.data);
};
const readFilter = (id: string) => expect.objectContaining({ url: expect.stringContaining(`/data-filters/${id}`), method: 'GET' });
// Lets the reads settle
const settle = () => act(async () => {});

// The page the gate holds back, showing what it starts from
function Page() {
  const map = useRestoredMapLink('map');
  const filters = useRestoredMapLink('filters');
  return <div data-testid="page">{map ? `${map.locationName} on ${filters?.full.id}` : 'plain'}</div>;
}

const renderGate = (page = <Page />) => render(<MapLinkGate>{page}</MapLinkGate>, { wrapper: queryClientWrapper });

// A page that opens another Map link in place, as a saved search does, and shows what it was handed
let mounts = 0;
function PageWithOpener({ link, showAreaInfo }: { link: string; showAreaInfo?: boolean }) {
  const openMapLink = useContext(MapLinkOpenerContext);
  const [applied, setApplied] = useState<RestoredMapLink>();
  useEffect(() => {
    mounts += 1;
  }, []);
  useMapLinkAppliedInPlace(setApplied);
  const point = applied?.map.selectedPoint;
  return (
    <>
      <Page />
      <div data-testid="applied">{applied ? `${applied.map.locationName} on ${applied.filters.full.id}` : 'none'}</div>
      <div data-testid="area-info-point">{point ? point.map(value => value.toFixed(1)).join(',') : 'closed'}</div>
      <button onClick={() => openMapLink?.(link, { showAreaInfo })}>open</button>
    </>
  );
}

describe('MapLinkGate', () => {
  const showNotification = jest.fn();

  beforeEach(() => {
    jest.clearAllMocks();
    answers = { 'full-id': { data: full }, 'coverage-id': { data: coverage } };
    (httpClient as jest.Mock).mockImplementation(answer);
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
    expect(httpClient).not.toHaveBeenCalled();
  });

  it("mounts Home on the link's own Filters, read without an error notification", async () => {
    window.history.replaceState(null, '', `/${LINK}`);

    renderGate();

    expect(await screen.findByTestId('page')).toHaveTextContent('Nakuru on full-id');
    expect(httpClient).toHaveBeenCalledWith(readFilter('full-id'));
    expect(httpClient).toHaveBeenCalledWith(readFilter('coverage-id'));
    expect(showNotification).not.toHaveBeenCalled();
  });

  it('shows nothing while a Filter is loading', async () => {
    window.history.replaceState(null, '', `/${LINK}`);
    answers['coverage-id'] = { isPending: true };

    renderGate();
    await settle();

    expect(screen.queryByTestId('page')).not.toBeInTheDocument();
  });

  it('shows nothing while the theme config is loading', async () => {
    window.history.replaceState(null, '', `/${LINK}`);
    (useTheme as jest.Mock).mockReturnValue({ themeConfig: {}, isLoadingThemeConfig: true });

    renderGate();
    await settle();

    expect(screen.queryByTestId('page')).not.toBeInTheDocument();
  });

  it.each([
    ['the full Filter is gone', { 'full-id': { data: null } }, LINK],
    ['the coverage Filter is gone', { 'coverage-id': { data: null } }, LINK],
    ['a Filter cannot be read', { 'full-id': { isError: true } }, LINK],
    ['the link names no coverage Filter', {}, '?filterId=full-id'],
    ['the coverage Filter is not the full one without Data type and Data access', { 'coverage-id': { data: full } }, LINK],
  ])('opens plain Home with a warning when %s, creating no Filter', async (_, broken, link) => {
    window.history.replaceState(null, '', `/${link}`);
    Object.assign(answers, broken);

    renderGate();

    // A read that fails is tried once more, a second later
    expect(await screen.findByTestId('page', {}, { timeout: 3000 })).toHaveTextContent('plain');
    expect(showNotification).toHaveBeenCalledWith({
      id: 'map-link-unavailable',
      type: 'warning',
      title: 'This map link no longer works',
      message: 'Its filters are no longer available, so the map opens without them.',
    });
    expect(httpClient).not.toHaveBeenCalledWith(expect.objectContaining({ method: 'POST' }));
  });

  it("opens the Map link a sign-in started off Home carried, not the page's own query", async () => {
    window.history.replaceState(null, '', '/explore?filterId=explore-filter&datasets=a');
    setRestoredPageState({ mapLink: `/${LINK}` });

    renderGate();

    expect(await screen.findByTestId('page')).toHaveTextContent('Nakuru on full-id');
    expect(httpClient).not.toHaveBeenCalledWith(readFilter('explore-filter'));
  });

  it("ignores another page's query when no sign-in carried a Map link", () => {
    window.history.replaceState(null, '', '/explore?filterId=explore-filter');

    renderGate();

    expect(screen.getByTestId('page')).toHaveTextContent('plain');
    expect(showNotification).not.toHaveBeenCalled();
  });
  describe('a Map link opened in place', () => {
    const OTHER_LINK = 'filterId=other-full&coverageFilterId=other-coverage&selectionType=drawn-polygon&locationName=Meru';
    const otherFull = { id: 'other-full', filter: { geometries: [nakuru], parameters: {} } };
    const otherCoverage = { id: 'other-coverage', filter: { geometries: [nakuru], parameters: {} } };

    beforeEach(() => {
      mounts = 0;
      (httpClient as jest.Mock).mockImplementation(({ url }: { url: string }) => {
        if (url.endsWith('/other-full')) return Promise.resolve(otherFull);
        if (url.endsWith('/other-coverage')) return Promise.resolve(otherCoverage);
        return answer({ url });
      });
    });

    const open = () => act(async () => fireEvent.click(screen.getByText('open')));

    it('hands its state to the page as it is, without mounting the page again', async () => {
      window.history.replaceState(null, '', `/${LINK}`);
      renderGate(<PageWithOpener link={OTHER_LINK} />);
      await screen.findByTestId('page');

      await open();

      expect(httpClient).toHaveBeenCalledWith(expect.objectContaining({ url: expect.stringContaining('/data-filters/other-full') }));
      expect(httpClient).toHaveBeenCalledWith(expect.objectContaining({ url: expect.stringContaining('/data-filters/other-coverage') }));
      expect(screen.getByTestId('applied')).toHaveTextContent('Meru on other-full');
      expect(screen.getByTestId('page')).toHaveTextContent('Nakuru on full-id');
      expect(mounts).toBe(1);
      expect(showNotification).not.toHaveBeenCalled();
    });

    it.each([
      [true, '36.1,-0.3'],
      [false, 'closed'],
    ])("opens the area card in the middle of the link's selection only when asked (%s: %s)", async (showAreaInfo, point) => {
      renderGate(<PageWithOpener link={OTHER_LINK} showAreaInfo={showAreaInfo} />);

      await open();

      expect(screen.getByTestId('area-info-point')).toHaveTextContent(point);
    });

    it('leaves the page as it is, with a warning, when its Filters are gone', async () => {
      renderGate(<PageWithOpener link="filterId=gone-full&coverageFilterId=gone-coverage" />);

      await open();

      expect(screen.getByTestId('applied')).toHaveTextContent('none');
      expect(showNotification).toHaveBeenCalledWith(expect.objectContaining({ id: 'map-link-unavailable', type: 'warning' }));
    });

    it('ignores a link that names no Filter', async () => {
      renderGate(<PageWithOpener link="utm_source=newsletter" />);

      await open();

      expect(httpClient).not.toHaveBeenCalled();
      expect(screen.getByTestId('applied')).toHaveTextContent('none');
    });
  });
});
