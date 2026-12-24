import { EntityManager } from 'typeorm';
import { EMAIL_SETTINGS_CONFIG_ID } from '../../constants/constants';
import { JsonStorage } from '../../entities/JsonStorage';
import type { AdminEmailEvent, EmailSettings, EmailTemplate, UserEmailEvent } from '../../types/EmailSettings';
import type { EmailEvent } from '../../types/enums';
import { DEFAULT_EMAIL_TEMPLATES } from './emailTemplates';

const DEFAULT_SETTINGS: EmailSettings = { enabled: false, admin_recipients: [], user_events: {}, templates: {} };

export interface SavedEmailSettings {
  settings: EmailSettings;
  /** When they were last saved (ISO 8601, UTC), or null before the first save. */
  updated_at: string | null;
}

/** The settings as last saved. Before the first save: everything off, nobody on the list and the default templates. */
export const readSavedEmailSettings = async (entityManager: EntityManager): Promise<SavedEmailSettings> => {
  const row = await entityManager.getRepository(JsonStorage).findOneBy({ id: EMAIL_SETTINGS_CONFIG_ID });
  return {
    // Saved only by EmailSettingsService, which checks it
    settings: { ...DEFAULT_SETTINGS, ...(row?.data as Partial<EmailSettings> | undefined) },
    updated_at: row?.updated_at?.toISOString() ?? null,
  };
};

export const readEmailSettings = async (entityManager: EntityManager): Promise<EmailSettings> =>
  (await readSavedEmailSettings(entityManager)).settings;

/** The addresses of the Admin Recipients that chose the event. None while the main switch is off. */
export const adminAddressesFor = ({ enabled, admin_recipients }: EmailSettings, event: AdminEmailEvent): string[] =>
  enabled ? admin_recipients.filter(({ events }) => events.includes(event)).map(({ email }) => email) : [];

/** Whether admins have a user-side event on: its own switch, and the main one. */
export const isUserEventOn = ({ enabled, user_events }: EmailSettings, event: UserEmailEvent): boolean =>
  enabled && (user_events[event] ?? false);

/** The event's Email Template as it is now: the admins' own, else the default. */
export const currentTemplate = (settings: EmailSettings, event: EmailEvent): EmailTemplate =>
  settings.templates[event] ?? DEFAULT_EMAIL_TEMPLATES[event];
