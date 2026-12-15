import fs from 'node:fs';
import path from 'node:path';
import { act, fireEvent, render, screen } from '@testing-library/react';
import i18next from 'i18next';
import { initReactI18next } from 'react-i18next';
import { Plugins } from 'pages/AdminPortal/Plugins/Plugins';
import useTheme from 'hooks/useTheme';
import useRemotes from 'hooks/useRemotes';
import useNotifications from 'hooks/useNotifications';
import { checkRemote } from 'utilities/moduleFederation';
import { PluginType, type Plugin, type RemotePlugin } from 'types/plugins';

// The real react-i18next, so the refusals show their plugin ids and names
jest.unmock('react-i18next');

jest.mock('hooks/useTheme', () => ({ __esModule: true, default: jest.fn() }));
jest.mock('hooks/useRemotes', () => ({ __esModule: true, default: jest.fn() }));
jest.mock('hooks/useNotifications', () => ({ __esModule: true, default: jest.fn() }));
jest.mock('utilities/moduleFederation', () => ({
  checkRemote: jest.fn(),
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

const admin = JSON.parse(fs.readFileSync(path.join(process.cwd(), 'public', 'locales', 'en', 'admin.json'), 'utf-8'));

const DASHBOARDS = 'https://plugins.example.com/dashboards/mf-manifest.json';
const ZONES = 'https://plugins.example.com/zones/mf-manifest.json';
const NEW = 'https://plugins.example.com/new/mf-manifest.json';

const connection = (url: string, overrides: Partial<Plugin> = {}): Plugin => ({
  url,
  enabled: true,
  mustBeLoggedIn: false,
  enableACL: false,
  acl: [],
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

const savePlugins = jest.fn();
const showNotification = jest.fn();
const mockTheme = (plugins: Plugin[] | undefined) => (useTheme as jest.Mock).mockReturnValue({ themeConfig: { plugins }, savePlugins });
const mockLoaded = (plugins: RemotePlugin[]) => (useRemotes as jest.Mock).mockReturnValue({ plugins, isLoadingRemotes: false });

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

  describe('adding a plugin', () => {
    it('saves it at the end of the list once it loads, enabled and open to everyone unless switched', async () => {
      (checkRemote as jest.Mock).mockResolvedValue({ status: 'loaded', plugin: remote('new', 'New', NEW) });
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
      (checkRemote as jest.Mock).mockResolvedValue(result);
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
      (checkRemote as jest.Mock).mockResolvedValue({ status: 'loaded', plugin: remote('dashboards', 'Dashboards copy', NEW) });
      render(<Plugins />);
      openAddDialog();

      typeUrl(NEW);
      await save();

      expect(savePlugins).toHaveBeenCalledWith([connection(DASHBOARDS, { enabled: false }), connection(NEW)]);
    });

    it('keeps the dialog open when the save fails', async () => {
      (checkRemote as jest.Mock).mockResolvedValue({ status: 'loaded', plugin: remote('new', 'New', NEW) });
      savePlugins.mockRejectedValue(new Error('Forbidden'));
      render(<Plugins />);
      openAddDialog();

      typeUrl(NEW);
      await save();

      expect(screen.getByTestId('mock-dialog')).toBeInTheDocument();
      expect(showNotification).not.toHaveBeenCalled();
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

    it('stays off and says why when the plugin does not load', async () => {
      (checkRemote as jest.Mock).mockResolvedValue({ status: 'failed' });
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

    it("refuses the id of a plugin added on this page, which the app hasn't loaded", async () => {
      mockTheme([connection(ZONES, { enabled: false })]);
      mockLoaded([]);
      (checkRemote as jest.Mock).mockResolvedValue({ status: 'loaded', plugin: remote('zones', 'Zones', NEW) });
      const { rerender } = render(<Plugins />);
      openAddDialog();
      typeUrl(NEW);
      await save();

      mockTheme([connection(ZONES, { enabled: false }), connection(NEW)]);
      rerender(<Plugins />);
      (checkRemote as jest.Mock).mockResolvedValue({ status: 'loaded', plugin: remote('zones', 'Zones again', ZONES) });
      savePlugins.mockClear();
      await act(async () => fireEvent.click(enabledSwitch(ZONES)));

      expect(savePlugins).not.toHaveBeenCalled();
      expect(showNotification).toHaveBeenCalledWith(
        expect.objectContaining({ title: 'Plugin not enabled', message: 'Plugin id "zones" is already used by "Zones".' }),
      );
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

    it('goes back when the save fails', async () => {
      savePlugins.mockRejectedValue(new Error('Forbidden'));
      render(<Plugins />);

      await act(async () => fireEvent.click(enabledSwitch(DASHBOARDS)));

      expect(enabledSwitch(DASHBOARDS)).toBeChecked();
      expect(enabledSwitch(DASHBOARDS)).toBeEnabled();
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

    it('saves nothing when cancelled', () => {
      render(<Plugins />);

      fireEvent.click(screen.getByRole('button', { name: `Remove ${DASHBOARDS}` }));
      fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));

      expect(savePlugins).not.toHaveBeenCalled();
      expect(screen.queryByTestId('mock-dialog')).not.toBeInTheDocument();
    });
  });
});
