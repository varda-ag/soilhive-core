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

const FILTER_GROUPS = {
  dataScope: ['0-50 cm', 'Point', '2015-2026'],
  soilParameters: ['pH', 'Organic Carbon Content'],
  landEnvironment: ['Solisols', 'Trees'],
};

describe('DownloadDataSummary', () => {
  beforeEach(() => {
    __setIsDesktopLayout(true);
  });

  it('renders the download data summary (sidebar)', () => {
    const { container, getByText, queryByTestId } = render(
      <DownloadDataSummary areaName="France" dataPoints={7367} rasterLayers={4} filterGroups={FILTER_GROUPS} />,
    );
    expect(container).toMatchSnapshot();
    expect(container.querySelector('.DownloadDataSummary')).not.toBeNull();
    expect(getByText('France')).not.toBeUndefined();
    expect(queryByTestId('tooltip-soil-samples-tooltip')).not.toBeNull();
  });

  it('renders the download data summary (sidebar) in mobile and tablet', () => {
    __setIsDesktopLayout(false);
    const { container, queryByTestId } = render(
      <DownloadDataSummary areaName="France" dataPoints={7367} rasterLayers={4} filterGroups={FILTER_GROUPS} />,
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
        dataPoints={7367}
        rasterLayers={4}
        filterGroups={FILTER_GROUPS}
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
        dataPoints={7367}
        rasterLayers={4}
        filterGroups={FILTER_GROUPS}
        expanded={false}
        onExpandClicked={mockOnExpandClicked}
      />,
    );
    const expandButton = getByTestId('expand-download-data-summary-button');
    await act(async () => expandButton.click());
    expect(mockOnExpandClicked).toHaveBeenCalledWith(true);
    expect(container).toMatchSnapshot();
  });

  it('shows a dash, not 0, when the current selection has no known count', () => {
    const { getByTestId } = render(<DownloadDataSummary areaName="France" currentSelection={{ datasetName: 'Dataset' }} />);
    expect(getByTestId('current-selection')).toHaveTextContent('Soil Samples–');
  });

  it('shows 0 for a current selection with no soil samples', () => {
    const { getByTestId } = render(<DownloadDataSummary areaName="France" currentSelection={{ datasetName: 'Dataset', soilSamples: 0 }} />);
    expect(getByTestId('current-selection')).toHaveTextContent('Soil Samples0');
  });

  it('titles the area as a drawn polygon and names it under the title', () => {
    const { getByText, queryByText } = render(<DownloadDataSummary areaName="My polygon" dataPoints={24} rasterLayers={0} />);
    expect(getByText('Drawn polygon')).toBeInTheDocument();
    expect(getByText('My polygon')).toBeInTheDocument();
    expect(queryByText('Applied Filters')).not.toBeInTheDocument();
  });

  it("shows one box per filter group, in the order of the map's filter panel", () => {
    const { getByText } = render(<DownloadDataSummary areaName="France" filterGroups={FILTER_GROUPS} />);
    const titles = ['Data Scope', 'Soil Parameters', 'Land & Environment'].map(title => getByText(title));
    expect(titles[0].compareDocumentPosition(titles[1]) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(titles[1].compareDocumentPosition(titles[2]) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(getByText('0-50 cm, Point, 2015-2026')).toBeInTheDocument();
    expect(getByText('pH, Organic Carbon Content')).toBeInTheDocument();
    expect(getByText('Solisols, Trees')).toBeInTheDocument();
  });

  it('shows no box for a group with nothing picked', () => {
    const { getByText, queryByText } = render(
      <DownloadDataSummary areaName="France" filterGroups={{ dataScope: [], soilParameters: ['pH'], landEnvironment: [] }} />,
    );
    expect(getByText('Soil Parameters')).toBeInTheDocument();
    expect(queryByText('Data Scope')).not.toBeInTheDocument();
    expect(queryByText('Land & Environment')).not.toBeInTheDocument();
  });

  it('hides Applied Filters when nothing is picked', () => {
    const { queryByText } = render(
      <DownloadDataSummary areaName="France" filterGroups={{ dataScope: [], soilParameters: [], landEnvironment: [] }} />,
    );
    expect(queryByText('Applied Filters')).not.toBeInTheDocument();
  });

  it('shows the current selection and the soil samples that match it under the total', () => {
    const { getByTestId } = render(
      <DownloadDataSummary
        areaName="France"
        dataPoints={7367}
        currentSelection={{
          datasetName: 'iSDA Africa Field Data',
          soilPropertyName: 'Organic Carbon Content',
          depth: '0-50 cm',
          period: '02-2015 / 05-2025',
          soilSamples: 436,
        }}
      />,
    );
    const selection = getByTestId('current-selection');
    expect(selection).toHaveTextContent('iSDA Africa Field Data');
    expect(selection).toHaveTextContent('Organic Carbon Content');
    expect(selection).toHaveTextContent('0-50 cm Depth');
    expect(selection).toHaveTextContent('02-2015 / 05-2025');
    expect(selection).toHaveTextContent('Soil Samples436');
  });

  it('leaves out the depth and the period when none is picked', () => {
    const { getByTestId } = render(
      <DownloadDataSummary areaName="France" currentSelection={{ datasetName: 'Dataset', soilPropertyName: 'pH', soilSamples: 0 }} />,
    );
    expect(getByTestId('current-selection')).not.toHaveTextContent('Depth');
    expect(getByTestId('current-selection')).toHaveTextContent('Soil Samples0');
  });

  it('has no current selection when none is given', () => {
    const { queryByTestId } = render(<DownloadDataSummary areaName="France" dataPoints={24} />);
    expect(queryByTestId('current-selection')).not.toBeInTheDocument();
  });

  it('renders the download data summary (sidebar) with responsiveness turned off', () => {
    const { container } = render(
      <DownloadDataSummary responsive={false} areaName="France" dataPoints={7367} rasterLayers={4} filterGroups={FILTER_GROUPS} />,
    );
    expect(container).toMatchSnapshot();
    expect(container.querySelector('.DownloadDataSummaryNonResponsive')).not.toBeNull();
  });
});
