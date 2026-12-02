import { useState } from 'react';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { RasterMappingRowDetails } from 'pages/AdminPortal/DatasetsMappingsStep/RasterMappingRowDetails';
import type { DetailOptionMap, RowDetails } from 'hooks/useRasterMappingStep';
import { useApiQueries } from 'hooks/useApiQueries';
import { useStorageConfig } from 'hooks/useStorageConfig';

// SP-6043: with two rows expanded on the raster Mappings step, files added through the second
// row's "Additional resources" box ended up in the first row. These tests render two real row
// details panels (real AdditionalResourcesUpload, FileUploadBox and useAdditionalResourceUpload);
// only the network and the PrimeReact dropdown are stubbed.

// AutocompleteDropdown wraps PrimeReact's AutoComplete and plays no part in uploads.
jest.mock('components/AutocompleteDropdown/AutocompleteDropdown', () => {
  const Mock = () => <div data-testid="sh-autocomplete-dropdown" />;
  Mock.displayName = 'AutocompleteDropdown';
  return { AutocompleteDropdown: Mock };
});

// Resource names come from the upload response here, so the /files/<id> lookups return nothing.
jest.mock('hooks/useApiQueries', () => ({
  useApiQueries: jest.fn(),
}));

jest.mock('hooks/useStorageConfig', () => ({
  useStorageConfig: jest.fn(),
}));

jest.mock('configuration/api', () => ({
  BACKEND_BASE_URL: 'http://mocked-backend',
}));

jest.mock('../../../../../src/auth/tokenStore', () => ({
  getToken: jest.fn().mockReturnValue('mocked-token'),
}));

// ---------------------------------------------------------------------------
// Network: one fake XMLHttpRequest per uploaded file, held open until the test completes it,
// so the "Uploading: …" progress can be checked before the file is added to the list.
// ---------------------------------------------------------------------------

interface FakeXhr {
  open: jest.Mock;
  setRequestHeader: jest.Mock;
  send: jest.Mock;
  upload: { addEventListener: jest.Mock };
  onreadystatechange: (() => void) | null;
  readyState: number;
  status: number;
  responseText: string;
  complete: () => void;
}

const originalXhr = global.XMLHttpRequest;
let xhrs: FakeXhr[] = [];

function installFakeXhr() {
  xhrs = [];
  const XhrCtor = jest.fn(() => {
    const id = `file-${xhrs.length + 1}`;
    let sentFile: File | null = null;
    const xhr: FakeXhr = {
      open: jest.fn(),
      setRequestHeader: jest.fn(),
      send: jest.fn((body: FormData) => {
        sentFile = body.get('file') as File;
      }),
      upload: { addEventListener: jest.fn() },
      onreadystatechange: null,
      readyState: 1,
      status: 0,
      responseText: '',
      complete() {
        xhr.readyState = originalXhr.DONE;
        xhr.status = 200;
        xhr.responseText = JSON.stringify({ id, name: sentFile?.name });
        xhr.onreadystatechange?.();
      },
    };
    xhrs.push(xhr);
    return xhr;
  }) as unknown as typeof XMLHttpRequest & { DONE: number };
  // useAdditionalResourceUpload compares readyState with the static XMLHttpRequest.DONE.
  (XhrCtor as { DONE: number }).DONE = originalXhr.DONE;
  global.XMLHttpRequest = XhrCtor;
}

// ---------------------------------------------------------------------------
// Two expanded rows, as in the ticket's recording: row 1 is a Silt layer, row 2 a pH layer.
// ---------------------------------------------------------------------------

const COLUMNS = ['Silt', 'pH'] as const;
type Column = (typeof COLUMNS)[number];

const EMPTY_DETAILS: RowDetails = { laboratoryMethod: null };
const DETAIL_OPTIONS: DetailOptionMap = { laboratoryMethod: [] };

function TwoExpandedRows({ onAdditionalResourcesChange }: { onAdditionalResourcesChange: jest.Mock }) {
  // Stands in for useRasterMappingStep's per-column additionalResources state.
  const [resources, setResources] = useState<Record<string, { file_id: string }[]>>({ Silt: [], pH: [] });

  return (
    <>
      {COLUMNS.map(column => (
        <section key={column} data-column={column}>
          <RasterMappingRowDetails
            columnName={column}
            details={EMPTY_DETAILS}
            detailOptions={DETAIL_OPTIONS}
            referencePeriodStart={null}
            referencePeriodStop={null}
            referencePeriodErrors={{ start: false, stop: false }}
            layerDescription={null}
            additionalResources={resources[column]}
            onDetailChange={jest.fn()}
            onReferencePeriodStartChange={jest.fn()}
            onReferencePeriodStopChange={jest.fn()}
            onLayerDescriptionChange={jest.fn()}
            onAdditionalResourcesChange={(columnName, value) => {
              onAdditionalResourcesChange(columnName, value);
              setResources(prev => ({ ...prev, [columnName]: value }));
            }}
          />
        </section>
      ))}
    </>
  );
}

