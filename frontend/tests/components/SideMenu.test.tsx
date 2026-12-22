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

  it('shows the state it is given and reports its toggle, changing nothing itself', () => {
    const onCollapsedChange = jest.fn();
    const { rerender } = renderMenu({ isCollapsed: true, onCollapsedChange });
    expect(screen.getByTestId('sh-test-menu')).toHaveClass('Collapsed');

    fireEvent.click(toggle());
    expect(onCollapsedChange).toHaveBeenCalledWith(false);
    expect(screen.getByTestId('sh-test-menu')).toHaveClass('Collapsed');

    rerender(
      <MemoryRouter initialEntries={['/profile/saved-searches']}>
        <SideMenu
          testId="sh-test-menu"
          sections={sections}
          logoutText="Logout"
          onLogout={jest.fn()}
          isCollapsed={false}
          onCollapsedChange={onCollapsedChange}
        />
      </MemoryRouter>,
    );
    expect(screen.getByTestId('sh-test-menu')).not.toHaveClass('Collapsed');
    fireEvent.click(toggle());
    expect(onCollapsedChange).toHaveBeenLastCalledWith(true);
  });

  it("says when one of its links is clicked, the open page's too", () => {
    const onNavigate = jest.fn();
    renderMenu({ onNavigate });

    fireEvent.click(screen.getByRole('link', { name: /My data requests/ }));
    fireEvent.click(screen.getByRole('link', { name: /My saved searches/ }));

    expect(onNavigate).toHaveBeenCalledTimes(2);
  });

  it('logs out from its Logout button', () => {
    const onLogout = jest.fn();
    renderMenu({ onLogout });

    fireEvent.click(screen.getByTestId('sh-test-menu-logout'));

    expect(onLogout).toHaveBeenCalledTimes(1);
  });
});
