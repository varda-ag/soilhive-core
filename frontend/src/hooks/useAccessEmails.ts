import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { isValidEmail } from '../utilities/validation';

export type AccessEmail<C extends string = string> = { email: string; capabilities: C[] };

// A Dataset's or a Plugin's access list while an admin edits it. Nothing is saved here.
// newCapabilities: what a newly added email is granted; loaded emails keep what they have.
export function useAccessEmails<C extends string>(newCapabilities: readonly C[]) {
  const { t } = useTranslation('admin');
  const [emailInput, setEmailInput] = useState('');
  const [emailError, setEmailError] = useState('');
  const [accessEmails, setAccessEmails] = useState<AccessEmail<C>[]>([]);
  const [emailToDelete, setEmailToDelete] = useState<string | null>(null);

  function handleEmailChange(value: string) {
    setEmailInput(value);
    setEmailError('');
  }

  function handleEmailBlur() {
    if (emailInput.trim() && !isValidEmail(emailInput)) {
      setEmailError(t('access_list.email_invalid'));
    }
  }

  function handleAddEmail() {
    // Lowercase, as the server stores it (ADR 0085)
    const email = emailInput.trim().toLowerCase();
    if (!email) return;
    if (!isValidEmail(email)) {
      setEmailError(t('access_list.email_invalid'));
      return;
    }
    if (accessEmails.some(entry => entry.email.toLowerCase() === email)) {
      setEmailError(t('access_list.email_duplicate'));
      return;
    }
    setAccessEmails(prev => [...prev, { email, capabilities: [...newCapabilities] }]);
    setEmailInput('');
    setEmailError('');
  }

  function handleRequestRemoveEmail(email: string) {
    setEmailToDelete(email);
  }

  function handleConfirmRemoveEmail() {
    if (emailToDelete) {
      setAccessEmails(prev => prev.filter(entry => entry.email !== emailToDelete));
    }
    setEmailToDelete(null);
  }

  function handleCancelRemoveEmail() {
    setEmailToDelete(null);
  }

  return {
    emailInput,
    emailError,
    accessEmails,
    setAccessEmails,
    emailToDelete,
    handleEmailChange,
    handleEmailBlur,
    handleAddEmail,
    handleRequestRemoveEmail,
    handleConfirmRemoveEmail,
    handleCancelRemoveEmail,
  };
}

// What AccessList needs, whatever the Capabilities
export type AccessListState = Omit<ReturnType<typeof useAccessEmails>, 'setAccessEmails' | 'accessEmails'> & {
  accessEmails: AccessEmail[];
};
