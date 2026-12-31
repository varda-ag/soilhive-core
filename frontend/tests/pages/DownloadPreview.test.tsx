import { act, render, screen } from '@testing-library/react';
import DownloadPreview from '../../src/pages/DownloadPreview';
import { useLocation, useNavigate } from 'react-router';
import { __setIsMobileLayout, __resetIsMobileLayout, __setIsMobileDevice, __resetIsMobileDevice } from 'hooks/useDevice';
import { useDownloadPreview } from 'hooks/useDownloadPreview';
import { useSoilData } from 'hooks/useSoilData';
import { useIsSignInRequiredToDownload } from 'hooks/useIsSignInRequiredToDownload';
import { useDataFilterQuery } from 'hooks/useDataFilterQuery';
import { useFilteredCoverageQuery } from 'hooks/useFilteredCoverageQuery';
import DownloadDataSummary from 'components/DownloadDataSummary/DownloadDataSummary';
import DownloadPreviewDataSection from 'components/DownloadPreview/DownloadPreviewDataSection/DownloadPreviewDataSection';

jest.mock('hooks/useDevice');

jest.mock('hooks/useIsSignInRequiredToDownload', () => ({
  useIsSignInRequiredToDownload: jest.fn(),
}));

jest.mock('components/SignInDialog/SignInDialog', () => ({
  SignInDialog: ({ visible }: any) => (visible ? <div data-testid="sign-in-dialog" /> : null),
}));

jest.mock('hooks/useMapLink', () => ({ useMapLinkPath: () => '/?filterId=home-filter&coverageFilterId=home-coverage' }));

jest.mock('hooks/useDataFilterQuery', () => {
  return { useDataFilterQuery: jest.fn().mockReturnValue({ filterId: 'test-filter-id', isLoading: false }) };
});

jest.mock('hooks/useFilteredCoverageQuery', () => {
  return { useFilteredCoverageQuery: jest.fn().mockReturnValue({ data: undefined, isLoading: false }) };
});

jest.mock('hooks/useSoilData', () => {
  return {
    useSoilData: jest.fn().mockReturnValue({ allData: [], isLoading: false, hasMore: false, loadMore: jest.fn(), reset: jest.fn() }),
  };
});

jest.mock('react-router', () => ({
  __esModule: true,
  useNavigate: jest.fn(),
  useSearchParams: jest.fn().mockReturnValue([new Map([])]),
  useLocation: jest.fn(),
}));

jest.mock('components/DownloadDataSummary/DownloadDataSummary', () => {
  const DownloadDataSummary = jest.fn(() => <div>Mock DownloadDataSummary</div>);
  return DownloadDataSummary;
});

jest.mock('components/DownloadPreview/DownloadPreviewDataSection/DownloadPreviewDataSection', () => {
  const DownloadPreviewDataSection = jest.fn(() => <div>Mock DownloadPreviewDataSection</div>);
  return DownloadPreviewDataSection;
});

jest.mock('hooks/useDownloadPreview', () => {
  return {
    useDownloadPreview: jest.fn().mockReturnValue({
      datasetsSummary: {
        globalMinDepth: null,
        globalMaxDepth: null,
      },
      availableFixedDatasets: [{ id: 'test-dataset', soil_properties: ['test-soil-property'] }],
      availabilityFilteredSoilProperties: [{ id: 'test-soil-property' }],
      selectedDatasets: [],
      setSelectedDatasets: jest.fn(),
      geometryFilter: [],
      isLoading: false,
    }),
  };
});

// The sidebar's props on the last render
const lastSummaryProps = () => (DownloadDataSummary as unknown as jest.Mock).mock.lastCall[0];
// The data section's props on the last render
const lastDataSectionProps = () => (DownloadPreviewDataSection as unknown as jest.Mock).mock.lastCall[0];

