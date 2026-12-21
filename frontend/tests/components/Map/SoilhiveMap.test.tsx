import { createRef } from 'react';
import { render, screen, fireEvent, act } from '@testing-library/react';
import SoilhiveMap, { type SoilhiveMapRef } from 'components/Map/SoilhiveMap';
import { __setIsMobileLayout, __setIsDesktopLayout, __resetIsMobileLayout, __resetIsDesktopLayout } from 'hooks/useDevice';

jest.mock('hooks/useDevice');

jest.mock('utilities/map', () => ({
  getMapStyles: jest.fn().mockReturnValue([{ name: 'Default', mapStyle: 'default-style' }]),
  h3ResolutionForZoomLevel: jest.fn().mockReturnValue(5),
}));

// What the map's ref gives the component: enough for a selection to be applied
const mockMapApi = {
  fitBounds: jest.fn(),
  setFeatureState: jest.fn(),
  getBounds: () => ({
    toArray: () => [
      [0, 0],
      [1, 1],
    ],
    getWest: () => 0,
    getSouth: () => 0,
    getEast: () => 1,
    getNorth: () => 1,
  }),
};

jest.mock('react-map-gl/maplibre', () => ({
  Map: ({ children, attributionControl, mapStyle, onRender, onZoomStart, onZoomEnd, onMoveEnd, onClick, ref }: any) => {
    jest.requireActual('react').useImperativeHandle(ref, () => mockMapApi);
    return (
      <div data-testid="map" data-attribution-control={JSON.stringify(attributionControl)} data-map-style={mapStyle}>
        <button
          data-testid="trigger-cell-click"
          onClick={() =>
            onClick?.({ lngLat: { lng: 1, lat: 2 }, features: [{ id: 'cell-1', geometry: { type: 'Polygon', coordinates: [] } }] })
          }
        />
        <div className="maplibregl-ctrl-attrib maplibregl-compact-show" ref={(el: HTMLDivElement | null) => el?.setAttribute('open', '')} />
        <button
          data-testid="trigger-render"
          onClick={() => onRender?.({ target: { getContainer: () => document.querySelector('[data-testid="map"]') } })}
        />
        <button data-testid="trigger-zoom-start" onClick={() => onZoomStart?.()} />
        <button
          data-testid="trigger-zoom-end"
          onClick={() =>
            onZoomEnd?.({
              target: {
                getBounds: () => ({
                  toArray: () => [
                    [0, 0],
                    [1, 1],
                  ],
                }),
                getZoom: () => 5,
              },
              originalEvent: undefined,
            })
          }
        />
        {/* A move the visitor made, unlike the zoom end above */}
        <button
          data-testid="trigger-user-move-end"
          onClick={() => onMoveEnd?.({ target: { getBounds: () => mockMapApi.getBounds(), getZoom: () => 5 }, originalEvent: {} })}
        />
        {children}
      </div>
    );
  },
  NavigationControl: () => null,
  GeolocateControl: () => null,
  ScaleControl: ({ style }: any) => <div data-testid="scale-control" style={style} />,
  Source: ({ id, children }: any) => <div data-testid={`source-${id}`}>{children}</div>,
  Layer: ({ id }: any) => <div data-testid={`layer-${id}`} />,
}));

jest.mock('maplibre-gl', () => ({
  LngLat: jest.fn(),
  LngLatBounds: jest.fn(),
}));

const mockDrawControlProps = jest.fn();
const mockDrawReset = jest.fn();
jest.mock('components/DrawControl', () => ({
  __esModule: true,
  default: (props: any) => {
    mockDrawControlProps(props);
    jest.requireActual('react').useImperativeHandle(props.ref, () => ({ reset: mockDrawReset }));
    return null;
  },
}));
jest.mock('components/Map/SoilhiveMapToolbar', () => ({ __esModule: true, default: () => null }));
jest.mock('components/Map/SoilhiveMapSelectionToolbar', () => ({ __esModule: true, default: () => null }));
jest.mock('components/Map/DaiWidget/DaiWidget', () => ({ __esModule: true, DaiWidget: () => <div data-testid="dai-widget" /> }));
const mockGeocoderProps = jest.fn();
jest.mock('components/Map/GeocoderControl', () => ({
  __esModule: true,
  default: (props: any) => {
    mockGeocoderProps(props);
    return null;
  },
}));

