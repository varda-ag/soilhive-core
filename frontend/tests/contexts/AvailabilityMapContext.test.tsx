import { act, renderHook, waitFor } from '@testing-library/react';
import { bboxPolygon } from '@turf/turf';
import type { Polygon } from 'geojson';
import useTheme from 'hooks/useTheme';
import useAvailabilityMap from 'hooks/useAvailabilityMap';
import { AvailabilityMapProvider } from '../../src/contexts/AvailabilityMapContext';
import type { RestoredMapState } from '../../src/domain/mapLink';
import { applyMapLinkInPlace, setRestoredMapLink } from '../../src/utilities/restoredMapLink';

// MapLibre itself does not load in jsdom
jest.mock('maplibre-gl', () => ({
  LngLat: class {
    constructor(
      public lng: number,
      public lat: number,
    ) {}
  },
}));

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

  describe('a Map link opened in place (a saved search)', () => {
    it('replaces the selection, the camera and the coverage map, and drops what was being drawn or picked', () => {
      const { result } = renderHook(() => useAvailabilityMap(), { wrapper: AvailabilityMapProvider });
      act(() => {
        result.current.setShowDrawControl(true);
        result.current.setSelectedH3Cell({ id: 'cell' } as any);
      });

      act(() => applyMapLinkInPlace({ map: restoredState } as any));

      expect(result.current).toMatchObject(restoredState);
      expect(result.current.showDrawControl).toBe(false);
      expect(result.current.selectedH3Cell).toBeNull();
      expect(result.current.selectedPoint).toBeNull();
    });

    it('opens the area card where the link says', async () => {
      const { result } = renderHook(() => useAvailabilityMap(), { wrapper: AvailabilityMapProvider });

      act(() => applyMapLinkInPlace({ map: { ...restoredState, selectedPoint: [36.1, -0.3] } } as any));

      await waitFor(() => expect(result.current.selectedPoint).toMatchObject({ lng: 36.1, lat: -0.3 }));
    });

    it('keeps the theme config from overriding it when that finishes loading after it', () => {
      (useTheme as jest.Mock).mockReturnValue({ themeConfig: { initialBbox: [0, 0, 1, 1] }, isLoadingThemeConfig: true });
      const { result, rerender } = renderHook(() => useAvailabilityMap(), { wrapper: AvailabilityMapProvider });

      act(() => applyMapLinkInPlace({ map: restoredState } as any));
      (useTheme as jest.Mock).mockReturnValue(loadedTheme);
      rerender();

      expect(result.current.boundingBox).toEqual(restoredState.boundingBox);
    });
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
