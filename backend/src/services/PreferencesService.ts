import { EntityManager } from 'typeorm';
import { RequestData } from '../interfaces/RequestData';
import { DEFAULT_PREFERENCES, type Preferences } from '../types/Preferences';
import { normalizeSubject, requireEmailSubject } from '../utils/auth';

const subjectOfCaller = (requestData: RequestData): string => requireEmailSubject(requestData, 'keep preferences');

/** What a person chose for themselves. Only a person whose Subject is their email has any (docs/adr/0081). */
export default class PreferencesService {
  /** Only what the caller set, so a new person's are empty. */
  getMine = async (requestData: RequestData): Promise<Preferences> =>
    this.storedFor(requestData.entityManager, subjectOfCaller(requestData));

  /** Changes the keys the body gives and keeps the others. One statement, so two tabs saving at once lose nothing. */
  updateMine = async (requestData: RequestData, changes: Preferences): Promise<Preferences> => {
    const [row]: { data: Preferences }[] = await requestData.entityManager.query(
      `INSERT INTO preferences AS p (subject, data) VALUES ($1, $2::jsonb)
       ON CONFLICT (subject) DO UPDATE SET data = p.data || EXCLUDED.data, updated_at = now()
       RETURNING data`,
      [subjectOfCaller(requestData), JSON.stringify(changes)],
    );
    return row!.data;
  };

  /**
   * Whether the person with this email turned off the Notification Emails about their own requests and Invites.
   * Not for the emails an Admin Recipient gets: only the settings in the Admin Portal stop those.
   */
  hasTurnedOffEmails = async (entityManager: EntityManager, email: string): Promise<boolean> => {
    const { notification_emails } = { ...DEFAULT_PREFERENCES, ...(await this.storedFor(entityManager, normalizeSubject(email))) };
    return !notification_emails;
  };

  private storedFor = async (entityManager: EntityManager, subject: string): Promise<Preferences> => {
    const [row]: { data: Preferences }[] = await entityManager.query(`SELECT data FROM preferences WHERE subject = $1`, [subject]);
    return row?.data ?? {};
  };
}
