import fs from 'node:fs';
import path from 'node:path';
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import i18next from 'i18next';
import { initReactI18next } from 'react-i18next';
import { Plugins } from 'pages/AdminPortal/Plugins/Plugins';
import useTheme from 'hooks/useTheme';
import useNotifications from 'hooks/useNotifications';
import { ConfigNotWritableError } from 'hooks/useConfig';
import { pluginAccessPath } from 'configuration/admin';
import { checkRemote, type LoadedPlugin, type RemoteCheck } from 'utilities/moduleFederation';
import { PluginType, type Plugin, type PluginAccessList, type RemotePlugin } from 'types/plugins';
import { useRequest } from '../../../src/api-client';

// The real react-i18next, so the refusals show their plugin ids and names
jest.unmock('react-i18next');

jest.mock('hooks/useTheme', () => ({ __esModule: true, default: jest.fn() }));
jest.mock('hooks/useNotifications', () => ({ __esModule: true, default: jest.fn() }));
jest.mock('hooks/useRemotes', () => ({ __esModule: true, default: () => ({ isLoadingRemotes: false }) }));
jest.mock('../../../src/api-client', () => ({ useRequest: jest.fn() }));
const mockNavigate = jest.fn();
jest.mock('react-router', () => ({ ...jest.requireActual('react-router'), useNavigate: () => mockNavigate }));
// The access list the backend holds per pluginId; open when not listed
let mockAccessLists: Record<string, PluginAccessList> = {};
const mockAccessListOf = (pluginId: string) => mockAccessLists[pluginId] ?? { restricted: false, emails: [] };
jest.mock('@tanstack/react-query', () => ({
  ...jest.requireActual('@tanstack/react-query'),
  useQueryClient: () => ({ fetchQuery: ({ queryFn }: { queryFn: () => unknown }) => queryFn() }),
}));
jest.mock('hooks/usePluginAccessList', () => ({
  ...jest.requireActual('hooks/usePluginAccessList'),
  usePluginAccessLists: (pluginIds: string[]) => Object.fromEntries(pluginIds.map(pluginId => [pluginId, mockAccessListOf(pluginId)])),
}));
// Stands in for the tab's record of every module that loaded, by url
const mockLoadedIds = new Map<string, LoadedPlugin>();
jest.mock('utilities/moduleFederation', () => ({
  checkRemote: jest.fn(),
  getLoadedPlugin: (url: string) => mockLoadedIds.get(url),
  toAbsoluteUrl: (url: string) => new URL(url, window.location.href).href,
}));

jest.mock('components/Dialog/Dialog', () => ({
  Dialog: ({ header, primaryText, secondaryText, isLoading, isPrimaryDisabled, onPrimary, onSecondary, children }: any) => (
    <div data-testid="mock-dialog" data-header={header} data-loading={isLoading}>
      <div data-testid="dialog-content">{children}</div>
      <button onClick={onSecondary}>{secondaryText}</button>
      <button disabled={isPrimaryDisabled} onClick={onPrimary}>
        {primaryText}
      </button>
    </div>
  ),
}));

// One row per connection, each cell its column's template
jest.mock('components/Table/Table', () => ({
  Table: ({ value, columns }: any) => (
    <table>
      <tbody>
        {value.map((row: any) => (
          <tr key={row.url}>
            {columns.map((column: any) => (
              <td key={column.value}>{column.bodyTemplate ? column.bodyTemplate(row) : row[column.value]}</td>
            ))}
          </tr>
        ))}
      </tbody>
    </table>
  ),
}));

const ACCESS_UNKNOWN = "The app couldn't check whether this plugin is restricted, so nothing was saved. Try again.";

const admin = JSON.parse(fs.readFileSync(path.join(process.cwd(), 'public', 'locales', 'en', 'admin.json'), 'utf-8'));

const DASHBOARDS = 'https://plugins.example.com/dashboards/mf-manifest.json';
const ZONES = 'https://plugins.example.com/zones/mf-manifest.json';
const NEW = 'https://plugins.example.com/new/mf-manifest.json';

