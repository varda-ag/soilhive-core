import { useCallback, useEffect, useEffectEvent, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { QueryKey } from '@tanstack/react-query';

import { FormMessage, TextArea } from 'components/UI';
import { useDebounce } from 'hooks/useDebounce';
import { useUserRequestAdminNotes } from 'hooks/useUserRequestAdminNotes';

// As in the design. The backend takes up to 10000.
export const ADMIN_NOTES_MAX_LENGTH = 180;
// How long the admin stops writing before the internal comments are saved. Leaving the box saves them
// straight away.
export const ADMIN_NOTES_SAVE_DELAY_MS = 1000;

/**
 * By row, the internal comments a save failed on: closing a row removes its panel, so a table keeps
 * them and gives them back when the row is opened again.
 */
export function useUnsavedAdminNotes() {
  const [unsavedNotes, setUnsavedNotes] = useState<Record<string, string>>({});
  const onUnsavedNotesChange = useCallback((rowId: string, notes: string | null) => {
    setUnsavedNotes(current => {
      if (notes !== null) return { ...current, [rowId]: notes };
      if (!(rowId in current)) return current;
      const { [rowId]: _saved, ...others } = current;
      return others;
    });
  }, []);
  return { unsavedNotes, onUnsavedNotesChange };
}

interface Props {
  requestId: string;
  // The table row the box is in: a request may have several (one per Dataset of an Access Request)
  rowId: string;
  // The notes as the admins' list has them
  listedNotes: string | null;
  // The list the notes are in, read again after a save
  listQueryKey: QueryKey;
  // The notes a save failed on before the row was closed, shown again in place of the saved ones
  unsavedNotes?: string;
  // Told the notes a save failed on, and null once there are none left to save
  onUnsavedNotesChange?: (rowId: string, notes: string | null) => void;
}

// The admins' own notes on a User Request, which its requester never sees. Saved when the admin
// stops writing for a moment or leaves the box (SP-6014): the design has no button for them, as a
// finished request has no buttons left. How it went is said in a line under the box, not in a
// toast, which got in the way when it came after every pause in writing.
export function UserRequestAdminNotes({ requestId, rowId, listedNotes: listed, listQueryKey, unsavedNotes, onUnsavedNotesChange }: Props) {
  const { t } = useTranslation('admin');
  const { saveNotes } = useUserRequestAdminNotes(requestId, listQueryKey);

  const listedNotes = listed ?? '';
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

  const saveTypedNotes = () => {
    const typed = notes;
    const next = typed.trim();
    if (next === (notesBeingSaved.current ?? savedNotes)) {
      if (notesBeingSaved.current === null) {
        onUnsavedNotesChange?.(rowId, null);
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
        onUnsavedNotesChange?.(rowId, null);
        setNotesSaveState('saved');
      } catch {
        if (!isLatest()) return;
        notesBeingSaved.current = null;
        // What was typed stays, even if the row is closed, and leaving the box again tries again.
        // Nothing tries again on its own, so a save that keeps failing isn't sent over and over.
        onUnsavedNotesChange?.(rowId, typed);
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

  return (
    <TextArea
      name="admin_notes"
      label={t('user_requests.admin_notes.label')}
      placeholder={t('user_requests.admin_notes.placeholder')}
      value={notes}
      rows={4}
      maxLength={ADMIN_NOTES_MAX_LENGTH}
      showCounter
      symbolsLeftText={t('user_requests.symbols_left')}
      footerMessage={
        // There before any save, so a screen reader reads out each outcome
        <div role="status" data-testid="sh-user-request-notes-status">
          {notesSaveState === 'saving' && <FormMessage type="pending" message={t('user_requests.admin_notes.saving')} />}
          {notesSaveState === 'saved' && <FormMessage type="success" message={t('user_requests.admin_notes.saved')} />}
          {notesSaveState === 'failed' && <FormMessage type="error" message={t('user_requests.admin_notes.failed')} />}
        </div>
      }
      onChange={handleNotesChange}
      onBlur={saveTypedNotes}
    />
  );
}
