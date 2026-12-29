import { Suspense } from 'react';
import { render, screen, fireEvent, act } from '@testing-library/react';
import { selectionAreaKm2 } from '../../../../../src/utilities/geometry';

import { AreaInfoContent } from 'components/Map/AreaInfo/AreaInfoContent/AreaInfoContent';
import { downloadFile } from '../../../../../src/utilities/download';
import { useMapInfoCardsHook } from 'hooks/useMapInfoCardsHook';
import useAvailability from 'hooks/useAvailability';
import type { MapSelection } from '../../../../../src/contexts/AvailabilityMapContext';

jest.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
  Trans: ({ i18nKey }: { i18nKey: string }) => <span>{i18nKey}</span>,
}));

jest.mock('hooks/useMapInfoCardsHook', () => ({ useMapInfoCardsHook: jest.fn() }));

jest.mock('hooks/useAvailability', () => ({ __esModule: true, default: jest.fn() }));

jest.mock('../../../../../src/utilities/geometry', () => ({
  ...jest.requireActual('../../../../../src/utilities/geometry'),
  selectionAreaKm2: jest.fn(),
}));

jest.mock('../../../../../src/utilities/download', () => ({
  downloadFile: jest.fn(),
}));

jest.mock('components/MoreDataUserRequest/MoreDataUserRequestLink/MoreDataUserRequestLink', () => ({
  MoreDataUserRequestLink: ({ label, isIconOnly }: { label: string; isIconOnly?: boolean }) => (
    <span data-testid="more-data-user-request-link" data-icon-only={String(!!isIconOnly)}>
      {label}
    </span>
  ),
}));

jest.mock('components/SavedSearches/SaveSearchButton/SaveSearchButton', () => ({
  SaveSearchButton: () => <span data-testid="save-search-button" />,
}));

jest.mock('components/UI', () => ({
  Button: ({ children, onClick }: { children: React.ReactNode; onClick: () => void }) => (
    <button data-testid="download-button" onClick={onClick}>
      {children}
    </button>
  ),
}));

const mockFeature = {
  type: 'Feature',
  geometry: { type: 'Polygon', coordinates: [] },
  properties: {},
} as unknown as GeoJSON.GeoJSON;

const selectionWithFeature: MapSelection = {
  type: 'FeatureCollection',
  features: [mockFeature],
};

const emptySelection: MapSelection = {
  type: 'FeatureCollection',
  features: [],
};