const connection = (url: string, overrides: Partial<Plugin> = {}): Plugin => ({
  url,
  enabled: true,
  mustBeLoggedIn: false,
  ...overrides,
});

const remote = (pluginId: string, name: string, remoteUrl: string): RemotePlugin => ({
  pluginId,
  name,
  type: PluginType.SINGLE_PAGE,
  route: `/${pluginId}`,
  Page: () => null,
  remoteUrl,
});

// What the module tells the app about itself
const recordOf = ({ pluginId, name, type }: RemotePlugin): LoadedPlugin => ({
  pluginId,
  name,
  type,
  hasMapInfoCard: false,
  requiresAuth: false,
  checksAccess: true,
});

const request = jest.fn(async ({ url }: { url: string }) =>
  mockAccessListOf(decodeURIComponent(/\/plugins\/([^/]+)\/entitlements/.exec(url)![1])),
);

const savePlugins = jest.fn();
const showNotification = jest.fn();
const mockTheme = (plugins: Plugin[] | undefined, state: { isLoadingThemeConfig?: boolean; isThemeConfigError?: boolean } = {}) =>
  (useTheme as jest.Mock).mockReturnValue({
    themeConfig: { plugins },
    isLoadingThemeConfig: false,
    isThemeConfigError: false,
    ...state,
    savePlugins,
  });
// Loaded in this tab before the page opened
const mockLoaded = (plugins: RemotePlugin[]) => plugins.forEach(plugin => mockLoadedIds.set(plugin.remoteUrl!, recordOf(plugin)));
// checkRemote answers by url, a url not listed failing, and records what loads as the real one does
const mockChecks = (results: Record<string, RemoteCheck>) =>
  (checkRemote as jest.Mock).mockImplementation(async (url: string) => {
    const result = results[url] ?? { status: 'failed' };
    if (result.status === 'loaded') mockLoadedIds.set(url, recordOf(result.plugin));
    return result;
  });

const urlField = () => screen.getByPlaceholderText('https://plugins.example.com/my-plugin/mf-manifest.json');
const saveButton = () => screen.getByRole('button', { name: 'Save' });
const enabledSwitch = (url: string) => screen.getByRole('checkbox', { name: `Enabled: ${url}` });
const loginSwitch = (url: string) => screen.getByRole('checkbox', { name: `Login required: ${url}` });

const openAddDialog = () => fireEvent.click(screen.getByRole('button', { name: /Add plugin/ }));
const typeUrl = (url: string) => fireEvent.change(urlField(), { target: { value: url } });
const save = () => act(async () => fireEvent.click(saveButton()));

