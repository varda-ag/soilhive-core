import { renderHook } from '@testing-library/react';
import { bboxPolygon } from '@turf/turf';
import type { Polygon } from 'geojson';
import useTheme from 'hooks/useTheme';
import useAvailabilityMap from 'hooks/useAvailabilityMap';
import { AvailabilityMapProvider } from '../../src/contexts/AvailabilityMapContext';
import type { RestoredMapState } from '../../src/domain/mapLink';
import { setRestoredMapLink } from '../../src/utilities/restoredMapLink';

jest.mock('hooks/useTheme', () => ({
  __esModule: true,
  default: jest.fn(),
}));

const initialBbox: [number, number, number, number] = [-20, -40, 60, 40];
const loadedTheme = { themeConfig: { initialBbox, daiConfig: { isEnabled: true, defaultValue: true } }, isLoadingThemeConfig: false };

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
const restoredState: RestoredMapState = {
  selection: { type: 'FeatureCollection', features: [{ type: 'Feature', geometry: nakuru, properties: {} }] },
  geometryFilter: [nakuru],
  boundingBox: [36, -0.4, 36.2, -0.2],
  selectionType: 'country',
  locationName: 'Nakuru, Kenya',
  showSelectionToolbar: true,
  isDaiEnabled: false,
};
const openMapLink = () => setRestoredMapLink({ map: restoredState });

describe('AvailabilityMapProvider', () => {
  beforeEach(() => (useTheme as jest.Mock).mockReturnValue(loadedTheme));
  afterEach(() => setRestoredMapLink(undefined));

  it('starts from the whole initial area of the theme config', () => {
    const { result } = renderHook(() => useAvailabilityMap(), { wrapper: AvailabilityMapProvider });

    expect(result.current.selection.features).toEqual([]);
    expect(result.current.boundingBox).toEqual(initialBbox);
    expect(result.current.geometryFilter).toEqual([bboxPolygon(initialBbox).geometry]);
    expect(result.current.selectedPoint).toBeNull();
  });

  it('starts from the selection of the Map link this page load opened (docs/adr/0089)', () => {
    openMapLink();

    const { result } = renderHook(() => useAvailabilityMap(), { wrapper: AvailabilityMapProvider });

    expect(result.current).toMatchObject({ ...restoredState, daiOpacity: 80 });
    // The area card stays closed until a click in the selection
    expect(result.current.selectedPoint).toBeNull();
  });

  it('starts afresh when mounted again later', () => {
    openMapLink();
    renderHook(() => useAvailabilityMap(), { wrapper: AvailabilityMapProvider }).unmount();

    const { result } = renderHook(() => useAvailabilityMap(), { wrapper: AvailabilityMapProvider });

    expect(result.current.selection.features).toEqual([]);
  });

  it('keeps that selection when the theme config finishes loading after it', () => {
    openMapLink();
    (useTheme as jest.Mock).mockReturnValue({ ...loadedTheme, isLoadingThemeConfig: true });

    const { result, rerender } = renderHook(() => useAvailabilityMap(), { wrapper: AvailabilityMapProvider });
    (useTheme as jest.Mock).mockReturnValue(loadedTheme);
    rerender();

    expect(result.current.boundingBox).toEqual(restoredState.boundingBox);
    expect(result.current.geometryFilter).toEqual(restoredState.geometryFilter);
    expect(result.current.isDaiEnabled).toBe(false);
  });
});
