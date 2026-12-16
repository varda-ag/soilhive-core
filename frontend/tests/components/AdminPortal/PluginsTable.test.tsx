import { fireEvent, render, screen, within } from '@testing-library/react';
import { PluginsTable } from 'components/AdminPortal/PluginsTable/PluginsTable';
import type { Plugin } from 'types/plugins';

// The real Table: PrimeReact re-renders a cell only when its row changes, unless told not to
const connection = (url: string): Plugin => ({ url, enabled: true, mustBeLoggedIn: false, enableACL: false, acl: [] });
const FIRST = connection('https://plugins.example.com/first/mf-manifest.json');
const SECOND = connection('https://plugins.example.com/second/mf-manifest.json');

const switchesOf = (url: string) => within(screen.getByText(url).closest('tr') as HTMLElement).getAllByRole('checkbox');

const props = { isBusy: false, onSetEnabled: jest.fn(), onSetLoginRequired: jest.fn(), onRemove: jest.fn() };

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
});
