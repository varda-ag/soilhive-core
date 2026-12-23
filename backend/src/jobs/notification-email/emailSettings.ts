import { EntityManager } from 'typeorm';
import { EMAIL_SETTINGS_CONFIG_ID } from '../../constants/constants';
import { JsonStorage } from '../../entities/JsonStorage';
import type { EmailSettings, EmailTemplate } from '../../types/EmailSettings';
import type { EmailEvent } from '../../types/enums';
import { DEFAULT_EMAIL_TEMPLATES } from './emailTemplates';

const DEFAULT_SETTINGS: EmailSettings = { enabled: false, admin_recipients: [], user_events: {}, templates: {} };

/** The settings as last saved. Before the first save: everything off, nobody on the list and the default templates. */
export const readEmailSettings = async (entityManager: EntityManager): Promise<EmailSettings> => {
  const row = await entityManager.getRepository(JsonStorage).findOneBy({ id: EMAIL_SETTINGS_CONFIG_ID });
  // Saved only by EmailSettingsService, which checks it
  return { ...DEFAULT_SETTINGS, ...(row?.data as Partial<EmailSettings> | undefined) };
};

/** The event's Email Template as it is now: the admins' own, else the default. */
export const currentTemplate = (settings: EmailSettings, event: EmailEvent): EmailTemplate =>
  settings.templates[event] ?? DEFAULT_EMAIL_TEMPLATES[event];