function renderTwoExpandedRows() {
  const onAdditionalResourcesChange = jest.fn();
  render(<TwoExpandedRows onAdditionalResourcesChange={onAdditionalResourcesChange} />);
  const rows = Object.fromEntries(
    COLUMNS.map(column => [column, document.querySelector<HTMLElement>(`[data-column="${column}"]`)!]),
  ) as Record<Column, HTMLElement>;
  return { rows, onAdditionalResourcesChange };
}

/** The row (column name) an element is rendered in. */
function rowOf(element: Element | null | undefined) {
  return element?.closest('[data-column]')?.getAttribute('data-column') ?? null;
}

const FILE_NAMES = ['manual.pdf', 'notes.txt'];

function makeFiles() {
  return [new File(['pdf'], 'manual.pdf', { type: 'application/pdf' }), new File(['txt'], 'notes.txt', { type: 'text/plain' })];
}

/** Names of the files shown in a row's "Added resources" list. */
function addedResourcesIn(row: HTMLElement) {
  return FILE_NAMES.filter(name => within(row).queryByText(name) !== null);
}

/** Finishes every pending upload and waits until both files reached onAdditionalResourcesChange. */
async function finishUploads(onAdditionalResourcesChange: jest.Mock) {
  await act(async () => {
    xhrs.forEach(xhr => xhr.complete());
  });
  await waitFor(() => expect(onAdditionalResourcesChange).toHaveBeenCalledTimes(2));
}

describe('AdditionalResourcesUpload with two rows expanded at the same time (SP-6043)', () => {
  beforeEach(() => {
    installFakeXhr();
    (useApiQueries as jest.Mock).mockReturnValue([]);
    (useStorageConfig as jest.Mock).mockReturnValue({
      storageConfig: { storageMode: 'local', maxUploadSizeMB: 500 },
      isLoading: false,
      isError: false,
    });
  });

  afterEach(() => {
    global.XMLHttpRequest = originalXhr;
    jest.clearAllMocks();
  });

  it("points each row's upload box at that row's own file input", () => {
    renderTwoExpandedRows();

    const boxes = screen.getAllByTestId('sh-ui-fileuploadbox') as HTMLLabelElement[];

    // Clicking a <label> clicks its control. With a `for` attribute, the control is the FIRST
    // element in the page with that id, not the input inside the label.
    expect(boxes.map(box => rowOf(box.control))).toEqual(['Silt', 'pH']);
  });

  it('adds files picked with "browse" in row 2 to row 2, not row 1', async () => {
    const { rows, onAdditionalResourcesChange } = renderTwoExpandedRows();

    // The browser opens the file picker of whichever file input receives the click.
    const inputsThatGotTheClick: HTMLInputElement[] = [];
    const recordFileInputClick = (event: Event) => {
      if (event.target instanceof HTMLInputElement && event.target.type === 'file') inputsThatGotTheClick.push(event.target);
    };
    document.addEventListener('click', recordFileInputClick, true);
    fireEvent.click(within(rows.pH).getByText('browse'));
    document.removeEventListener('click', recordFileInputClick, true);
    expect(inputsThatGotTheClick).toHaveLength(1);

    // The user picks two files in that picker.
    await act(async () => {
      fireEvent.change(inputsThatGotTheClick[0], { target: { files: makeFiles() } });
    });
    const uploadingShownIn = FILE_NAMES.map(name => rowOf(screen.getByText(`Uploading: ${name}`)));

    await finishUploads(onAdditionalResourcesChange);

    expect({
      filePickerOpenedForRow: rowOf(inputsThatGotTheClick[0]),
      uploadingShownIn,
      onAdditionalResourcesChangeCalls: onAdditionalResourcesChange.mock.calls,
      addedResources: { Silt: addedResourcesIn(rows.Silt), pH: addedResourcesIn(rows.pH) },
    }).toEqual({
      filePickerOpenedForRow: 'pH',
      uploadingShownIn: ['pH', 'pH'],
      onAdditionalResourcesChangeCalls: [
        ['pH', [{ file_id: 'file-1' }]],
        ['pH', [{ file_id: 'file-1' }, { file_id: 'file-2' }]],
      ],
      addedResources: { Silt: [], pH: FILE_NAMES },
    });
  });

  it('adds files dropped on row 2 to row 2, not row 1', async () => {
    const { rows, onAdditionalResourcesChange } = renderTwoExpandedRows();

    await act(async () => {
      fireEvent.drop(within(rows.pH).getByTestId('sh-ui-fileuploadbox'), {
        dataTransfer: { files: makeFiles(), items: [], getData: () => '' },
      });
    });
    const uploadingShownIn = FILE_NAMES.map(name => rowOf(screen.getByText(`Uploading: ${name}`)));

    await finishUploads(onAdditionalResourcesChange);

    expect({
      uploadingShownIn,
      onAdditionalResourcesChangeCalls: onAdditionalResourcesChange.mock.calls,
      addedResources: { Silt: addedResourcesIn(rows.Silt), pH: addedResourcesIn(rows.pH) },
    }).toEqual({
      uploadingShownIn: ['pH', 'pH'],
      onAdditionalResourcesChangeCalls: [
        ['pH', [{ file_id: 'file-1' }]],
        ['pH', [{ file_id: 'file-1' }, { file_id: 'file-2' }]],
      ],
      addedResources: { Silt: [], pH: FILE_NAMES },
    });
  });
});
