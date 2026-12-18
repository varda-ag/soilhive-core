import { renderHook } from '@testing-library/react';
import { useNavigate } from 'react-router';
import { useMapInfoCardsHook } from 'hooks/useMapInfoCardsHook';
import useRemotes from 'hooks/useRemotes';
import { usePluginContext } from 'hooks/usePluginContext';
import { useDataFilterQuery } from 'hooks/useDataFilterQuery';
import useAvailability from 'hooks/useAvailability';
import { useMapDescription } from 'hooks/useMapDescription';
import { PluginType, type RemotePlugin } from '../../src/types/plugins';
import type { MapSelection } from '../../src/contexts/AvailabilityMapContext';

jest.mock('react-router', () => ({ useNavigate: jest.fn() }));
jest.mock('hooks/useRemotes', () => ({ __esModule: true, default: jest.fn() }));
jest.mock('hooks/usePluginContext', () => ({ usePluginContext: jest.fn() }));
jest.mock('hooks/useDataFilterQuery', () => ({ useDataFilterQuery: jest.fn() }));
jest.mock('hooks/useAvailability', () => ({ __esModule: true, default: jest.fn() }));
jest.mock('hooks/useMapDescription', () => ({ useMapDescription: jest.fn() }));

const useRemotesMock = useRemotes as jest.Mock;
const useDataFilterQueryMock = useDataFilterQuery as jest.Mock;
const navigate = jest.fn();

const Page = () => null;
const plugin: RemotePlugin = {
  pluginId: 'soilhive-dashboards-page',
  name: 'Dashboards',
  type: PluginType.SINGLE_PAGE,
  hasMenuItem: true,
  route: 'dashboards',
  Page: () => null,
  MapInfoCard: Page,
};
const baseContext = { metadataUrl: jest.fn() };

const polygon = {
  type: 'Polygon',
  coordinates: [
    [
      [0, 0],
      [1, 0],
      [1, 1],
      [0, 0],
    ],
  ],
};
const selection: MapSelection = {
  type: 'FeatureCollection',
  features: [{ type: 'Feature', geometry: polygon, properties: {} } as GeoJSON.GeoJSON],
};
const emptySelection: MapSelection = { type: 'FeatureCollection', features: [] };

describe('useMapInfoCardsHook', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    (useNavigate as jest.Mock).mockReturnValue(navigate);
    (usePluginContext as jest.Mock).mockReturnValue(baseContext);
    useRemotesMock.mockReturnValue({ plugins: [plugin] });
    useDataFilterQueryMock.mockReturnValue({ filterId: 'filter-1' });
    (useAvailability as jest.Mock).mockReturnValue({ coverageFilterId: 'coverage-1', isLoadingPartialFilter: false });
    (useMapDescription as jest.Mock).mockReturnValue({ areaName: 'My polygon', filterDescription: 'pH, Trees' });
  });

  it("gives each card the plugin context, the selection filter id, the map's description and its Page", () => {
    const { result } = renderHook(() => useMapInfoCardsHook(selection));

    expect(result.current.cards).toEqual([
      {
        key: 'soilhive-dashboards-page',
        Page,
        context: {
          ...baseContext,
          mapSelectionFilterId: 'filter-1',
          mapCoverageFilterId: 'coverage-1',
          mapAreaName: 'My polygon',
          mapFilterDescription: 'pH, Trees',
          navigateToOwnPage: expect.any(Function),
        },
      },
    ]);
    expect(useDataFilterQueryMock).toHaveBeenCalledWith({ geometries: [polygon], parameters: {} }, true);
  });

  it("hides the filter id while the selection's filter is saving, since it is still the previous selection's", () => {
    useDataFilterQueryMock.mockReturnValue({ filterId: 'previous-filter', isLoading: true });

    const { result } = renderHook(() => useMapInfoCardsHook(selection));

    expect(result.current.cards[0].context.mapSelectionFilterId).toBeUndefined();
  });

  it.each([
    ['the coverage filter is saving', { coverageFilterId: 'previous-coverage', isLoadingPartialFilter: true }, 'pH'],
    ['the coverage filter failed to save', { coverageFilterId: undefined, isLoadingPartialFilter: false }, 'pH'],
    ['the names in the description load', { coverageFilterId: 'coverage-1', isLoadingPartialFilter: false }, undefined],
  ])("hides the map's description while %s, so it never comes with another Filter", (_label, availability, filterDescription) => {
    (useAvailability as jest.Mock).mockReturnValue(availability);
    (useMapDescription as jest.Mock).mockReturnValue({ areaName: 'My polygon', filterDescription });

    const { context } = renderHook(() => useMapInfoCardsHook(selection)).result.current.cards[0];

    expect([context.mapCoverageFilterId, context.mapAreaName, context.mapFilterDescription]).toEqual([undefined, undefined, undefined]);
  });

  it('navigates to a path under the plugin route', () => {
    const { result } = renderHook(() => useMapInfoCardsHook(selection));

    result.current.cards[0].context.navigateToOwnPage?.('new?filterId=filter-1');

    expect(navigate).toHaveBeenCalledWith('/dashboards/new?filterId=filter-1');
  });

  it('refuses a path outside the plugin route', () => {
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
    const { result } = renderHook(() => useMapInfoCardsHook(selection));

    result.current.cards[0].context.navigateToOwnPage?.('../admin');

    expect(navigate).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalled();
    warn.mockRestore();
  });

  it('gives no card to a plugin without a MapInfoCard or without a routed page', () => {
    const newTab: RemotePlugin = {
      pluginId: 'tab',
      name: 'Tab',
      type: PluginType.NEW_TAB,
      targetUrl: 'https://example.com',
      MapInfoCard: Page,
    };
    useRemotesMock.mockReturnValue({ plugins: [{ ...plugin, MapInfoCard: undefined }, newTab] });

    const { result } = renderHook(() => useMapInfoCardsHook(selection));

    expect(result.current.cards).toEqual([]);
  });

  it('does not save a filter when there are no cards', () => {
    useRemotesMock.mockReturnValue({ plugins: [] });

    const { result } = renderHook(() => useMapInfoCardsHook(selection));

    expect(result.current.cards).toEqual([]);
    expect(useDataFilterQueryMock).toHaveBeenCalledWith(expect.anything(), false);
  });

  it('does not save a filter when nothing is selected', () => {
    renderHook(() => useMapInfoCardsHook(emptySelection));

    expect(useDataFilterQueryMock).toHaveBeenCalledWith({ geometries: [], parameters: {} }, false);
  });
});