describe('DownloadPreview', () => {
  const defaultPreview = (useDownloadPreview as jest.Mock)();

  beforeEach(() => {
    (useDownloadPreview as jest.Mock).mockReturnValue(defaultPreview);
    (useDataFilterQuery as jest.Mock).mockReturnValue({ filterId: 'test-filter-id', isLoading: false });
    (useFilteredCoverageQuery as jest.Mock).mockReturnValue({ data: undefined, isLoading: false });
    jest.clearAllMocks();
    (useIsSignInRequiredToDownload as jest.Mock).mockReturnValue(false);
    // Reached from another page of the app, unless a test says otherwise
    (useLocation as jest.Mock).mockReturnValue({ key: 'in-app-entry' });
  });

  afterEach(() => {
    __resetIsMobileLayout();
    __resetIsMobileDevice();
  });

  it('renders download preview page', () => {
    const { container } = render(<DownloadPreview />);
    expect(container).toMatchSnapshot();
  });

  it('disables download button on a phone', () => {
    __setIsMobileDevice(true);
    render(<DownloadPreview />);
    const downloadButton = screen.getByRole('button', { name: /download data/i });
    expect(downloadButton).toBeDisabled();
  });

  it('enables download button in a narrow window on a laptop', () => {
    __setIsMobileLayout(true);
    render(<DownloadPreview />);
    const downloadButton = screen.getByRole('button', { name: /download data/i });
    expect(downloadButton).toBeEnabled();
  });

  it('asks a signed-out visitor to log in instead of navigating, while a signed-in user is required to download', async () => {
    (useIsSignInRequiredToDownload as jest.Mock).mockReturnValue(true);
    const navigateMockFn = jest.fn();
    (useNavigate as jest.Mock).mockReturnValue(navigateMockFn);
    render(<DownloadPreview />);

    const downloadButton = screen.getByRole('button', { name: /download data/i });
    expect(downloadButton).toBeEnabled();
    await act(async () => downloadButton.click());

    // The sign-in comes back to this page, where the signed-in user clicks Download data again
    expect(navigateMockFn).not.toHaveBeenCalled();
    expect(screen.getByTestId('sign-in-dialog')).toBeInTheDocument();
  });

  it('calls navigate when clicking on download button on desktop', async () => {
    const navigateMockFn = jest.fn();
    (useNavigate as jest.Mock).mockReturnValue(navigateMockFn);
    render(<DownloadPreview />);

    const downloadButton = screen.getByRole('button', { name: /download data/i });
    expect(downloadButton).toBeEnabled();
    await act(async () => downloadButton.click());

    expect(navigateMockFn).toHaveBeenCalledWith(expect.objectContaining({ pathname: '/download' }));
    // Nothing was selected on the map, so Download shows the map view too
    expect(navigateMockFn.mock.lastCall[0].search).not.toContain('selectionType');
  });

  it('calls navigate when clicking on the back button', async () => {
    const navigateMockFn = jest.fn();
    (useNavigate as jest.Mock).mockReturnValue(navigateMockFn);
    const { container, getByTestId } = render(<DownloadPreview />);
    expect(container).toMatchSnapshot();
    const backButton = getByTestId('download-preview-back-button');
    await act(async () => backButton.click());
    expect(navigateMockFn).toHaveBeenCalledWith(-1);
  });

  it('goes to the map, as its Map link has it, on Back when no page of the app is behind this one, as after a sign-in', async () => {
    (useLocation as jest.Mock).mockReturnValue({ key: 'default' });
    const navigateMockFn = jest.fn();
    (useNavigate as jest.Mock).mockReturnValue(navigateMockFn);
    render(<DownloadPreview />);

    await act(async () => screen.getByTestId('download-preview-back-button').click());

    // Not -1: the identity provider's page is behind this one
    expect(navigateMockFn).toHaveBeenCalledWith('/?filterId=home-filter&coverageFilterId=home-coverage');
  });

  it('reads a raster dataset through the preview filter, unsorted', () => {
    const preview = (useDownloadPreview as jest.Mock)();
    (useDownloadPreview as jest.Mock).mockReturnValueOnce({ ...preview, selectedDatasets: ['raster-1'], isSelectedDatasetRaster: true });

    render(<DownloadPreview />);

    expect(useSoilData).toHaveBeenCalledWith(
      expect.objectContaining({ selectedDatasets: ['raster-1'], filterId: 'test-filter-id', sort: undefined }),
    );
  });

  describe('the current selection in the sidebar', () => {
    const selectVectorDataset = () =>
      (useDownloadPreview as jest.Mock).mockReturnValue({
        ...defaultPreview,
        availableFixedDatasets: [
          { id: 'other-dataset', name: 'Other dataset', soil_properties: ['ph'] },
          { id: 'carob', name: 'CAROB', soil_properties: ['ph'] },
        ],
        availabilityFilteredSoilProperties: [{ id: 'ph', property_name: 'pH' }],
        availabilitySelectedFilters: { filter: { parameters: { min_depth: 0, max_depth: 50 } } },
        selectedDatasets: ['carob'],
        isSelectedDatasetRaster: false,
      });

    it("counts the selected dataset's soil samples, by its id, in the coverage of the page's filter", () => {
      selectVectorDataset();
      (useFilteredCoverageQuery as jest.Mock).mockReturnValue({
        data: {
          datasets: [
            { id: 'other-dataset', dataset_layer_count: 7 },
            { id: 'carob', dataset_layer_count: 19 },
          ],
        },
        isLoading: false,
      });

      render(<DownloadPreview />);

      expect(useFilteredCoverageQuery).toHaveBeenLastCalledWith('test-filter-id');
      expect(lastSummaryProps().currentSelection).toEqual({
        datasetName: 'CAROB',
        soilPropertyName: 'pH',
        depth: '0-50 cm',
        period: undefined,
        soilSamples: 19,
        isLoading: false,
      });
    });

    it('counts 0 soil samples when the coverage leaves the selected dataset out', () => {
      selectVectorDataset();
      (useFilteredCoverageQuery as jest.Mock).mockReturnValue({ data: { datasets: [] }, isLoading: false });

      render(<DownloadPreview />);

      expect(lastSummaryProps().currentSelection).toMatchObject({ soilSamples: 0, isLoading: false });
    });

    it('leaves the count unknown, not 0, when the coverage fails to load', () => {
      selectVectorDataset();
      (useFilteredCoverageQuery as jest.Mock).mockReturnValue({ data: undefined, isLoading: false, isError: true });

      render(<DownloadPreview />);

      expect(lastSummaryProps().currentSelection.soilSamples).toBeUndefined();
    });

    it("loads while the page's filter is being made, and asks for no coverage until it is", () => {
      selectVectorDataset();
      (useDataFilterQuery as jest.Mock).mockReturnValue({ filterId: undefined, isLoading: true });

      render(<DownloadPreview />);

      expect(useFilteredCoverageQuery).toHaveBeenLastCalledWith(undefined);
      expect(lastSummaryProps().currentSelection).toMatchObject({ isLoading: true });
    });

    it('loads while the coverage loads', () => {
      selectVectorDataset();
      (useFilteredCoverageQuery as jest.Mock).mockReturnValue({ data: undefined, isLoading: true });

      render(<DownloadPreview />);

      expect(lastSummaryProps().currentSelection).toMatchObject({ isLoading: true });
    });

    it('has none for a raster dataset, which has no soil samples, and asks for no coverage', () => {
      (useDownloadPreview as jest.Mock).mockReturnValue({
        ...defaultPreview,
        availableFixedDatasets: [{ id: 'raster-1', name: 'Raster', soil_properties: [] }],
        selectedDatasets: ['raster-1'],
        isSelectedDatasetRaster: true,
      });

      render(<DownloadPreview />);

      expect(useFilteredCoverageQuery).toHaveBeenLastCalledWith(undefined);
      expect(lastSummaryProps().currentSelection).toBeUndefined();
    });

    it('has none when no dataset is selected', () => {
      render(<DownloadPreview />);

      expect(lastSummaryProps().currentSelection).toBeUndefined();
    });
  });
  describe("the opening Filter's depth", () => {
    const openWith = (parameters: object) =>
      (useDownloadPreview as jest.Mock).mockReturnValue({ ...defaultPreview, availabilitySelectedFilters: { filter: { parameters } } });

    // The dropdown sends min_depth/max_depth, which the API refuses next to depth_ranges
    it('locks the depth dropdown on its depth ranges, named as the export names them', () => {
      openWith({ depth_ranges: [{ min_depth: 200, max_depth: null }, { min_depth: 0, max_depth: 30 }, null] });
      render(<DownloadPreview />);
      expect(lastDataSectionProps().fixedDepth).toBe('0-30 cm, deeper than 200 cm, no recorded depth');
    });

    it('locks it on a min and max depth, a surface min included', () => {
      openWith({ min_depth: 0, max_depth: 30 });
      render(<DownloadPreview />);
      expect(lastDataSectionProps().fixedDepth).toBe('0cm - 30cm');
    });

    it('leaves it free with no depth, or a single bound', () => {
      openWith({});
      render(<DownloadPreview />);
      expect(lastDataSectionProps().fixedDepth).toBeNull();

      openWith({ min_depth: 30 });
      render(<DownloadPreview />);
      expect(lastDataSectionProps().fixedDepth).toBeNull();
    });
  });
});
