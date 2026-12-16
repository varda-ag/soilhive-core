import { act, renderHook } from '@testing-library/react';
import { useAccessEmails } from 'hooks/useAccessEmails';

const READ = ['read'] as const;

describe('useAccessEmails', () => {
  it('adds an email trimmed and lowercased, as the server stores it, with the new capabilities', () => {
    const { result } = renderHook(() => useAccessEmails(READ));

    act(() => result.current.handleEmailChange('  Alice@Example.ORG '));
    act(() => result.current.handleAddEmail());

    expect(result.current.accessEmails).toEqual([{ email: 'alice@example.org', capabilities: ['read'] }]);
    expect(result.current.emailInput).toBe('');
  });

  it('refuses an email already on the list, whatever its case', () => {
    const { result } = renderHook(() => useAccessEmails(READ));
    act(() => result.current.setAccessEmails([{ email: 'Alice@example.org', capabilities: ['read'] }]));

    act(() => result.current.handleEmailChange('alice@EXAMPLE.org'));
    act(() => result.current.handleAddEmail());

    expect(result.current.accessEmails).toHaveLength(1);
    expect(result.current.emailError).toBe('This email has already been added');
  });

  it('refuses an invalid email, and says so on blur', () => {
    const { result } = renderHook(() => useAccessEmails(READ));

    act(() => result.current.handleEmailChange('not an email'));
    act(() => result.current.handleEmailBlur());
    expect(result.current.emailError).toBe('Please enter a valid email address');

    act(() => result.current.handleAddEmail());
    expect(result.current.accessEmails).toEqual([]);
  });

  it('removes an email only once confirmed', () => {
    const { result } = renderHook(() => useAccessEmails(READ));
    act(() =>
      result.current.setAccessEmails([
        { email: 'a@x.org', capabilities: ['read'] },
        { email: 'b@x.org', capabilities: ['read'] },
      ]),
    );

    act(() => result.current.handleRequestRemoveEmail('a@x.org'));
    act(() => result.current.handleCancelRemoveEmail());
    expect(result.current.accessEmails).toHaveLength(2);

    act(() => result.current.handleRequestRemoveEmail('a@x.org'));
    act(() => result.current.handleConfirmRemoveEmail());
    expect(result.current.accessEmails).toEqual([{ email: 'b@x.org', capabilities: ['read'] }]);
    expect(result.current.emailToDelete).toBeNull();
  });
});
