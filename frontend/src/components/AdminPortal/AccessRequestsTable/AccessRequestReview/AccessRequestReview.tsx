import { useEffect, useEffectEvent, useId, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router';
import { Trans, useTranslation } from 'react-i18next';
import { Tooltip } from 'react-tooltip';

import CopyIcon from 'assets/icons/small-copy-icon.svg?react';
import InfoIcon from 'assets/icons/small-info-icon.svg?react';
import { Button, FormMessage, TextArea } from 'components/UI';
import { datasetSettingsPath } from 'configuration/admin';
import { useAccessRequestDecision } from 'hooks/useAccessRequestDecision';
import type { AccessRequestRow } from 'hooks/useAdminAccessRequests';
import { useDebounce } from 'hooks/useDebounce';
import useNotifications from 'hooks/useNotifications';
import { useUserRequestAdminNotes } from 'hooks/useUserRequestAdminNotes';

import styles from './AccessRequestReview.module.scss';

// As long as what the requester may write about their intended use (RequestAccessDialog)
export const DECISION_MESSAGE_MAX_LENGTH = 180;
// As in the design. The backend takes up to 10000.
export const ADMIN_NOTES_MAX_LENGTH = 180;
// How long the admin stops writing before the internal comments are saved. Leaving the box saves them
// straight away.
export const ADMIN_NOTES_SAVE_DELAY_MS = 1000;

// The backend only keeps an http(s) address, but the page should not trust that to make a link
const isWebAddress = (value: string | null): value is string => !!value && /^https?:\/\//i.test(value);

interface Props {
  row: AccessRequestRow;
  // The notes a save failed on before the row was closed, shown again in place of the saved ones
  unsavedNotes?: string;
  // Told the notes a save failed on, and null once there are none left to save
  onUnsavedNotesChange?: (rowId: string, notes: string | null) => void;
}

// What a row of the access requests table shows when it's expanded: who asked and why, the admins'
// own notes on it, and, while it's pending, the admin's message and decision
export function AccessRequestReview({ row, unsavedNotes, onUnsavedNotesChange }: Props) {
  const { t, i18n } = useTranslation('admin');
  const { showNotification } = useNotifications();
  const { decide } = useAccessRequestDecision(row.requestId);
  const { saveNotes } = useUserRequestAdminNotes(row.requestId);
  const [message, setMessage] = useState('');
  // From the click until the list is read again, so the row can't be decided twice in between
  const [isSaving, setIsSaving] = useState(false);
  // One of each per row, as several rows can be open at once
  const copyTooltipId = useId();
  const sentMessageTooltipId = useId();

  const listedNotes = row.adminNotes ?? '';
  const [notes, setNotes] = useState(unsavedNotes ?? listedNotes);
  // So opening the row saves nothing: only what the admin types is saved when they stop
  const [hasTypedNotes, setHasTypedNotes] = useState(false);
  // The notes as the backend has them, as far as this row knows
  const [savedNotes, setSavedNotes] = useState(listedNotes);
  const [previousListedNotes, setPreviousListedNotes] = useState(listedNotes);
  if (listedNotes !== previousListedNotes) {
    // Saved somewhere else: by another admin, or on this request's row for another Dataset. They
    // replace the ones shown unless the admin has changed those here and not saved them yet. The
    // ones saved here come back trimmed, and don't take away a space the admin is still writing.
    setPreviousListedNotes(listedNotes);
    setSavedNotes(listedNotes);
    if (notes.trim() === savedNotes && notes.trim() !== listedNotes) {
      setNotes(listedNotes);
    }
  }
  // Said under the box: that a save is under way, or how the last one went. Notes a save failed on
  // before the row was closed aren't saved yet either.
  const [notesSaveState, setNotesSaveState] = useState<'saving' | 'saved' | 'failed' | null>(unsavedNotes === undefined ? null : 'failed');
  // Saves go one after another, so they reach the backend in the order they were typed
  const notesSaves = useRef<Promise<void>>(Promise.resolve());
  // The notes sent to be saved and not answered yet, so the same ones aren't sent twice
  const notesBeingSaved = useRef<string | null>(null);

  const countryName = useMemo(() => {
    if (!row.country) return null;
    try {
      return new Intl.DisplayNames([i18n.resolvedLanguage ?? 'en', 'en'], { type: 'region' }).of(row.country) ?? row.country;
    } catch {
      return row.country;
    }
  }, [i18n.resolvedLanguage, row.country]);

  const field = (key: string) => t(`user_requests.private_datasets.review_panel.fields.${key}`);

  // The requester's details as plain text, for an admin to send on to the data owner
  const handleCopy = async () => {
    const lines = [
      [field('name'), row.requesterName],
      [field('email'), row.email],
      [field('country'), countryName],
      [field('organisation'), row.organisation],
      [field('organisation_website'), row.organisationWebsite],
      [field('dataset'), row.datasetName],
      [field('intended_use'), row.message],
    ]
      .filter(([, value]) => !!value)
      .map(([label, value]) => `${label}: ${value}`);
    try {
      await navigator.clipboard.writeText(lines.join('\n'));
      showNotification({
        id: 'access-request-copied',
        type: 'success',
        title: t('user_requests.private_datasets.review_panel.copied_title'),
        message: t('user_requests.private_datasets.review_panel.copied_message'),
      });
    } catch {
      showNotification({
        id: 'access-request-copy-failed',
        type: 'error',
        title: t('user_requests.private_datasets.review_panel.copy_failed_title'),
        message: t('user_requests.private_datasets.review_panel.copy_failed_message'),
      });
    }
  };

  // Saved when the admin stops writing for a moment or leaves the box (SP-6014): the design has no
  // button for them, as a decided request has no buttons left. How it went is said in a line under
  // the box, not in a toast, which got in the way when it came after every pause in writing.
  const saveTypedNotes = () => {
    const typed = notes;
    const next = typed.trim();
    if (next === (notesBeingSaved.current ?? savedNotes)) {
      if (notesBeingSaved.current === null) {
        onUnsavedNotesChange?.(row.id, null);
        // The admin put back the saved ones, so there's nothing left that wasn't saved
        setNotesSaveState(state => (state === 'failed' ? null : state));
      }
      return;
    }
    notesBeingSaved.current = next;
    // Until the latest notes sent are answered, whatever was answered before them
    setNotesSaveState('saving');
    notesSaves.current = notesSaves.current.then(async () => {
      // Only the latest notes sent say how it went: the ones sent before them are replaced anyway
      const isLatest = () => notesBeingSaved.current === next;
      try {
        await saveNotes(next);
        setSavedNotes(next);
        if (!isLatest()) return;
        notesBeingSaved.current = null;
        onUnsavedNotesChange?.(row.id, null);
        setNotesSaveState('saved');
      } catch {
        if (!isLatest()) return;
        notesBeingSaved.current = null;
        // What was typed stays, even if the row is closed, and leaving the box again tries again.
        // Nothing tries again on its own, so a save that keeps failing isn't sent over and over.
        onUnsavedNotesChange?.(row.id, typed);
        setNotesSaveState('failed');
      }
    });
  };

  const handleNotesChange = (value: string) => {
    setNotes(value);
    setHasTypedNotes(true);
  };

  // The admin may never leave the box, so the notes are also saved once they stop writing
  const { value: settledNotes } = useDebounce(notes, ADMIN_NOTES_SAVE_DELAY_MS);
  const onNotesSettled = useEffectEvent(() => {
    if (hasTypedNotes) {
      saveTypedNotes();
    }
  });
  useEffect(() => {
    onNotesSettled();
  }, [settledNotes]);

  const handleDecision = async (approve: boolean) => {
    setIsSaving(true);
    try {
      await decide({ datasetSlug: row.datasetSlug, approve, reason: message });
    } catch (error) {
      // The backend's reason when it refused (a 4xx), e.g. another admin decided first. Not for a
      // 401, whose text ("Authorization header required") means nothing to the admin, nor for a
      // server error: a proxy's page has no text ("Unknown error"), and a 500 gives the database's.
      const { status, message: reason } = (error ?? {}) as { status?: number; message?: string };
      const isRefusal = !!status && status >= 400 && status < 500 && status !== 401;
      // One id per row: a toast whose id is already shown is dropped, and the admin may decide
      // another row while this one's toast is still up
      showNotification({
        id: `access-request-decision-failed-${row.id}`,
        type: 'error',
        title: t('user_requests.private_datasets.review_panel.decision_failed_title'),
        message: isRefusal && reason ? reason : t('user_requests.private_datasets.review_panel.decision_failed_message'),
      });
      return;
    } finally {
      // decide() has read the list again by now, so a decided row no longer shows the buttons. If
      // that read failed or came back with the row still pending, the buttons work again instead of
      // staying disabled, and a second decision gets the backend's "already decided".
      setIsSaving(false);
    }
    const outcome = approve ? 'accepted' : 'declined';
    showNotification({
      id: `access-request-decided-${row.id}`,
      type: 'success',
      title: t(`user_requests.private_datasets.review_panel.${outcome}_title`),
      message: t(`user_requests.private_datasets.review_panel.${outcome}_message`, { name: row.requesterName, dataset: row.datasetName }),
    });
  };

  const isDecided = row.status === 'approved' || row.status === 'denied';

  return (
    <div data-testid="sh-access-request-review" className={styles.Review}>
      <p className={styles.Manage}>
        <InfoIcon className={styles.ManageIcon} aria-hidden />
        <span>
          {/* A deleted Dataset's settings page can't load it */}
          {row.isDatasetArchived ? (
            t('user_requests.private_datasets.review_panel.manage_archived')
          ) : (
            <Trans
              t={t}
              i18nKey={`user_requests.private_datasets.review_panel.${row.status === 'pending' ? 'manage_pending' : 'manage_decided'}`}
              components={{ a: <Link className={styles.Link} to={datasetSettingsPath(row.datasetSlug)} /> }}
            />
          )}
        </span>
      </p>

      <div className={styles.Requester}>
        <h3 className={styles.Name}>{row.requesterName}</h3>
        <button
          type="button"
          data-testid="sh-access-request-copy"
          className={styles.CopyButton}
          aria-label={t('user_requests.private_datasets.review_panel.copy')}
          data-tooltip-id={copyTooltipId}
          data-tooltip-content={t('user_requests.private_datasets.review_panel.copy_tooltip')}
          onClick={handleCopy}
        >
          <CopyIcon aria-hidden />
        </button>
        <Tooltip id={copyTooltipId} className={styles.Tooltip} place="right" />
      </div>

      <dl className={styles.Fields}>
        <div className={styles.Field}>
          <dt>{field('email')}</dt>
          <dd>{row.email}</dd>
        </div>
        <div className={styles.Field}>
          <dt>{field('country')}</dt>
          <dd>{countryName ?? '—'}</dd>
        </div>
        <div className={styles.Field}>
          <dt>{field('organisation')}</dt>
          <dd>
            {isWebAddress(row.organisationWebsite) ? (
              <a className={styles.Link} href={row.organisationWebsite} target="_blank" rel="noopener noreferrer">
                {row.organisation ?? row.organisationWebsite}
              </a>
            ) : (
              (row.organisation ?? '—')
            )}
          </dd>
        </div>
        <div className={styles.WideField}>
          <dt>{field('intended_use')}</dt>
          <dd>{row.message ?? '—'}</dd>
        </div>
      </dl>

      {row.status === 'withdrawn' && <p className={styles.Note}>{t('user_requests.private_datasets.review_panel.withdrawn')}</p>}

      <TextArea
        name="admin_notes"
        label={t('user_requests.private_datasets.review_panel.admin_notes_label')}
        placeholder={t('user_requests.private_datasets.review_panel.admin_notes_placeholder')}
        value={notes}
        rows={4}
        maxLength={ADMIN_NOTES_MAX_LENGTH}
        showCounter
        symbolsLeftText={t('user_requests.private_datasets.review_panel.symbols_left')}
        footerMessage={
          // There before any save, so a screen reader reads out each outcome
          <div role="status" data-testid="sh-access-request-notes-status">
            {notesSaveState === 'saving' && (
              <FormMessage type="pending" message={t('user_requests.private_datasets.review_panel.admin_notes_saving')} />
            )}
            {notesSaveState === 'saved' && (
              <FormMessage type="success" message={t('user_requests.private_datasets.review_panel.admin_notes_saved')} />
            )}
            {notesSaveState === 'failed' && (
              <FormMessage type="error" message={t('user_requests.private_datasets.review_panel.admin_notes_failed')} />
            )}
          </div>
        }
        onChange={handleNotesChange}
        onBlur={saveTypedNotes}
      />

      {isDecided && !!row.reason && (
        <dl className={styles.Fields}>
          <div className={styles.WideField}>
            <dt className={styles.LabelWithTooltip}>
              {t('user_requests.private_datasets.review_panel.sent_message_label')}
              <span
                className={styles.TooltipIcon}
                data-testid="sh-access-request-sent-message-info"
                data-tooltip-id={sentMessageTooltipId}
                data-tooltip-content={t('user_requests.private_datasets.review_panel.message_tooltip')}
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
            label={t('user_requests.private_datasets.review_panel.message_label')}
            labelTooltip={t('user_requests.private_datasets.review_panel.message_tooltip')}
            labelTooltipPlace="right"
            placeholder={t('user_requests.private_datasets.review_panel.message_placeholder')}
            value={message}
            rows={4}
            maxLength={DECISION_MESSAGE_MAX_LENGTH}
            showCounter
            symbolsLeftText={t('user_requests.private_datasets.review_panel.symbols_left')}
            isDisabled={isSaving}
            onChange={setMessage}
          />
          {!row.isApprovable && (
            <FormMessage type="warning" withBackground message={t('user_requests.private_datasets.review_panel.not_approvable')} />
          )}
          <div className={styles.Actions}>
            <Button
              dataTestId="sh-access-request-accept"
              type="primary"
              isDisabled={isSaving || !row.isApprovable}
              onClick={() => handleDecision(true)}
            >
              {t('user_requests.private_datasets.review_panel.accept')}
            </Button>
            <Button dataTestId="sh-access-request-decline" type="secondary" isDisabled={isSaving} onClick={() => handleDecision(false)}>
              {t('user_requests.private_datasets.review_panel.decline')}
            </Button>
          </div>
        </>
      )}
    </div>
  );
}
