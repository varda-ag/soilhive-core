import { fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { SideMenu, type SideMenuSection } from 'components/SideMenu/SideMenu';

const Icon = () => <svg />;

const sections: SideMenuSection[] = [
  {
    key: 'data',
    title: 'Data',
    items: [
      { url: '/profile/saved-searches', title: 'My saved searches', Icon },
      { url: '/profile/data-requests', title: 'My data requests', Icon },
    ],
  },
];

const renderMenu = (props: Partial<Parameters<typeof SideMenu>[0]> = {}, path = '/profile/saved-searches') =>
  render(
    <MemoryRouter initialEntries={[path]}>
      <SideMenu testId="sh-test-menu" sections={sections} logoutText="Logout" onLogout={jest.fn()} {...props} />
    </MemoryRouter>,
  );

const toggle = () => screen.getByRole('button', { name: /the menu$/ });

describe('SideMenu', () => {
  it('lists the links of each section under its title, the open page marked', () => {
    renderMenu();

    const nav = screen.getByRole('navigation', { name: 'Data' });
    expect(screen.getByRole('heading', { name: 'Data' })).toBeInTheDocument();
    expect(
      Array.from(nav.querySelectorAll('a')).map(link => [link.querySelector('.LinkTitle')?.textContent, link.getAttribute('href')]),
    ).toEqual([
      ['My saved searches', '/profile/saved-searches'],
      ['My data requests', '/profile/data-requests'],
    ]);
    expect(screen.getByRole('link', { name: 'My saved searches' })).toHaveClass('Active');
    expect(screen.getByRole('link', { name: 'My data requests' })).not.toHaveClass('Active');
  });

  it('collapses to its icons from a button, the links keeping their names', () => {
    renderMenu();

    expect(toggle()).toHaveAccessibleName('Collapse the menu');
    expect(toggle()).toHaveAttribute('aria-expanded', 'true');

    fireEvent.click(toggle());

    expect(screen.getByTestId('sh-test-menu')).toHaveClass('Collapsed');
    expect(toggle()).toHaveAccessibleName('Expand the menu');
    expect(toggle()).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByText('My saved searches')).not.toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'My saved searches' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Logout' })).toBeInTheDocument();
    expect(screen.queryByText('Logout')).not.toBeInTheDocument();

    fireEvent.click(toggle());
    expect(screen.getByText('My saved searches')).toBeInTheDocument();
  });

  it('starts collapsed when asked, follows that until toggled, then keeps the choice', () => {
    const { rerender } = renderMenu({ isCollapsedByDefault: true });
    expect(screen.getByTestId('sh-test-menu')).toHaveClass('Collapsed');

    const rerenderWith = (isCollapsedByDefault: boolean) =>
      rerender(
        <MemoryRouter initialEntries={['/profile/saved-searches']}>
          <SideMenu
            testId="sh-test-menu"
            sections={sections}
            logoutText="Logout"
            onLogout={jest.fn()}
            isCollapsedByDefault={isCollapsedByDefault}
          />
        </MemoryRouter>,
      );

    // E.g. a phone turned sideways into a wider layout
    rerenderWith(false);
    expect(screen.getByTestId('sh-test-menu')).not.toHaveClass('Collapsed');

    fireEvent.click(toggle());
    rerenderWith(false);
    expect(screen.getByTestId('sh-test-menu')).toHaveClass('Collapsed');
  });

  it('logs out from its Logout button', () => {
    const onLogout = jest.fn();
    renderMenu({ onLogout });

    fireEvent.click(screen.getByTestId('sh-test-menu-logout'));

    expect(onLogout).toHaveBeenCalledTimes(1);
  });
});