jest.mock('utilities/geo', () => ({
  bBoxToH3Cells: jest.fn().mockReturnValue([]),
  h3IndexesToGeoJSONPolygons: jest.fn().mockReturnValue({ type: 'FeatureCollection', features: [] }),
  dataAvailabilityIndexToGeoJSONPolygons: jest.fn().mockReturnValue({ type: 'FeatureCollection', features: [] }),
  isPointInFeatureCollection: jest.fn().mockReturnValue(false),
  largestPolygon: jest.fn(),
}));

jest.mock('utilities/simplifyGeometry', () => ({ simplifyGeometry: jest.fn(g => g) }));

jest.mock('@turf/turf', () => ({
  bbox: jest.fn().mockReturnValue([0, 0, 1, 1]),
  centerOfMass: jest.fn().mockReturnValue({ geometry: { coordinates: [0, 0] } }),
}));

function makeSelectionState(overrides: Record<string, any> = {}) {
  return {
    selectedPoint: null,
    setSelectedPoint: jest.fn(),
    selectedH3Cell: null,
    setSelectedH3Cell: jest.fn(),
    h3Cells: null,
    setH3Cells: jest.fn(),
    selection: { type: 'FeatureCollection', features: [] },
    setSelection: jest.fn(),
    showDrawControl: false,
    setShowDrawControl: jest.fn(),
    showSelectionToolbar: false,
    setShowSelectionToolbar: jest.fn(),
    ...overrides,
  };
}

function makeProps({ selectionState, ...rest }: Record<string, any> = {}) {
  return {
    selectionState: makeSelectionState(selectionState),
    ...rest,
  };
}

