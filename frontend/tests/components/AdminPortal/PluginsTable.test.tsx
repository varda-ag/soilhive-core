import { fireEvent, render, screen, within } from '@testing-library/react';
import { PluginsTable } from 'components/AdminPortal/PluginsTable/PluginsTable';
import type { PluginConnectionRow } from 'hooks/usePluginConnections';
import { PluginType } from 'types/plugins';
import type { LoadedPlugin } from 'utilities/moduleFederation';

// The real Table: PrimeReact re-renders a cell only when its row changes, unless told not to
const connection = (url: string, loaded?: Partial<LoadedPlugin>): PluginConnectionRow => ({
  url,
  enabled: true,
  mustBeLoggedIn: false,
  loaded: loaded && {
    pluginId: 'demo',
    name: 'Demo',
    type: PluginType.SINGLE_PAGE,
    hasMapInfoCard: false,
    requiresAuth: false,
    checksAccess: true,
    ...loaded,
  },
});
const FIRST = connection('https://plugins.example.com/first/mf-manifest.json');
const SECOND = connection('https://plugins.example.com/second/mf-manifest.json');

const rowOf = (url: string) => within(screen.getByText(url).closest('tr') as HTMLElement);
const switchesOf = (url: string) => rowOf(url).getAllByRole('checkbox');

const props = {
  accessLists: {},
  isBusy: false,
  onSetEnabled: jest.fn(),
  onSetLoginRequired: jest.fn(),
  onManageAccess: jest.fn(),
  onRemove: jest.fn(),
};

describe('PluginsTable', () => {
  it('calls the latest handler from a row that did not change', () => {
    const before = jest.fn();
    const after = jest.fn();
    const { rerender } = render(<PluginsTable {...props} connections={[FIRST]} onSetEnabled={before} />);
    rerender(<PluginsTable {...props} connections={[FIRST, SECOND]} onSetEnabled={after} />);

    fireEvent.click(switchesOf(FIRST.url)[0]);

    expect(before).not.toHaveBeenCalled();
    expect(after).toHaveBeenCalledWith(FIRST.url, false);
  });

  it('disables the switches of a row that did not change while a change is saved', () => {
    const { rerender } = render(<PluginsTable {...props} connections={[FIRST]} />);
    rerender(<PluginsTable {...props} connections={[FIRST]} isBusy />);

    switchesOf(FIRST.url).forEach(toggle => expect(toggle).toBeDisabled());
  });

  it.each([
    [{ type: PluginType.SINGLE_PAGE }, 'Page'],
    [{ type: PluginType.SINGLE_PAGE, hasMapInfoCard: true }, 'Page + info card'],
    [{ type: PluginType.NEW_TAB }, 'New tab'],
    [{ type: PluginType.MAP_INFO_CARD }, 'Map info card'],
  ])('shows the type of a loaded Plugin %o as %s', (loaded, label) => {
    const row = connection(FIRST.url, loaded);
    render(<PluginsTable {...props} connections={[row]} />);

    expect(rowOf(row.url).getByText(label)).toBeInTheDocument();
  });

  it('explains a missing type and access for a Plugin that did not load', () => {
    const disabled = { ...SECOND, enabled: false };
    render(<PluginsTable {...props} connections={[FIRST, disabled]} />);

    expect(rowOf(FIRST.url).getAllByText("Didn't load on this page")).toHaveLength(2);
    expect(rowOf(disabled.url).getByText('Enable to see its type')).toBeInTheDocument();
    expect(rowOf(disabled.url).getByText('Enable to manage access')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Manage access/ })).not.toBeInTheDocument();
  });

  // Every reason is covered by accessUnavailableReason's own test
  it('says why a Plugin cannot be Restricted, with no way to manage it', () => {
    const row = connection(FIRST.url, { checksAccess: false });
    render(<PluginsTable {...props} connections={[row]} accessLists={{ demo: { restricted: false, emails: [] } }} />);

    expect(rowOf(row.url).getByText('Not available')).toBeInTheDocument();
    expect(rowOf(row.url).getByText("This plugin doesn't check access")).toBeInTheDocument();
    expect(rowOf(row.url).queryByRole('button', { name: /Manage access/ })).not.toBeInTheDocument();
  });

  it('shows Open and opens the access page by pluginId', () => {
    const onManageAccess = jest.fn();
    const row = connection(FIRST.url, {});
    render(
      <PluginsTable
        {...props}
        connections={[row]}
        accessLists={{ demo: { restricted: false, emails: [] } }}
        onManageAccess={onManageAccess}
      />,
    );

    expect(rowOf(row.url).getByText('Open')).toBeInTheDocument();
    fireEvent.click(rowOf(row.url).getByRole('button', { name: /Manage access/ }));

    expect(onManageAccess).toHaveBeenCalledWith('demo');
  });

  it('locks Login required on while the Plugin is Restricted', () => {
    const row = connection(FIRST.url, {});
    render(<PluginsTable {...props} connections={[row]} accessLists={{ demo: { restricted: true, emails: [] } }} />);

    const login = switchesOf(row.url)[1];
    expect(login).toBeChecked();
    expect(login).toBeDisabled();
    expect(rowOf(row.url).getByText('Required while restricted')).toBeInTheDocument();
  });

  it("locks Login required on when the Plugin requires it itself, though it isn't saved", () => {
    const row = connection(FIRST.url, { requiresAuth: true });
    render(<PluginsTable {...props} connections={[row]} />);

    const login = switchesOf(row.url)[1];
    expect(row.mustBeLoggedIn).toBe(false);
    expect(login).toBeChecked();
    expect(login).toBeDisabled();
    expect(rowOf(row.url).getByText('Required by the plugin')).toBeInTheDocument();
  });
});
