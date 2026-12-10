import { useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Tooltip } from 'react-tooltip';

import InfoIcon from 'assets/icons/small-info-icon.svg?react';
import { UserRequestAdminNotes } from 'components/AdminPortal/UserRequestAdminNotes/UserRequestAdminNotes';
import { Button, TextArea } from 'components/UI';
import { ADMIN_MORE_DATA_REQUESTS_QUERY_KEY, type MoreDataRequestRow } from 'hooks/useAdminMoreDataRequests';
import useNotifications from 'hooks/useNotifications';
import { useUserRequestClose } from 'hooks/useUserRequestClose';

import styles from './MoreDataRequestReview.module.scss';

// As in the design
export const CLOSING_MESSAGE_MAX_LENGTH = 180;

interface Props {
  row: MoreDataRequestRow;
  // The notes a save failed on before the row was closed, shown again in place of the saved ones
  unsavedNotes?: string;
  onUnsavedNotesChange?: (rowId: string, notes: string | null) => void;
}

// What a row of the requests for more data shows when it's expanded: what was asked for and why,
// the admins' own notes on it, and, while it's pending, the admin's message and Close
export function MoreDataRequestReview({ row, unsavedNotes, onUnsavedNotesChange }: Props) {
  const { t } = useTranslation('admin');
  const { showNotification } = useNotifications();
  const { close } = useUserRequestClose(row.id);
  const [message, setMessage] = useState('');
  // From the click until the list is read again, so the request can't be closed twice in between
  const [isSaving, setIsSaving] = useState(false);
  // One per row, as several rows can be open at once
  const sentMessageTooltipId = useId();

  const text = (key: string, values?: Record<string, string>) => t(`user_requests.additional_data.review_panel.${key}`, values);

  const handleClose = async () => {
    setIsSaving(true);
    try {
      await close(message);
    } catch (error) {
      // The backend's reason when it refused (a 4xx), e.g. another admin closed it first. Not for a
      // 401, whose text means nothing to the admin, nor for a server error, whose text is no reason.
      const { status, message: reason } = (error ?? {}) as { status?: number; message?: string };
      const isRefusal = !!status && status >= 400 && status < 500 && status !== 401;
      showNotification({
        id: `more-data-request-close-failed-${row.id}`,
        type: 'error',
        title: text('close_failed_title'),
        message: isRefusal && reason ? reason : text('close_failed_message'),
      });
      return;
    } finally {
      // The list has been read again by now, so a closed row no longer shows the button
      setIsSaving(false);
    }
    showNotification({
      id: `more-data-request-closed-${row.id}`,
      type: 'success',
      title: text('closed_title'),
      message: text('closed_message', { name: row.requesterName, location: row.locationName }),
    });
  };

  return (
    <div data-testid="sh-more-data-request-review" className={styles.Review}>
      <dl className={styles.Fields}>
        <div>
          <dt>{text('requested_data')}</dt>
          <dd>{row.requestedData || '—'}</dd>
        </div>
        <div>
          <dt>{text('reason')}</dt>
          <dd>{row.message ?? '—'}</dd>
        </div>
      </dl>

      {row.status === 'withdrawn' && <p className={styles.Note}>{text('withdrawn')}</p>}

      <UserRequestAdminNotes
        requestId={row.id}
        rowId={row.id}
        listedNotes={row.adminNotes}
        listQueryKey={ADMIN_MORE_DATA_REQUESTS_QUERY_KEY}
        unsavedNotes={unsavedNotes}
        onUnsavedNotesChange={onUnsavedNotesChange}
      />

      {row.status === 'finished' && !!row.reason && (
        <dl className={styles.Fields}>
          <div>
            <dt className={styles.LabelWithTooltip}>
              {text('sent_message_label')}
              <span
                className={styles.TooltipIcon}
                data-testid="sh-more-data-request-sent-message-info"
                data-tooltip-id={sentMessageTooltipId}
                data-tooltip-content={text('message_tooltip')}
              >
                <InfoIcon aria-hidden />
              </span>
              <Tooltip id={sentMessageTooltipId} className={styles.Tooltip} place="right" />
            </dt>
            <dd>{row.reason}</dd>
          </div>
        </dl>
      )}

      {row.status === 'pending' && (
        <>
          <TextArea
            className={styles.MessageField}
            name="message"
            label={text('message_label')}
            labelTooltip={text('message_tooltip')}
            labelTooltipPlace="right"
            placeholder={text('message_placeholder')}
            value={message}
            rows={4}
            maxLength={CLOSING_MESSAGE_MAX_LENGTH}
            showCounter
            symbolsLeftText={t('user_requests.symbols_left')}
            isDisabled={isSaving}
            onChange={setMessage}
          />
          <div className={styles.Actions}>
            <Button dataTestId="sh-more-data-request-close" type="primary" isDisabled={isSaving} onClick={handleClose}>
              {text('close')}
            </Button>
          </div>
        </>
      )}
    </div>
  );
}
