import { useTranslation } from 'react-i18next';
import classnames from 'classnames';

import ArrowIcon from 'assets/icons/arrow-down-icon.svg?react';
import TrashIcon from 'assets/icons/trash-icon.svg?react';
import { Tag } from 'components/UI';

import styles from './MyUserRequestCells.module.scss';

// What the tables of the user's own requests share, so each tab looks the same. Each table also
// takes the stylesheet's Table and TableColumn classes.

interface ExpandButtonProps {
  reason: string | null;
  isExpanded: boolean;
  onToggle: () => void;
}

// Opens a row on the admin's message. Greyed out when there is none.
export function ExpandButton({ reason, isExpanded, onToggle }: ExpandButtonProps) {
  const { t } = useTranslation('profile');
  const hasMessage = !!reason?.trim();
  const isOpen = hasMessage && isExpanded;
  const label = !hasMessage ? 'no_message' : isOpen ? 'hide_message' : 'show_message';

  return (
    <button
      type="button"
      data-testid="sh-my-user-request-expand"
      className={classnames(styles.ExpandButton, { [styles.Expanded]: isOpen })}
      disabled={!hasMessage}
      aria-expanded={hasMessage ? isOpen : undefined}
      aria-label={t(`data_requests.${label}`)}
      title={t(`data_requests.${label}`)}
      onClick={onToggle}
    >
      <ArrowIcon />
    </button>
  );
}

// What the user sees of a request's status: an Access Request's Dataset pending, approved or denied,
// any other request pending or closed (finished)
export type MyUserRequestTagStatus = 'pending' | 'approved' | 'denied' | 'finished';

export function StatusTag({ status, text }: { status: MyUserRequestTagStatus; text: string }) {
  return <Tag text={text} className={classnames(styles.Status, styles[status])} />;
}

export function DeleteButton({ onClick }: { onClick: () => void }) {
  const { t } = useTranslation('profile');

  return (
    <button
      type="button"
      data-testid="sh-my-user-request-delete"
      className={styles.DeleteButton}
      aria-label={t('data_requests.delete')}
      title={t('data_requests.delete')}
      onClick={onClick}
    >
      <TrashIcon />
    </button>
  );
}

// What an open row shows below it
export function AdminMessage({ reason }: { reason: string | null }) {
  const { t } = useTranslation('profile');

  return (
    <div className={styles.Message} data-testid="sh-my-user-request-message">
      <p className={styles.MessageTitle}>{t('data_requests.message_from_admin')}</p>
      <p className={styles.MessageText}>{reason}</p>
    </div>
  );
}
