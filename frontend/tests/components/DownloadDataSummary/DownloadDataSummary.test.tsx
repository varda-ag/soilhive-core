import { act, render } from '@testing-library/react';
import DownloadDataSummary from 'components/DownloadDataSummary/DownloadDataSummary';
import { __setIsDesktopLayout } from 'hooks/useDevice';

jest.mock('components/Map/SoilhiveSimpleMap', () => {
  const SoilhiveSimpleMap = () => <div>Mock SoilhiveSimpleMap</div>;
  return SoilhiveSimpleMap;
});

jest.mock('../../../src/utilities/environmentVariables', () => ({
  MAPBOX_ACCESS_TOKEN: 'mock_access_token',
}));

jest.mock('react-tooltip', () => ({
  Tooltip: ({ id }: { id: string }) => <div data-testid={`tooltip-${id}`} />,
}));

jest.mock('hooks/useDevice');

describe('DownloadDataSummary', () => {
  beforeEach(() => {
    __setIsDesktopLayout(true);
  });

  it('renders the download data summary (sidebar)', () => {
    const { container, getByText, queryByTestId } = render(
      <DownloadDataSummary
        areaName="France"
        depthRange="0-50cm"
        dataPoints={7367}
        rasterLayers={4}
        filterDescription="pH, Organic Carbon Content"
      />,
    );
    expect(container).toMatchSnapshot();
    expect(container.querySelector('.DownloadDataSummary')).not.toBeNull();
    expect(getByText('France')).not.toBeUndefined();
    expect(queryByTestId('tooltip-soil-samples-tooltip')).not.toBeNull();
  });

  it('renders the download data summary (sidebar) in mobile and tablet', () => {
    __setIsDesktopLayout(false);
    const { container, queryByTestId } = render(
      <DownloadDataSummary
        areaName="France"
        depthRange="0-50cm"
        dataPoints={7367}
        rasterLayers={4}
        filterDescription="pH, Organic Carbon Content"
      />,
    );
    expect(container).toMatchSnapshot();
    expect(queryByTestId('expand-download-data-summary-button')).not.toBeInTheDocument();
    expect(queryByTestId('reduce-download-data-summary-button')).not.toBeInTheDocument();
  });

  it('renders the expanded download data summary (sidebar)', async () => {
    const mockOnExpandClicked = jest.fn();
    const { container, getByTestId } = render(
      <DownloadDataSummary
        areaName="France"
        depthRange="0-50cm"
        dataPoints={7367}
        rasterLayers={4}
        filterDescription="pH, Organic Carbon Content"
        expanded={true}
        onExpandClicked={mockOnExpandClicked}
      />,
    );
    const reduceButton = getByTestId('reduce-download-data-summary-button');
    await act(async () => reduceButton.click());
    expect(mockOnExpandClicked).toHaveBeenCalledWith(false);
    expect(container).toMatchSnapshot();
  });

  it('renders the reduced download data summary (sidebar)', async () => {
    const mockOnExpandClicked = jest.fn();
    const { container, getByTestId } = render(
      <DownloadDataSummary
        areaName="France"
        depthRange="0-50cm"
        dataPoints={7367}
        rasterLayers={4}
        filterDescription="pH, Organic Carbon Content"
        expanded={false}
        onExpandClicked={mockOnExpandClicked}
      />,
    );
    const expandButton = getByTestId('expand-download-data-summary-button');
    await act(async () => expandButton.click());
    expect(mockOnExpandClicked).toHaveBeenCalledWith(true);
    expect(container).toMatchSnapshot();
  });

  it('names the area under the map', () => {
    const { getByText, queryByText } = render(<DownloadDataSummary areaName="Map view" dataPoints={24} rasterLayers={0} />);
    expect(getByText('Map view')).toBeInTheDocument();
    expect(queryByText('Applied Filters')).not.toBeInTheDocument();
  });

  it('lists the Filter description in Applied Filters before the depth range', () => {
    const { getByText } = render(
      <DownloadDataSummary areaName="My map cell" selectionType="h3-cell" depthRange="0-30cm" filterDescription="pH, Trees, 2015-2020" />,
    );
    const description = getByText('pH, Trees, 2015-2020');
    expect(description.compareDocumentPosition(getByText('Depth range')) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('shows Applied Filters with the depth range alone when nothing else is picked', () => {
    const { getByText } = render(<DownloadDataSummary areaName="France" depthRange="0-30cm" filterDescription="" />);
    expect(getByText('Applied Filters')).toBeInTheDocument();
    expect(getByText('0-30cm')).toBeInTheDocument();
  });

  it('renders the download data summary (sidebar) with responsiveness turned off', () => {
    const { container } = render(
      <DownloadDataSummary
        responsive={false}
        areaName="France"
        depthRange="0-50cm"
        dataPoints={7367}
        rasterLayers={4}
        filterDescription="pH, Organic Carbon Content"
        selectionType="country"
      />,
    );
    expect(container).toMatchSnapshot();
    expect(container.querySelector('.DownloadDataSummaryNonResponsive')).not.toBeNull();
  });
});