describe('Plugins', () => {
  beforeAll(async () => {
    await i18next.use(initReactI18next).init({
      lng: 'en',
      ns: ['admin'],
      defaultNS: 'admin',
      resources: { en: { admin } },
      interpolation: { escapeValue: false },
      showSupportNotice: false,
    });
  });

  beforeEach(() => {
    mockLoadedIds.clear();
    mockAccessLists = {};
    (useRequest as jest.Mock).mockReturnValue({ request });
    mockTheme([connection(DASHBOARDS), connection(ZONES, { enabled: false, mustBeLoggedIn: true })]);
    mockLoaded([remote('dashboards', 'Dashboards', DASHBOARDS)]);
    (useNotifications as jest.Mock).mockReturnValue({ showNotification });
    savePlugins.mockResolvedValue(undefined);
  });

  afterEach(() => {
    jest.clearAllMocks();
  });

  it('shows that there is no plugin yet, also with no list saved at all', () => {
    mockTheme(undefined);
    render(<Plugins />);

    expect(screen.getByTestId('sh-plugins-empty')).toHaveTextContent('No plugins yet');
    expect(screen.queryByRole('table')).not.toBeInTheDocument();
  });

  it('shows a loader, and takes no change, while the list loads', () => {
    mockTheme(undefined, { isLoadingThemeConfig: true });
    render(<Plugins />);

    expect(screen.getByTestId('sh-plugins-loading')).toBeInTheDocument();
    expect(screen.queryByTestId('sh-plugins-empty')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Add plugin/ })).toBeDisabled();
  });

  it('says the list could not be loaded, rather than that there is none, and takes no change', () => {
    mockTheme([], { isThemeConfigError: true });
    render(<Plugins />);

    expect(screen.getByRole('alert')).toHaveTextContent("Plugins couldn't be loaded");
    expect(screen.getByRole('alert')).toHaveTextContent('Reload the page to try again.');
    expect(screen.queryByTestId('sh-plugins-empty')).not.toBeInTheDocument();
    expect(screen.queryByRole('table')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Add plugin/ })).toBeDisabled();
  });

  it('lists each connection in its order, with its two switches', () => {
    render(<Plugins />);

    expect(screen.getAllByRole('row').map(row => row.querySelector('td')?.textContent)).toEqual([DASHBOARDS, ZONES]);
    expect(enabledSwitch(DASHBOARDS)).toBeChecked();
    expect(loginSwitch(DASHBOARDS)).not.toBeChecked();
    expect(enabledSwitch(ZONES)).not.toBeChecked();
    expect(loginSwitch(ZONES)).toBeChecked();
    expect(screen.getByText('Changes reach visitors the next time they load SoilHive.')).toBeInTheDocument();
  });

  it('links to the plugins documentation in a new tab', () => {
    render(<Plugins />);

    const link = screen.getByRole('link', { name: 'How plugins work' });
    expect(link).toHaveAttribute('href', 'https://github.com/varda-ag/soilhive-core/blob/main/docs/plugins.md');
    expect(link).toHaveAttribute('target', '_blank');
  });

  describe('type and access', () => {
    const rowOf = (url: string) => within(screen.getByText(url).closest('tr') as HTMLElement);

    it("shows each loaded Plugin's type and access, and says why the others have none", async () => {
      mockAccessLists = { dashboards: { restricted: true, emails: ['a@x.org', 'b@x.org'] } };
      render(<Plugins />);

      expect(rowOf(DASHBOARDS).getByText('Page')).toBeInTheDocument();
      expect(await rowOf(DASHBOARDS).findByText('Restricted (2)')).toBeInTheDocument();
      expect(rowOf(ZONES).getByText('Enable to see its type')).toBeInTheDocument();
      expect(rowOf(ZONES).getByText('Enable to manage access')).toBeInTheDocument();
    });

    it("opens a Plugin's access page by its id", () => {
      render(<Plugins />);

      fireEvent.click(screen.getByRole('button', { name: 'Manage access to Dashboards' }));

      expect(mockNavigate).toHaveBeenCalledWith(pluginAccessPath('dashboards'));
    });

    it('locks Login required on while the Plugin is Restricted', async () => {
      mockAccessLists = { dashboards: { restricted: true, emails: [] } };
      render(<Plugins />);

      expect(await screen.findByText('Required while restricted')).toBeInTheDocument();
      expect(loginSwitch(DASHBOARDS)).toBeChecked();
      expect(loginSwitch(DASHBOARDS)).toBeDisabled();
    });

    it('says why a Plugin whose id the backend refuses has no access to manage', () => {
      mockLoaded([remote('@acme/dashboards', 'Dashboards', DASHBOARDS)]);
      render(<Plugins />);

      expect(rowOf(DASHBOARDS).getByText("Its id has characters the app can't use")).toBeInTheDocument();
    });
  });

  describe('adding a plugin', () => {
    it('warns that the URL runs its code in this browser, and to add only trusted URLs', () => {
      render(<Plugins />);
      openAddDialog();

      expect(screen.getByTestId('dialog-content')).toHaveTextContent(
        "When Enable is on, Save runs this URL's code in your browser straight away, signed in as you. Once enabled, it runs for every visitor too. Only add URLs you trust.",
      );
    });

    it('saves it at the end of the list once it loads, enabled and open to everyone unless switched', async () => {
      mockChecks({ [NEW]: { status: 'loaded', plugin: remote('new', 'New', NEW) } });
      render(<Plugins />);
      openAddDialog();

      expect(saveButton()).toBeDisabled();
      typeUrl(`  ${NEW} `);
      fireEvent.click(screen.getByRole('checkbox', { name: 'Login required' }));
      await save();

      expect(checkRemote).toHaveBeenCalledWith(NEW);
      expect(savePlugins).toHaveBeenCalledWith([
        connection(DASHBOARDS),
        connection(ZONES, { enabled: false, mustBeLoggedIn: true }),
        connection(NEW, { mustBeLoggedIn: true }),
      ]);
      expect(showNotification).toHaveBeenCalledWith(
        expect.objectContaining({ title: 'Plugin added', message: 'Reload the page to see the change here.', type: 'success' }),
      );
      expect(screen.queryByTestId('mock-dialog')).not.toBeInTheDocument();
    });

    it('saves a Restricted Plugin with login required, whatever the switch says', async () => {
      mockAccessLists = { new: { restricted: true, emails: ['a@x.org'] } };
      mockChecks({ [NEW]: { status: 'loaded', plugin: remote('new', 'New', NEW) } });
      render(<Plugins />);
      openAddDialog();

      typeUrl(NEW);
      await save();

      expect(savePlugins).toHaveBeenCalledWith([
        connection(DASHBOARDS),
        connection(ZONES, { enabled: false, mustBeLoggedIn: true }),
        connection(NEW, { mustBeLoggedIn: true }),
      ]);
    });

    it('refuses it when its access list cannot be read, as login might be required', async () => {
      mockChecks({ [NEW]: { status: 'loaded', plugin: remote('new', 'New', NEW) } });
      request.mockRejectedValueOnce(new TypeError('Failed to fetch'));
      render(<Plugins />);
      openAddDialog();

      typeUrl(NEW);
      await save();

      expect(screen.getByText(ACCESS_UNKNOWN)).toBeInTheDocument();
      expect(savePlugins).not.toHaveBeenCalled();
    });

    it('drops fields the list no longer has when it saves', async () => {
      mockTheme([{ ...connection(DASHBOARDS), enableACL: false, acl: [] } as Plugin]);
      mockChecks({ [NEW]: { status: 'loaded', plugin: remote('new', 'New', NEW) } });
      render(<Plugins />);
      openAddDialog();

      typeUrl(NEW);
      await save();

      expect(savePlugins).toHaveBeenCalledWith([connection(DASHBOARDS), connection(NEW)]);
    });

    it('refuses a URL already in the list without loading it', async () => {
      render(<Plugins />);
      openAddDialog();

      typeUrl(ZONES);
      await save();

      expect(screen.getByText('This URL is already in the list.')).toBeInTheDocument();
      expect(checkRemote).not.toHaveBeenCalled();
      expect(savePlugins).not.toHaveBeenCalled();
    });

    it.each([
      [
        'that does not load',
        { status: 'failed' },
        "No plugin could be loaded from this URL. Check that it points to the plugin's mf-manifest.json and that the plugin's server is running.",
      ],
      [
        'that is missing required fields',
        { status: 'invalid', missingFields: ['pluginId', 'route'] },
        "This isn't a SoilHive plugin: it is missing pluginId, route.",
      ],
      [
        'whose id an enabled plugin loaded in this tab already has',
        { status: 'loaded', plugin: remote('dashboards', 'Dashboards copy', NEW) },
        'Plugin id "dashboards" is already used by "Dashboards".',
      ],
    ])('refuses a plugin %s, saying why under the field', async (_label, result, message) => {
      mockChecks({ [NEW]: result as RemoteCheck });
      render(<Plugins />);
      openAddDialog();

      typeUrl(NEW);
      await save();

      expect(screen.getByText(message)).toBeInTheDocument();
      expect(savePlugins).not.toHaveBeenCalled();
      expect(screen.getByTestId('mock-dialog')).toBeInTheDocument();

      typeUrl(`${NEW}?v=2`);
      expect(screen.queryByText(message)).not.toBeInTheDocument();
    });

    it('takes an id that only a disabled plugin has', async () => {
      mockTheme([connection(DASHBOARDS, { enabled: false })]);
      mockChecks({ [NEW]: { status: 'loaded', plugin: remote('dashboards', 'Dashboards copy', NEW) } });
      render(<Plugins />);
      openAddDialog();

      typeUrl(NEW);
      await save();

      expect(savePlugins).toHaveBeenCalledWith([connection(DASHBOARDS, { enabled: false }), connection(NEW)]);
    });

    it('adds one turned off without loading it, so no id is checked against the enabled ones', async () => {
      render(<Plugins />);
      openAddDialog();

      typeUrl(NEW);
      fireEvent.click(screen.getByRole('checkbox', { name: 'Enable' }));
      await save();

      expect(checkRemote).not.toHaveBeenCalled();
      expect(savePlugins).toHaveBeenCalledWith([
        connection(DASHBOARDS),
        connection(ZONES, { enabled: false, mustBeLoggedIn: true }),
        connection(NEW, { enabled: false }),
      ]);
      expect(showNotification).toHaveBeenCalledWith(expect.objectContaining({ title: 'Plugin added', type: 'success' }));
    });

    it('still refuses a URL already in the list when turned off', async () => {
      render(<Plugins />);
      openAddDialog();

      typeUrl(DASHBOARDS);
      fireEvent.click(screen.getByRole('checkbox', { name: 'Enable' }));
      await save();

      expect(screen.getByText('This URL is already in the list.')).toBeInTheDocument();
      expect(savePlugins).not.toHaveBeenCalled();
    });

    it('keeps the dialog open when the request fails, leaving the request to report it', async () => {
      mockChecks({ [NEW]: { status: 'loaded', plugin: remote('new', 'New', NEW) } });
      savePlugins.mockRejectedValue({ status: 403, message: 'Forbidden' });
      render(<Plugins />);
      openAddDialog();

      typeUrl(NEW);
      await save();

      expect(screen.getByTestId('mock-dialog')).toBeInTheDocument();
      expect(showNotification).not.toHaveBeenCalled();
    });

    it('leaves a refused theme save to the theme, which reports it', async () => {
      mockChecks({ [NEW]: { status: 'loaded', plugin: remote('new', 'New', NEW) } });
      savePlugins.mockRejectedValue(new ConfigNotWritableError('theme'));
      render(<Plugins />);
      openAddDialog();

      typeUrl(NEW);
      await save();

      expect(screen.getByTestId('mock-dialog')).toBeInTheDocument();
      expect(showNotification).not.toHaveBeenCalled();
    });

    it('reports any other error, keeping the dialog open', async () => {
      (checkRemote as jest.Mock).mockRejectedValue(new Error('Invalid entry'));
      render(<Plugins />);
      openAddDialog();

      typeUrl(NEW);
      await save();

      expect(screen.getByTestId('mock-dialog')).toHaveAttribute('data-loading', 'false');
      expect(showNotification).toHaveBeenCalledWith(
        expect.objectContaining({ title: 'Something went wrong', message: 'Invalid entry', type: 'error' }),
      );
      expect(savePlugins).not.toHaveBeenCalled();
    });
  });

  describe('the Enabled switch', () => {
    it('checks that the plugin loads before turning it on, and takes no other change meanwhile', async () => {
      let answer: (result: unknown) => void = () => {};
      (checkRemote as jest.Mock).mockReturnValue(new Promise(resolve => (answer = resolve)));
      render(<Plugins />);

      fireEvent.click(enabledSwitch(ZONES));

      expect(checkRemote).toHaveBeenCalledWith(ZONES);
      expect(enabledSwitch(ZONES)).toBeChecked();
      expect(enabledSwitch(DASHBOARDS)).toBeDisabled();
      expect(loginSwitch(ZONES)).toBeDisabled();

      await act(async () => answer({ status: 'loaded', plugin: remote('zones', 'Zones', ZONES) }));

      expect(savePlugins).toHaveBeenCalledWith([connection(DASHBOARDS), connection(ZONES, { mustBeLoggedIn: true })]);
      expect(showNotification).toHaveBeenCalledWith(expect.objectContaining({ title: 'Plugin updated', type: 'success' }));
      expect(enabledSwitch(DASHBOARDS)).toBeEnabled();
    });

    it('turns on a Restricted Plugin with login required', async () => {
      mockTheme([connection(ZONES, { enabled: false })]);
      mockAccessLists = { zones: { restricted: true, emails: [] } };
      mockChecks({ [ZONES]: { status: 'loaded', plugin: remote('zones', 'Zones', ZONES) } });
      render(<Plugins />);

      await act(async () => fireEvent.click(enabledSwitch(ZONES)));

      expect(savePlugins).toHaveBeenCalledWith([connection(ZONES, { mustBeLoggedIn: true })]);
    });

    it('stays off and says why when its access list cannot be read, leaving the request quiet', async () => {
      mockTheme([connection(ZONES, { enabled: false })]);
      mockChecks({ [ZONES]: { status: 'loaded', plugin: remote('zones', 'Zones', ZONES) } });
      request.mockRejectedValueOnce({ status: 500, message: 'Internal Server Error' });
      render(<Plugins />);

      await act(async () => fireEvent.click(enabledSwitch(ZONES)));

      expect(request).toHaveBeenCalledWith(expect.objectContaining({ showErrorNotification: false }));
      expect(savePlugins).not.toHaveBeenCalled();
      expect(enabledSwitch(ZONES)).not.toBeChecked();
      expect(showNotification).toHaveBeenCalledWith(
        expect.objectContaining({ title: 'Plugin not enabled', message: ACCESS_UNKNOWN, type: 'error' }),
      );
    });

    it('turns on a plugin whose id the backend refuses without reading its access list, which it cannot have', async () => {
      mockTheme([connection(ZONES, { enabled: false })]);
      mockChecks({ [ZONES]: { status: 'loaded', plugin: remote('@acme/zones', 'Zones', ZONES) } });
      render(<Plugins />);

      await act(async () => fireEvent.click(enabledSwitch(ZONES)));

      expect(request).not.toHaveBeenCalled();
      expect(savePlugins).toHaveBeenCalledWith([connection(ZONES)]);
    });

    it('stays off and says why when the plugin does not load', async () => {
      mockChecks({});
      render(<Plugins />);

      await act(async () => fireEvent.click(enabledSwitch(ZONES)));

      expect(savePlugins).not.toHaveBeenCalled();
      expect(enabledSwitch(ZONES)).not.toBeChecked();
      expect(showNotification).toHaveBeenCalledWith(
        expect.objectContaining({
          title: 'Plugin not enabled',
          message: expect.stringContaining('No plugin could be loaded from this URL.'),
          type: 'error',
        }),
      );
    });

    it('refuses the id of a plugin added on this page, also after leaving the page and coming back', async () => {
      mockTheme([connection(ZONES, { enabled: false })]);
      mockChecks({ [NEW]: { status: 'loaded', plugin: remote('zones', 'Zones', NEW) } });
      const { unmount } = render(<Plugins />);
      openAddDialog();
      typeUrl(NEW);
      await save();
      unmount();

      mockTheme([connection(ZONES, { enabled: false }), connection(NEW)]);
      render(<Plugins />);
      mockChecks({ [ZONES]: { status: 'loaded', plugin: remote('zones', 'Zones again', ZONES) } });
      savePlugins.mockClear();
      await act(async () => fireEvent.click(enabledSwitch(ZONES)));

      expect(savePlugins).not.toHaveBeenCalled();
      expect(showNotification).toHaveBeenCalledWith(
        expect.objectContaining({ title: 'Plugin not enabled', message: 'Plugin id "zones" is already used by "Zones".' }),
      );
    });

    it('loads an enabled plugin not loaded in this tab yet, and refuses its id', async () => {
      // DASHBOARDS failed to load when the page opened, and is up again
      mockLoadedIds.clear();
      mockChecks({
        [ZONES]: { status: 'loaded', plugin: remote('dashboards', 'Zones', ZONES) },
        [DASHBOARDS]: { status: 'loaded', plugin: remote('dashboards', 'Dashboards', DASHBOARDS) },
      });
      render(<Plugins />);

      await act(async () => fireEvent.click(enabledSwitch(ZONES)));

      expect(checkRemote).toHaveBeenCalledWith(DASHBOARDS);
      expect(savePlugins).not.toHaveBeenCalled();
      expect(showNotification).toHaveBeenCalledWith(
        expect.objectContaining({ title: 'Plugin not enabled', message: 'Plugin id "dashboards" is already used by "Dashboards".' }),
      );
    });

    it('skips an enabled plugin that still does not load', async () => {
      mockLoadedIds.clear();
      mockChecks({ [ZONES]: { status: 'loaded', plugin: remote('dashboards', 'Zones', ZONES) } });
      render(<Plugins />);

      await act(async () => fireEvent.click(enabledSwitch(ZONES)));

      expect(checkRemote).toHaveBeenCalledWith(DASHBOARDS);
      expect(savePlugins).toHaveBeenCalledWith([connection(DASHBOARDS), connection(ZONES, { mustBeLoggedIn: true })]);
    });

    it('turns a plugin off without loading it', async () => {
      render(<Plugins />);

      await act(async () => fireEvent.click(enabledSwitch(DASHBOARDS)));

      expect(checkRemote).not.toHaveBeenCalled();
      expect(savePlugins).toHaveBeenCalledWith([
        connection(DASHBOARDS, { enabled: false }),
        connection(ZONES, { enabled: false, mustBeLoggedIn: true }),
      ]);
    });

    it('goes back when the request fails, leaving the request to report it', async () => {
      savePlugins.mockRejectedValue({ status: 403, message: 'Forbidden' });
      render(<Plugins />);

      await act(async () => fireEvent.click(enabledSwitch(DASHBOARDS)));

      expect(enabledSwitch(DASHBOARDS)).toBeChecked();
      expect(enabledSwitch(DASHBOARDS)).toBeEnabled();
      expect(showNotification).not.toHaveBeenCalled();
    });

    it('goes back and reports any other error', async () => {
      (checkRemote as jest.Mock).mockRejectedValue(new Error('Invalid entry'));
      render(<Plugins />);

      await act(async () => fireEvent.click(enabledSwitch(ZONES)));

      expect(enabledSwitch(ZONES)).not.toBeChecked();
      expect(enabledSwitch(ZONES)).toBeEnabled();
      expect(showNotification).toHaveBeenCalledWith(
        expect.objectContaining({ title: 'Something went wrong', message: 'Invalid entry', type: 'error' }),
      );
    });
  });

  it('saves the Login required switch as soon as it is flipped, without loading the plugin', async () => {
    render(<Plugins />);

    await act(async () => fireEvent.click(loginSwitch(DASHBOARDS)));

    expect(checkRemote).not.toHaveBeenCalled();
    expect(savePlugins).toHaveBeenCalledWith([
      connection(DASHBOARDS, { mustBeLoggedIn: true }),
      connection(ZONES, { enabled: false, mustBeLoggedIn: true }),
    ]);
  });

  it('keeps Login required on and says why when the access list cannot be read', async () => {
    mockTheme([connection(DASHBOARDS, { mustBeLoggedIn: true })]);
    request.mockRejectedValueOnce({ status: 500, message: 'Internal Server Error' });
    render(<Plugins />);

    await act(async () => fireEvent.click(loginSwitch(DASHBOARDS)));

    expect(savePlugins).not.toHaveBeenCalled();
    expect(loginSwitch(DASHBOARDS)).toBeChecked();
    expect(showNotification).toHaveBeenCalledWith(
      expect.objectContaining({ title: 'Plugin not updated', message: ACCESS_UNKNOWN, type: 'error' }),
    );
  });

  describe('turning Login required off for an enabled plugin that did not load on this page', () => {
    beforeEach(() => {
      mockLoadedIds.clear();
      mockTheme([connection(DASHBOARDS, { mustBeLoggedIn: true })]);
    });

    it('saves nothing and says why when it still does not load', async () => {
      mockChecks({});
      render(<Plugins />);

      await act(async () => fireEvent.click(loginSwitch(DASHBOARDS)));

      expect(checkRemote).toHaveBeenCalledWith(DASHBOARDS);
      expect(savePlugins).not.toHaveBeenCalled();
      expect(loginSwitch(DASHBOARDS)).toBeChecked();
      expect(showNotification).toHaveBeenCalledWith(
        expect.objectContaining({ title: 'Plugin not updated', message: ACCESS_UNKNOWN, type: 'error' }),
      );
    });

    it('saves nothing when it loads now and is Restricted', async () => {
      mockAccessLists = { dashboards: { restricted: true, emails: ['alice@x.com'] } };
      mockChecks({ [DASHBOARDS]: { status: 'loaded', plugin: remote('dashboards', 'Dashboards', DASHBOARDS) } });
      render(<Plugins />);

      await act(async () => fireEvent.click(loginSwitch(DASHBOARDS)));

      expect(savePlugins).not.toHaveBeenCalled();
      expect(loginSwitch(DASHBOARDS)).toBeChecked();
    });

    it('saves it when it loads now and is open', async () => {
      mockChecks({ [DASHBOARDS]: { status: 'loaded', plugin: remote('dashboards', 'Dashboards', DASHBOARDS) } });
      render(<Plugins />);

      await act(async () => fireEvent.click(loginSwitch(DASHBOARDS)));

      expect(savePlugins).toHaveBeenCalledWith([connection(DASHBOARDS)]);
    });
  });

  it('turns Login required off for a disabled plugin without loading it, as enabling checks it', async () => {
    render(<Plugins />);

    await act(async () => fireEvent.click(loginSwitch(ZONES)));

    expect(checkRemote).not.toHaveBeenCalled();
    expect(savePlugins).toHaveBeenCalledWith([connection(DASHBOARDS), connection(ZONES, { enabled: false })]);
  });

  describe('removing a plugin', () => {
    it('asks first, naming its URL, then saves the list without it', async () => {
      render(<Plugins />);

      fireEvent.click(screen.getByRole('button', { name: `Remove ${DASHBOARDS}` }));

      expect(screen.getByTestId('mock-dialog')).toHaveAttribute('data-header', 'Remove plugin');
      expect(screen.getByTestId('dialog-content').querySelector('strong')).toHaveTextContent(DASHBOARDS);
      expect(savePlugins).not.toHaveBeenCalled();

      await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Remove' })));

      expect(savePlugins).toHaveBeenCalledWith([connection(ZONES, { enabled: false, mustBeLoggedIn: true })]);
      expect(showNotification).toHaveBeenCalledWith(expect.objectContaining({ title: 'Plugin removed', type: 'success' }));
      expect(screen.queryByTestId('mock-dialog')).not.toBeInTheDocument();
    });

    it('reports an error that is not a request error, keeping the dialog open', async () => {
      savePlugins.mockRejectedValue(new Error('Boom'));
      render(<Plugins />);

      fireEvent.click(screen.getByRole('button', { name: `Remove ${DASHBOARDS}` }));
      await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Remove' })));

      expect(screen.getByTestId('mock-dialog')).toHaveAttribute('data-header', 'Remove plugin');
      expect(showNotification).toHaveBeenCalledWith(expect.objectContaining({ title: 'Something went wrong', message: 'Boom' }));
    });

    it('saves nothing when cancelled', () => {
      render(<Plugins />);

      fireEvent.click(screen.getByRole('button', { name: `Remove ${DASHBOARDS}` }));
      fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));

      expect(savePlugins).not.toHaveBeenCalled();
      expect(screen.queryByTestId('mock-dialog')).not.toBeInTheDocument();
    });
  });
});