describe('SoilhiveMap', () => {
  afterEach(() => {
    __resetIsMobileLayout();
    __resetIsDesktopLayout();
    jest.clearAllMocks();
  });

  it('renders given only its controlled props, with no host context provider of any kind', () => {
    expect(() => render(<SoilhiveMap {...makeProps()} />)).not.toThrow();
  });

  it('does not render any built-in area-info card even when a point is selected (that composition now lives on the host)', () => {
    __setIsDesktopLayout(true);
    expect(() => render(<SoilhiveMap {...makeProps({ selectionState: { selectedPoint: { lng: 1, lat: 2 } } })} />)).not.toThrow();
    expect(screen.queryByTestId('sh-areainfopopup-close')).not.toBeInTheDocument();
    expect(screen.queryByTestId('sh-areainfobar-close')).not.toBeInTheDocument();
  });

  it('renders children inside the map', () => {
    render(
      <SoilhiveMap {...makeProps()}>
        <div data-testid="plugin-overlay">custom card</div>
      </SoilhiveMap>,
    );
    expect(screen.getByTestId('plugin-overlay')).toBeInTheDocument();
    expect(screen.getByTestId('map')).toContainElement(screen.getByTestId('plugin-overlay'));
  });

  it('renders footer as a flex sibling of the map, not nested inside it', () => {
    render(<SoilhiveMap {...makeProps()} footer={<div data-testid="footer-content">Footer</div>} />);
    expect(screen.getByTestId('footer-content')).toBeInTheDocument();
    expect(screen.getByTestId('map')).not.toContainElement(screen.getByTestId('footer-content'));
  });

  it('does not render a built-in style switcher (that composition now lives on the host, like AreaInfoPopup)', () => {
    const mapStyles = [
      { name: 'Satellite', mapStyle: 'satellite-url', type: 'satellite' },
      { name: 'Streets', mapStyle: 'streets-url', type: 'streets' },
    ];
    render(<SoilhiveMap {...makeProps()} mapStyles={mapStyles} />);
    expect(screen.queryByTestId('map-style-switcher')).not.toBeInTheDocument();
  });

  it('renders the map style at the default index (0) when currentMapStyleIndex is omitted', () => {
    const mapStyles = [
      { name: 'Satellite', mapStyle: 'satellite-url', type: 'satellite' },
      { name: 'Streets', mapStyle: 'streets-url', type: 'streets' },
    ];
    render(<SoilhiveMap {...makeProps()} mapStyles={mapStyles} />);
    expect(screen.getByTestId('map')).toHaveAttribute('data-map-style', 'satellite-url');
  });

  it('renders the map style at the given currentMapStyleIndex prop', () => {
    const mapStyles = [
      { name: 'Satellite', mapStyle: 'satellite-url', type: 'satellite' },
      { name: 'Streets', mapStyle: 'streets-url', type: 'streets' },
    ];
    render(<SoilhiveMap {...makeProps()} mapStyles={mapStyles} currentMapStyleIndex={1} />);
    expect(screen.getByTestId('map')).toHaveAttribute('data-map-style', 'streets-url');
  });

  it('closes the attribution control on render when on mobile', () => {
    __setIsMobileLayout(true);
    render(<SoilhiveMap {...makeProps()} />);
    const attributionEl = document.querySelector('.maplibregl-ctrl-attrib')!;
    expect(attributionEl.getAttribute('open')).not.toBeNull();

    fireEvent.click(screen.getByTestId('trigger-render'));

    expect(attributionEl.getAttribute('open')).toBeNull();
    expect(attributionEl.classList.contains('maplibregl-compact-show')).toBe(false);
  });

  it('does not touch the attribution control on render when on desktop', () => {
    render(<SoilhiveMap {...makeProps()} />);
    const attributionEl = document.querySelector('.maplibregl-ctrl-attrib')!;

    fireEvent.click(screen.getByTestId('trigger-render'));

    expect(attributionEl.getAttribute('open')).not.toBeNull();
    expect(attributionEl.classList.contains('maplibregl-compact-show')).toBe(true);
  });

  it('renders DaiWidget when dai.showWidget is true', () => {
    __setIsDesktopLayout(true);

    render(<SoilhiveMap {...makeProps({ dai: { showWidget: true } })} />);

    expect(screen.getByTestId('dai-widget')).toBeInTheDocument();
  });

  it('renders the mobile DAI toggle button with an accessible label when dai.showWidget is true', () => {
    __setIsMobileLayout(true);

    render(<SoilhiveMap {...makeProps({ dai: { showWidget: true } })} />);

    expect(screen.getByRole('button', { name: 'Toggle DAI' })).toBeInTheDocument();
  });

  it('does not render the mobile DAI toggle button on desktop', () => {
    __setIsDesktopLayout(true);

    render(<SoilhiveMap {...makeProps({ dai: { showWidget: true } })} />);

    expect(screen.queryByRole('button', { name: 'Toggle DAI' })).not.toBeInTheDocument();
  });

  it('does not render DaiWidget when the dai prop is omitted (the plugin scenario)', () => {
    __setIsDesktopLayout(true);

    render(<SoilhiveMap {...makeProps()} />);

    expect(screen.queryByTestId('dai-widget')).not.toBeInTheDocument();
  });

  it('calls dai.onViewportChange with bbox/resolution when the viewport changes and showH3Cells is true', () => {
    const onViewportChange = jest.fn();
    render(<SoilhiveMap {...makeProps({ dai: { onViewportChange } })} showH3Cells />);

    fireEvent.click(screen.getByTestId('trigger-zoom-end'));

    expect(onViewportChange).toHaveBeenCalledWith({ bbox: [0, 0, 1, 1], resolution: 5 });
  });

  it('calls dai.onViewportChange with null when showH3Cells is false', () => {
    const onViewportChange = jest.fn();
    render(<SoilhiveMap {...makeProps({ dai: { onViewportChange } })} showH3Cells={false} />);

    fireEvent.click(screen.getByTestId('trigger-zoom-end'));

    expect(onViewportChange).toHaveBeenCalledWith(null);
  });

  it('computes and sets h3Cells on viewport change when showH3Cells is true', () => {
    const setH3Cells = jest.fn();
    render(<SoilhiveMap {...makeProps({ selectionState: { setH3Cells } })} showH3Cells />);

    fireEvent.click(screen.getByTestId('trigger-zoom-end'));

    expect(setH3Cells).toHaveBeenCalledWith({ type: 'FeatureCollection', features: [] });
  });

  it('does not render ScaleControl before any zoom interaction', () => {
    render(<SoilhiveMap {...makeProps()} />);
    expect(screen.queryByTestId('scale-control')).not.toBeInTheDocument();
  });

  it('renders and makes ScaleControl visible when zoom starts', () => {
    render(<SoilhiveMap {...makeProps()} />);
    fireEvent.click(screen.getByTestId('trigger-zoom-start'));
    const scaleControl = screen.getByTestId('scale-control');
    expect(scaleControl).toBeInTheDocument();
    expect(scaleControl.style.opacity).toBe('1');
  });

  it('never renders ScaleControl when showScale is false, even after zoom start/end', () => {
    render(<SoilhiveMap {...makeProps()} showScale={false} />);
    fireEvent.click(screen.getByTestId('trigger-zoom-start'));
    expect(screen.queryByTestId('scale-control')).not.toBeInTheDocument();
    fireEvent.click(screen.getByTestId('trigger-zoom-end'));
    expect(screen.queryByTestId('scale-control')).not.toBeInTheDocument();
  });

  it('always renders ScaleControl on desktop, without fading, even through zoom start/end', () => {
    __setIsDesktopLayout(true);
    render(<SoilhiveMap {...makeProps()} />);

    expect(screen.getByTestId('scale-control')).toBeInTheDocument();
    expect(screen.getByTestId('scale-control').style.opacity).toBe('');

    jest.useFakeTimers();
    fireEvent.click(screen.getByTestId('trigger-zoom-start'));
    fireEvent.click(screen.getByTestId('trigger-zoom-end'));

    act(() => {
      jest.advanceTimersByTime(1000 + 300); // SCALE_LINGER_MS + SCALE_FADE_MS
    });

    expect(screen.getByTestId('scale-control')).toBeInTheDocument();
    expect(screen.getByTestId('scale-control').style.opacity).toBe('');
    jest.useRealTimers();
  });

  describe('ScaleControl fade-out timing', () => {
    beforeEach(() => {
      jest.useFakeTimers();
    });

    afterEach(() => {
      jest.useRealTimers();
    });

    it('keeps ScaleControl visible immediately after zoom ends, fades it after SCALE_LINGER_MS, and unmounts it after SCALE_FADE_MS', () => {
      render(<SoilhiveMap {...makeProps()} />);
      fireEvent.click(screen.getByTestId('trigger-zoom-start'));
      fireEvent.click(screen.getByTestId('trigger-zoom-end'));

      expect(screen.getByTestId('scale-control').style.opacity).toBe('1');

      act(() => {
        jest.advanceTimersByTime(1000); // SCALE_LINGER_MS
      });
      expect(screen.getByTestId('scale-control').style.opacity).toBe('0');

      act(() => {
        jest.advanceTimersByTime(300); // SCALE_FADE_MS
      });
      expect(screen.queryByTestId('scale-control')).not.toBeInTheDocument();
    });

    it('cancels the pending hide/unmount when a new zoom starts before the timers elapse', () => {
      render(<SoilhiveMap {...makeProps()} />);
      fireEvent.click(screen.getByTestId('trigger-zoom-start'));
      fireEvent.click(screen.getByTestId('trigger-zoom-end'));

      act(() => {
        jest.advanceTimersByTime(1000); // fires the hide, schedules the unmount 300ms later
      });
      expect(screen.getByTestId('scale-control').style.opacity).toBe('0');

      fireEvent.click(screen.getByTestId('trigger-zoom-start')); // should cancel the pending unmount
      expect(screen.getByTestId('scale-control').style.opacity).toBe('1');

      act(() => {
        jest.advanceTimersByTime(300);
      });
      expect(screen.getByTestId('scale-control')).toBeInTheDocument();
      expect(screen.getByTestId('scale-control').style.opacity).toBe('1');
    });
  });

  describe('onLocationSearch', () => {
    const polygon = { type: 'Polygon', coordinates: [] };

    it('reports a place picked in the search box, with its kind and name', () => {
      const onLocationSearch = jest.fn();
      render(<SoilhiveMap {...makeProps({ showGeocoder: true, onLocationSearch })} />);

      act(() =>
        mockGeocoderProps.mock.lastCall[0].onFeatureSelect({
          feature: { geometry: polygon, properties: { display_name: 'Italy' } },
          placeType: 'country',
        }),
      );

      expect(onLocationSearch).toHaveBeenCalledWith({ method: 'search', placeType: 'country', placeName: 'Italy' });
    });

    it.each([
      ['continent', 'continent'],
      ['country', 'country'],
      ['city', 'country'],
    ])('selects a %s picked in the search box as a %s selection', (placeType, selectionType) => {
      const onSelectionChange = jest.fn();
      render(<SoilhiveMap {...makeProps({ showGeocoder: true, onSelectionChange })} />);

      act(() =>
        mockGeocoderProps.mock.lastCall[0].onFeatureSelect({
          feature: { geometry: polygon, properties: { display_name: 'Africa' } },
          placeType,
        }),
      );

      expect(onSelectionChange).toHaveBeenLastCalledWith(expect.objectContaining({ selectionType, locationName: 'Africa' }));
    });

    it('reports a polygon drawn', () => {
      const onLocationSearch = jest.fn();
      render(<SoilhiveMap {...makeProps({ onLocationSearch, selectionState: { showDrawControl: true } })} />);

      act(() => mockDrawControlProps.mock.lastCall[0].onFinish({ geometry: polygon }));

      expect(onLocationSearch).toHaveBeenCalledWith({ method: 'draw' });
    });

    it('reports a polygon uploaded', () => {
      const onLocationSearch = jest.fn();
      const ref = createRef<SoilhiveMapRef>();
      render(<SoilhiveMap {...makeProps({ onLocationSearch })} ref={ref} />);

      act(() => ref.current!.onUpload(polygon as any));

      expect(onLocationSearch).toHaveBeenCalledWith({ method: 'upload' });
    });

    it('reports an H3 cell clicked', () => {
      const onLocationSearch = jest.fn();
      render(<SoilhiveMap {...makeProps({ onLocationSearch })} />);

      fireEvent.click(screen.getByTestId('trigger-cell-click'));

      expect(onLocationSearch).toHaveBeenCalledWith({ method: 'cell' });
    });

    it('reports nothing when the visitor only moves the map', () => {
      const onLocationSearch = jest.fn();
      render(<SoilhiveMap {...makeProps({ onLocationSearch, showH3Cells: true })} />);

      fireEvent.click(screen.getByTestId('trigger-zoom-end'));

      expect(onLocationSearch).not.toHaveBeenCalled();
    });
  });

  describe('the camera, for the Map link (docs/adr/0089)', () => {
    const selection = { type: 'FeatureCollection', features: [{ type: 'Feature', geometry: { type: 'Polygon', coordinates: [] } }] };

    it('reports where the visitor moved the map, with a selection that the move leaves as it is', () => {
      const onViewChange = jest.fn();
      const onSelectionChange = jest.fn();
      render(<SoilhiveMap {...makeProps({ onViewChange, onSelectionChange, selectionState: { selection } })} />);

      fireEvent.click(screen.getByTestId('trigger-user-move-end'));

      expect(onViewChange).toHaveBeenCalledWith([0, 0, 1, 1]);
      expect(onSelectionChange).not.toHaveBeenCalled();
    });

    it('reports no move the visitor did not make', () => {
      const onViewChange = jest.fn();
      render(<SoilhiveMap {...makeProps({ onViewChange })} />);

      fireEvent.click(screen.getByTestId('trigger-zoom-end'));

      expect(onViewChange).not.toHaveBeenCalled();
    });
  });

  describe('the name of a point picked in the search box', () => {
    const polygon = { type: 'Polygon', coordinates: [] };
    const pickPoint = () =>
      act(() =>
        mockGeocoderProps.mock.lastCall[0].onFeatureSelect({
          feature: { type: 'Feature', geometry: { type: 'Point', coordinates: [36, -1] }, properties: { display_name: 'Nairobi, Kenya' } },
          placeType: 'city',
        }),
      );

    it('names the map view the point moves to, until the visitor moves the map', () => {
      const onSelectionChange = jest.fn();
      render(<SoilhiveMap {...makeProps({ showGeocoder: true, onSelectionChange })} />);

      pickPoint();
      fireEvent.click(screen.getByTestId('trigger-zoom-end'));
      expect(onSelectionChange.mock.lastCall[0]).toEqual({
        bounds: [0, 0, 1, 1],
        selectionType: 'drawn-polygon',
        locationName: 'Nairobi, Kenya',
      });

      fireEvent.click(screen.getByTestId('trigger-user-move-end'));
      expect(onSelectionChange.mock.lastCall[0].locationName).toBeUndefined();
    });

    it.each(['drawn', 'uploaded', 'clicked'])('never names a selection %s after it', how => {
      const onSelectionChange = jest.fn();
      const ref = createRef<SoilhiveMapRef>();
      const selectionState = { showDrawControl: how === 'drawn' };
      render(<SoilhiveMap {...makeProps({ showGeocoder: true, onSelectionChange, selectionState })} ref={ref} />);

      pickPoint();
      if (how === 'drawn') act(() => mockDrawControlProps.mock.lastCall[0].onFinish({ geometry: polygon }));
      if (how === 'uploaded') act(() => ref.current!.onUpload(polygon as any));
      if (how === 'clicked') fireEvent.click(screen.getByTestId('trigger-cell-click'));

      expect(onSelectionChange.mock.lastCall[0]).toMatchObject({ geometries: [polygon] });
      expect(onSelectionChange.mock.lastCall[0].locationName).toBeUndefined();
    });
  });

  describe('the coverage layer', () => {
    const h3Cells = { type: 'FeatureCollection', features: [] };
    const dai = { resolution: 5, min: 0, max: 1, cells: {} };

    it('stays on the map while a polygon is drawn, without the current selection', () => {
      render(
        <SoilhiveMap
          {...makeProps({ selectionState: { showDrawControl: true, h3Cells }, dai: { data: dai, isEnabled: true } })}
          showH3Cells
        />,
      );

      expect(screen.getByTestId('source-data')).toBeInTheDocument();
      expect(screen.getByTestId('layer-data-dai')).toBeInTheDocument();
      expect(screen.queryByTestId('source-selection')).not.toBeInTheDocument();
    });

    it('shows the current selection again once drawing ends', () => {
      render(<SoilhiveMap {...makeProps({ selectionState: { h3Cells }, dai: { data: dai, isEnabled: true } })} showH3Cells />);

      expect(screen.getByTestId('source-selection')).toBeInTheDocument();
    });

    it('keeps showing the last coverage while new coverage loads', () => {
      render(
        <SoilhiveMap {...makeProps({ selectionState: { h3Cells }, dai: { data: dai, isEnabled: true, isLoading: true } })} showH3Cells />,
      );

      expect(screen.getByTestId('layer-data-dai')).toBeInTheDocument();
    });
  });

  describe('the click of the press that finishes a polygon', () => {
    const polygon = { type: 'Polygon', coordinates: [] };
    let now = 0;

    beforeEach(() => {
      now = 1000;
      jest.spyOn(performance, 'now').mockImplementation(() => now);
    });

    afterEach(() => {
      jest.restoreAllMocks();
    });

    it('does not select the H3 cell under the point that finished the polygon', () => {
      const setSelectedH3Cell = jest.fn();
      const { rerender } = render(<SoilhiveMap {...makeProps({ selectionState: { showDrawControl: true, setSelectedH3Cell } })} />);

      act(() => mockDrawControlProps.mock.lastCall[0].onFinish({ geometry: polygon }));
      // Drawing has ended by the time the browser sends the click of the same press
      rerender(<SoilhiveMap {...makeProps({ selectionState: { showDrawControl: false, setSelectedH3Cell } })} />);
      now += 50;
      fireEvent.click(screen.getByTestId('trigger-cell-click'));

      expect(setSelectedH3Cell).not.toHaveBeenCalled();
    });

    it('selects an H3 cell clicked later as usual', () => {
      const setSelectedH3Cell = jest.fn();
      const { rerender } = render(<SoilhiveMap {...makeProps({ selectionState: { showDrawControl: true, setSelectedH3Cell } })} />);

      act(() => mockDrawControlProps.mock.lastCall[0].onFinish({ geometry: polygon }));
      rerender(<SoilhiveMap {...makeProps({ selectionState: { showDrawControl: false, setSelectedH3Cell } })} />);
      now += 1000;
      fireEvent.click(screen.getByTestId('trigger-cell-click'));

      expect(setSelectedH3Cell).toHaveBeenCalledTimes(1);
    });

    it('ignores only one click: the next quick click selects the cell', () => {
      const setSelectedH3Cell = jest.fn();
      const { rerender } = render(<SoilhiveMap {...makeProps({ selectionState: { showDrawControl: true, setSelectedH3Cell } })} />);

      act(() => mockDrawControlProps.mock.lastCall[0].onFinish({ geometry: polygon }));
      rerender(<SoilhiveMap {...makeProps({ selectionState: { showDrawControl: false, setSelectedH3Cell } })} />);
      fireEvent.click(screen.getByTestId('trigger-cell-click'));
      fireEvent.click(screen.getByTestId('trigger-cell-click'));

      expect(setSelectedH3Cell).toHaveBeenCalledTimes(1);
    });
  });

  describe('a drawn polygon whose outline crosses itself', () => {
    it('shows the error toast through the showNotification it was given', () => {
      const showNotification = jest.fn();
      render(<SoilhiveMap {...makeProps({ showNotification, selectionState: { showDrawControl: true } })} />);

      act(() => mockDrawControlProps.mock.lastCall[0].onSelfIntersectingPolygon());

      expect(showNotification).toHaveBeenCalledTimes(1);
      expect(showNotification).toHaveBeenCalledWith({
        id: 'polygon-self-intersecting',
        title: 'Invalid polygon',
        message: expect.stringContaining('its outline crosses itself'),
        type: 'error',
      });
    });

    it('shows nothing, and does not throw, when no showNotification was given', () => {
      render(<SoilhiveMap {...makeProps({ selectionState: { showDrawControl: true } })} />);

      expect(() => act(() => mockDrawControlProps.mock.lastCall[0].onSelfIntersectingPolygon())).not.toThrow();
    });
  });

  describe('showView, for a Map link opened in place', () => {
    const box: [number, number, number, number] = [36, -0.4, 36.2, -0.2];

    it('moves the camera to the box', () => {
      const ref = createRef<SoilhiveMapRef>();
      render(<SoilhiveMap {...makeProps()} ref={ref} />);

      act(() => ref.current!.showView(box));

      expect(mockMapApi.fitBounds).toHaveBeenCalledWith(box);
      expect(mockMapApi.setFeatureState).not.toHaveBeenCalled();
      expect(mockDrawReset).not.toHaveBeenCalled();
    });

    it('drops the highlight of the H3 cell picked before', () => {
      const ref = createRef<SoilhiveMapRef>();
      render(<SoilhiveMap {...makeProps({ selectionState: { selectedH3Cell: { id: 'cell-1' } } })} ref={ref} />);

      act(() => ref.current!.showView(box));

      expect(mockMapApi.setFeatureState).toHaveBeenCalledWith({ source: 'data', id: 'cell-1' }, { selected: false });
    });

    it("shows the link's place in the search box, or clears the last search without one", () => {
      const ref = createRef<SoilhiveMapRef>();
      render(<SoilhiveMap {...makeProps({ showGeocoder: true })} ref={ref} />);
      const { textRef } = mockGeocoderProps.mock.lastCall[0];
      const showText = jest.fn();
      textRef.current = { showText };

      act(() => ref.current!.showView(box, 'Berlin'));
      expect(showText).toHaveBeenLastCalledWith('Berlin');

      act(() => ref.current!.showView(box));
      expect(showText).toHaveBeenLastCalledWith('');
    });

    it('drops a polygon being drawn', () => {
      const ref = createRef<SoilhiveMapRef>();
      render(<SoilhiveMap {...makeProps({ selectionState: { showDrawControl: true } })} ref={ref} />);

      act(() => ref.current!.showView(box));

      expect(mockDrawReset).toHaveBeenCalled();
    });
  });

  it('exposes onUpload via the forwarded ref', () => {
    const ref = createRef<SoilhiveMapRef>();
    render(<SoilhiveMap {...makeProps()} ref={ref} />);
    expect(ref.current).not.toBeNull();
    expect(typeof ref.current?.onUpload).toBe('function');
  });
});