describe('AreaInfoContent', () => {
  const createObjectURL = jest.fn().mockReturnValue('blob:mock-url');
  const revokeObjectURL = jest.fn();

  beforeEach(() => {
    jest.clearAllMocks();
    (useMapInfoCardsHook as jest.Mock).mockReturnValue({ cards: [] });
    (useAvailability as jest.Mock).mockReturnValue({ isNoData: false, isCoverageLoading: false });
    // No area unless a test sets one; clearAllMocks would keep the last test's return value
    (selectionAreaKm2 as jest.Mock).mockReset();
    global.URL.createObjectURL = createObjectURL;
    global.URL.revokeObjectURL = revokeObjectURL;
  });

  it('renders location name when provided', () => {
    render(<AreaInfoContent selection={emptySelection} locationName="Test Location" />);

    expect(screen.getByText('Test Location')).toBeInTheDocument();
  });

  it('does not render location name when omitted', () => {
    render(<AreaInfoContent selection={emptySelection} />);

    expect(screen.queryByText('map_popup.location_label')).not.toBeInTheDocument();
  });

  it('renders area in km² when features are present', () => {
    (selectionAreaKm2 as jest.Mock).mockReturnValue(25276.314);

    render(<AreaInfoContent selection={selectionWithFeature} />);

    expect(screen.getByText('25,276.31')).toBeInTheDocument();
    expect(screen.getByText('map_popup.area_unit')).toBeInTheDocument();
  });

  it('does not render area section when features array is empty', () => {
    render(<AreaInfoContent selection={emptySelection} />);

    expect(screen.queryByText('map_popup.area_label')).not.toBeInTheDocument();
  });

  it('works out the area of the selection', () => {
    (selectionAreaKm2 as jest.Mock).mockReturnValue(1);

    render(<AreaInfoContent selection={selectionWithFeature} />);

    expect(selectionAreaKm2).toHaveBeenCalledWith(selectionWithFeature);
  });

  it('calls downloadFile with locationName-based filename when locationName is provided', () => {
    render(<AreaInfoContent selection={selectionWithFeature} locationName="My Farm" />);

    fireEvent.click(screen.getByTestId('download-button'));

    expect(createObjectURL).toHaveBeenCalledWith(expect.any(Blob));
    expect(downloadFile).toHaveBeenCalledWith('blob:mock-url', 'My Farm.geojson');
  });

  it('calls downloadFile with default filename when locationName is omitted', () => {
    render(<AreaInfoContent selection={selectionWithFeature} />);

    fireEvent.click(screen.getByTestId('download-button'));

    expect(downloadFile).toHaveBeenCalledWith('blob:mock-url', 'location.geojson');
  });

  it('creates a Blob from the selection JSON', () => {
    render(<AreaInfoContent selection={selectionWithFeature} />);

    fireEvent.click(screen.getByTestId('download-button'));

    const blob: Blob = createObjectURL.mock.calls[0][0];
    expect(blob.type).toBe('application/geo+json');
  });

  it('revokes the object URL after downloading', () => {
    render(<AreaInfoContent selection={selectionWithFeature} />);

    fireEvent.click(screen.getByTestId('download-button'));

    expect(revokeObjectURL).toHaveBeenCalledWith('blob:mock-url');
  });

  it('puts the bookmark that saves the search beside the download icon', () => {
    render(<AreaInfoContent selection={selectionWithFeature} />);

    expect(screen.getByTestId('download-button').parentElement).toContainElement(screen.getByTestId('save-search-button'));
  });

  it('offers to request more data about the area as an icon between download and the bookmark', () => {
    render(<AreaInfoContent selection={selectionWithFeature} />);

    const request = screen.getByTestId('more-data-user-request-link');
    expect(request).toHaveTextContent('map_popup.request_more_data');
    expect(request).toHaveAttribute('data-icon-only', 'true');
    const icons = Array.from(screen.getByTestId('download-button').parentElement!.children);
    expect(icons).toEqual([screen.getByTestId('download-button'), request, screen.getByTestId('save-search-button')]);
  });

  it('leaves the request to the dataset list when the area has no data at all', () => {
    (useAvailability as jest.Mock).mockReturnValue({ isNoData: true, isCoverageLoading: false });

    render(<AreaInfoContent selection={selectionWithFeature} />);

    expect(screen.queryByTestId('more-data-user-request-link')).not.toBeInTheDocument();
  });

  it('waits for the area data before offering the request', () => {
    (useAvailability as jest.Mock).mockReturnValue({ isNoData: false, isCoverageLoading: true });

    render(<AreaInfoContent selection={selectionWithFeature} />);

    expect(screen.queryByTestId('more-data-user-request-link')).not.toBeInTheDocument();
  });

  describe('plugin cards', () => {
    const context = { metadataUrl: jest.fn() };

    it('renders each card between the area and the download link', () => {
      (selectionAreaKm2 as jest.Mock).mockReturnValue(5);
      const Card = () => <div>plugin card</div>;
      (useMapInfoCardsHook as jest.Mock).mockReturnValue({ cards: [{ key: 'a', Page: Card, context }] });

      render(<AreaInfoContent selection={selectionWithFeature} />);

      const areaValue = screen.getByText('5.00');
      const card = screen.getByText('plugin card');
      const link = screen.getByTestId('download-button');
      expect(areaValue.compareDocumentPosition(card) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
      expect(card.compareDocumentPosition(link) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
      expect(useMapInfoCardsHook).toHaveBeenCalledWith(selectionWithFeature);
    });

    it('renders nothing for a card that throws, and keeps the rest of the card', () => {
      const error = jest.spyOn(console, 'error').mockImplementation(() => {});
      const Broken = () => {
        throw new Error('plugin bug');
      };
      const Card = () => <div>plugin card</div>;
      (useMapInfoCardsHook as jest.Mock).mockReturnValue({
        cards: [
          { key: 'broken', Page: Broken, context },
          { key: 'ok', Page: Card, context },
        ],
      });

      render(<AreaInfoContent selection={emptySelection} />);

      expect(screen.queryByText('plugin bug')).not.toBeInTheDocument();
      expect(screen.getByText('plugin card')).toBeInTheDocument();
      expect(screen.getByTestId('download-button')).toBeInTheDocument();
      error.mockRestore();
    });

    it('hides only a card that suspends, not the page around it, and shows the card once it is ready', async () => {
      let resolve!: () => void;
      const pending = new Promise<void>(r => (resolve = r));
      let isReady = false;
      const Suspending = () => {
        if (!isReady) throw pending;
        return <div>late card</div>;
      };
      (useMapInfoCardsHook as jest.Mock).mockReturnValue({ cards: [{ key: 'late', Page: Suspending, context }] });

      render(
        <Suspense fallback={<div>app fallback</div>}>
          <AreaInfoContent selection={emptySelection} />
        </Suspense>,
      );

      expect(screen.queryByText('app fallback')).not.toBeInTheDocument();
      expect(screen.queryByText('late card')).not.toBeInTheDocument();
      expect(screen.getByTestId('download-button')).toBeInTheDocument();

      isReady = true;
      await act(async () => resolve());

      expect(screen.getByText('late card')).toBeInTheDocument();
    });
  });
});
