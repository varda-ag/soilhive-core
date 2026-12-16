import { act, fireEvent, render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { PluginAccessPage } from 'pages/AdminPortal/PluginAccessPage/PluginAccessPage';
import { ADMIN_PATHS } from 'configuration/admin';
import useNotifications from 'hooks/useNotifications';
import { usePluginConnections, type PluginConnectionRow } from 'hooks/usePluginConnections';
import { pluginAccessListKey, usePluginAccessList, usePluginAccessListMutation } from 'hooks/usePluginAccessList';
import { PluginType, type PluginAccessList } from 'types/plugins';
import type { LoadedPlugin } from 'utilities/moduleFederation';

const mockNavigate = jest.fn();
let mockPluginId = 'demo';
jest.mock('react-router', () => ({
  useParams: () => ({ pluginId: mockPluginId }),
  useNavigate: () => mockNavigate,
  Link: ({ children, to }: any) => <a href={to}>{children}</a>,
}));
jest.mock('../../../src/auth/AuthContextProvider', () => ({ useAuthContext: () => ({ isEmailBasedAuth: true }) }));
jest.mock('hooks/useRemotes', () => ({ __esModule: true, default: () => ({ isLoadingRemotes: false }) }));
jest.mock('hooks/useNotifications', () => ({ __esModule: true, default: jest.fn() }));
jest.mock('hooks/usePluginConnections', () => ({ usePluginConnections: jest.fn() }));
jest.mock('hooks/usePluginAccessList', () => ({
  ...jest.requireActual('hooks/usePluginAccessList'),
  usePluginAccessList: jest.fn(),
  usePluginAccessListMutation: jest.fn(),
}));

jest.mock('components/Dialog/Dialog', () => ({
  Dialog: ({ visible, header, primaryText, secondaryText, onPrimary, onSecondary, children }: any) =>
    visible ? (
      <div data-testid="mock-dialog" data-header={header}>
        {children}
        <button onClick={onSecondary}>{secondaryText}</button>
        <button onClick={onPrimary}>{primaryText}</button>
      </div>
    ) : null,
}));

jest.mock('components/Table/Table', () => ({
  Table: ({ value, columns }: any) => (
    <div data-testid="access-table">
      {value.map((row: any) => (
        <div key={row.email} data-testid="access-row">
          {columns.map((column: any, i: number) => (
            <span key={i}>{column.bodyTemplate ? column.bodyTemplate(row) : row[column.value]}</span>
          ))}
        </div>
      ))}
    </div>
  ),
}));

const PLUGIN_URL = 'https://plugins.example.com/demo/mf-manifest.json';

const row = (loaded: Partial<LoadedPlugin> | null = {}, overrides: Partial<PluginConnectionRow> = {}): PluginConnectionRow => ({
  url: PLUGIN_URL,
  enabled: true,
  mustBeLoggedIn: false,
  loaded: loaded
    ? {
        pluginId: 'demo',
        name: 'Demo',
        type: PluginType.SINGLE_PAGE,
        hasMapInfoCard: false,
        requiresAuth: false,
        checksAccess: true,
        ...loaded,
      }
    : undefined,
  ...overrides,
});

const setLoginRequired = jest.fn();
const mutateAsync = jest.fn();
const showNotification = jest.fn();
const refetch = jest.fn();

const mockConnections = (connections: PluginConnectionRow[], state: { isLoading?: boolean; isBusy?: boolean } = {}) =>
  (usePluginConnections as jest.Mock).mockReturnValue({ connections, isLoading: false, isBusy: false, setLoginRequired, ...state });
const mockList = (data: PluginAccessList | undefined, isLoading = false) =>
  (usePluginAccessList as jest.Mock).mockReturnValue({ data, isLoading, refetch });

let queryClient: QueryClient;
const renderPage = () =>
  render(
    <QueryClientProvider client={queryClient}>
      <PluginAccessPage />
    </QueryClientProvider>,
  );

const radios = () => screen.getAllByRole('radio');
const saveButton = () => screen.getByRole('button', { name: 'Save' });
const addEmail = (email: string) => {
  fireEvent.change(screen.getByPlaceholderText('member@company.com'), { target: { value: email } });
  fireEvent.submit(screen.getByPlaceholderText('member@company.com').closest('form')!);
};
const save = () => act(async () => fireEvent.click(saveButton()));

describe('PluginAccessPage', () => {
  beforeEach(() => {
    mockPluginId = 'demo';
    queryClient = new QueryClient();
    mockConnections([row()]);
    mockList({ restricted: false, emails: [] });
    (usePluginAccessListMutation as jest.Mock).mockReturnValue({ mutateAsync, isPending: false });
    (useNotifications as jest.Mock).mockReturnValue({ showNotification });
    setLoginRequired.mockResolvedValue(true);
    mutateAsync.mockImplementation(async (list: PluginAccessList) => list);
  });

  afterEach(() => jest.clearAllMocks());

  it('shows a loader while the list loads', () => {
    mockList(undefined, true);
    renderPage();

    expect(screen.getByTestId('sh-plugin-access-loading')).toBeInTheDocument();
  });

  // Every reason is covered by accessUnavailableReason's own test
  it('says why a Plugin cannot be Restricted, with no Save', () => {
    mockConnections([row({ checksAccess: false })]);
    renderPage();

    expect(screen.getByRole('alert')).toHaveTextContent("This plugin doesn't check access");
    expect(screen.getByRole('link', { name: 'Back to plugins' })).toHaveAttribute('href', ADMIN_PATHS.PLUGINS);
    expect(screen.queryByRole('button', { name: 'Save' })).not.toBeInTheDocument();
  });

  it('reads no list for a Plugin that did not load: its id is not known', () => {
    mockConnections([row(null)]);
    renderPage();

    expect(screen.getByRole('alert')).toHaveTextContent("This plugin isn't loaded on this page.");
    expect(usePluginAccessList).toHaveBeenCalledWith(undefined);
  });

  it('reads no list for an id the backend refuses, and says why', () => {
    mockPluginId = '@acme/viewer';
    mockConnections([row({ pluginId: '@acme/viewer' })]);
    renderPage();

    expect(screen.getByRole('alert')).toHaveTextContent("This plugin's id can only use letters, digits, dots, hyphens and underscores");
    expect(usePluginAccessList).toHaveBeenCalledWith(undefined);
    expect(screen.queryByRole('button', { name: 'Save' })).not.toBeInTheDocument();
  });

  // Shown as Open, Save would remove the list with no question asked
  it('takes no change when the list fails to load, and tries again', () => {
    mockList(undefined);
    renderPage();

    expect(screen.getByRole('alert')).toHaveTextContent("The access list couldn't be loaded");
    expect(screen.queryByRole('radio')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Save' })).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));

    expect(refetch).toHaveBeenCalled();
  });

  it('shows the saved list of a Restricted Plugin', () => {
    mockList({ restricted: true, emails: ['a@x.org', 'b@x.org'] });
    renderPage();

    expect(radios()[1]).toHaveAttribute('aria-checked', 'true');
    expect(screen.getAllByTestId('access-row')).toHaveLength(2);
    expect(screen.getByText('a@x.org')).toBeInTheDocument();
    expect(screen.getByText('b@x.org')).toBeInTheDocument();
  });

  it('restricts an open Plugin: login required first, then the list, then back to Plugins', async () => {
    renderPage();

    expect(radios()[0]).toHaveAttribute('aria-checked', 'true');
    fireEvent.click(radios()[1]);
    addEmail(' New@X.org ');
    await save();

    expect(setLoginRequired).toHaveBeenCalledWith(PLUGIN_URL, true);
    expect(mutateAsync).toHaveBeenCalledWith({ restricted: true, emails: ['new@x.org'] });
    expect(setLoginRequired.mock.invocationCallOrder[0]).toBeLessThan(mutateAsync.mock.invocationCallOrder[0]);
    expect(queryClient.getQueryData(pluginAccessListKey('demo'))).toEqual({ restricted: true, emails: ['new@x.org'] });
    expect(showNotification).toHaveBeenCalledWith(expect.objectContaining({ title: 'Access saved', type: 'success' }));
    expect(mockNavigate).toHaveBeenCalledWith(ADMIN_PATHS.PLUGINS);
  });

  it('saves an empty Restricted list, which lets no one in', async () => {
    renderPage();

    fireEvent.click(radios()[1]);
    await save();

    expect(mutateAsync).toHaveBeenCalledWith({ restricted: true, emails: [] });
  });

  it('does not save the list when login required could not be saved', async () => {
    setLoginRequired.mockResolvedValue(false);
    renderPage();

    fireEvent.click(radios()[1]);
    await save();

    expect(mutateAsync).not.toHaveBeenCalled();
    expect(mockNavigate).not.toHaveBeenCalled();
  });

  // A disabled one refused as a duplicate stays loaded in the tab
  it('requires login on the enabled connection when a disabled one with the same id has loaded too', async () => {
    mockConnections([row({}, { url: 'https://plugins.example.com/demo-copy/mf-manifest.json', enabled: false }), row()]);
    renderPage();

    fireEvent.click(radios()[1]);
    await save();

    expect(setLoginRequired).toHaveBeenCalledTimes(1);
    expect(setLoginRequired).toHaveBeenCalledWith(PLUGIN_URL, true);
  });

  it('leaves login required alone when it is already on', async () => {
    mockConnections([row({}, { mustBeLoggedIn: true })]);
    renderPage();

    fireEvent.click(radios()[1]);
    await save();

    expect(setLoginRequired).not.toHaveBeenCalled();
    expect(mutateAsync).toHaveBeenCalled();
  });

  it('asks before opening a Plugin whose list has people on it, then clears the list', async () => {
    mockList({ restricted: true, emails: ['a@x.org'] });
    renderPage();

    fireEvent.click(radios()[0]);
    await save();

    expect(mutateAsync).not.toHaveBeenCalled();
    expect(screen.getByTestId('mock-dialog')).toHaveAttribute('data-header', 'Open this plugin?');

    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Open plugin' })));

    expect(setLoginRequired).not.toHaveBeenCalled();
    expect(mutateAsync).toHaveBeenCalledWith({ restricted: false, emails: [] });
  });

  it('opens a Restricted Plugin with an empty list without asking', async () => {
    mockList({ restricted: true, emails: [] });
    renderPage();

    fireEvent.click(radios()[0]);
    await save();

    expect(screen.queryByTestId('mock-dialog')).not.toBeInTheDocument();
    expect(mutateAsync).toHaveBeenCalledWith({ restricted: false, emails: [] });
  });

  it('stays on the page when the save fails, leaving a request error to the request', async () => {
    mutateAsync.mockRejectedValue({ status: 400, message: 'Bad Request' });
    renderPage();

    fireEvent.click(radios()[1]);
    await save();

    expect(showNotification).not.toHaveBeenCalled();
    expect(mockNavigate).not.toHaveBeenCalled();
  });

  it('reports any other error', async () => {
    mutateAsync.mockRejectedValue(new Error('Boom'));
    renderPage();

    fireEvent.click(radios()[1]);
    await save();

    expect(showNotification).toHaveBeenCalledWith(
      expect.objectContaining({ title: 'Something went wrong', message: 'Boom', type: 'error' }),
    );
    expect(mockNavigate).not.toHaveBeenCalled();
  });

  it('goes back to Plugins on Cancel without saving', () => {
    renderPage();

    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));

    expect(mockNavigate).toHaveBeenCalledWith(ADMIN_PATHS.PLUGINS);
    expect(mutateAsync).not.toHaveBeenCalled();
  });
});
