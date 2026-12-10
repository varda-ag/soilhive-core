import { useCallback, useState } from 'react';
import classnames from 'classnames';

import { Button, Tag } from 'components/UI';
import { formatShortDate, formatTimeOfDay } from 'utilities/date';

import styles from './UserRequestCells.module.scss';

// What the admins' User Request tables share, so each tab looks the same. The user's own tables on
// the profile page use the open rows and the date too.

/** The rows that are open. Several can be, so a message typed in one isn't lost by opening another. */
export function useExpandedRows() {
  const [expandedRows, setExpandedRows] = useState<Record<string, boolean>>({});
  const toggle = useCallback((id: string) => {
    setExpandedRows(({ [id]: isExpanded, ...others }) => (isExpanded ? others : { ...others, [id]: true }));
  }, []);
  return { expandedRows, toggle };
}

// The email under the name, unless the request has no name and the email stands in for it
export function RequesterCell({ name, email }: { name: string; email: string }) {
  return (
    <div className={styles.Requester}>
      <span className={styles.RequesterName}>{name}</span>
      {name !== email && <span className={styles.RequesterEmail}>{email}</span>}
    </div>
  );
}

export function RequestDateCell({ iso }: { iso: string }) {
  return (
    <time className={styles.Date} dateTime={iso}>
      <span>{formatShortDate(iso)}</span>
      <span>{formatTimeOfDay(iso)}</span>
    </time>
  );
}

// An Access Request's Dataset is pending, approved, denied or withdrawn; any other request pending, finished or withdrawn
export type UserRequestTagStatus = 'pending' | 'approved' | 'denied' | 'withdrawn' | 'finished';

export function StatusTag({ status, text }: { status: UserRequestTagStatus; text: string }) {
  return <Tag text={text} className={classnames(styles.Status, styles[status])} />;
}

interface ReviewButtonProps {
  dataTestId: string;
  isExpanded: boolean;
  text: string;
  onClick: () => void;
}

export function ReviewButton({ dataTestId, isExpanded, text, onClick }: ReviewButtonProps) {
  return (
    <Button
      dataTestId={dataTestId}
      className={styles.ReviewButton}
      type={isExpanded ? 'tertiary' : 'secondary'}
      size="tiny"
      ariaExpanded={isExpanded}
      onClick={onClick}
    >
      {text}
    </Button>
  );
}
