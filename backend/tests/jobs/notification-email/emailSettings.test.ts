import { describe, expect, it } from '@jest/globals';
import { EMAIL_SETTINGS_CONFIG_ID } from '../../../src/constants/constants';
import { JsonStorage } from '../../../src/entities/JsonStorage';
import { adminAddressesFor, currentTemplate, readEmailSettings } from '../../../src/jobs/notification-email/emailSettings';
import { DEFAULT_EMAIL_TEMPLATES } from '../../../src/jobs/notification-email/emailTemplates';
import type { EmailSettings } from '../../../src/types/EmailSettings';
import { EmailEvent } from '../../../src/types/enums';
import { getEntityManager } from '../../../src/utils/data-source';

const OFF: EmailSettings = { enabled: false, admin_recipients: [], user_events: {}, templates: {} };
const saved: EmailSettings = {
  enabled: true,
  admin_recipients: [{ email: 'ops@example.com', events: [EmailEvent.LOAD_FAILED] }],
  user_events: { [EmailEvent.USER_REQUEST_CLOSED]: true },
  templates: { [EmailEvent.LOAD_FAILED]: { subject: 'Failed: {{dataset_name}}', body: '<p>{{reason}}</p>' } },
};

describe('readEmailSettings', () => {
  it('gives everything off and empty before any save', async () => {
    expect(await readEmailSettings(await getEntityManager())).toEqual(OFF);
  });

  it('gives the settings as last saved', async () => {
    await (await getEntityManager()).getRepository(JsonStorage).save({ id: EMAIL_SETTINGS_CONFIG_ID, data: saved });

    expect(await readEmailSettings(await getEntityManager())).toEqual(saved);
  });

  it('gives everything off again once the row is soft-deleted', async () => {
    const repo = (await getEntityManager()).getRepository(JsonStorage);
    await repo.save({ id: EMAIL_SETTINGS_CONFIG_ID, data: saved });
    await repo.softDelete({ id: EMAIL_SETTINGS_CONFIG_ID });

    expect(await readEmailSettings(await getEntityManager())).toEqual(OFF);
  });
});

describe('adminAddressesFor', () => {
  it('gives the addresses that chose the event', () => {
    expect(adminAddressesFor(saved, EmailEvent.LOAD_FAILED)).toEqual(['ops@example.com']);
    expect(adminAddressesFor(saved, EmailEvent.LOAD_FINISHED)).toEqual([]);
  });

  it('gives none while the main switch is off', () => {
    expect(adminAddressesFor({ ...saved, enabled: false }, EmailEvent.LOAD_FAILED)).toEqual([]);
  });
});

describe('currentTemplate', () => {
  it('gives the saved template of the event', () => {
    expect(currentTemplate(saved, EmailEvent.LOAD_FAILED)).toEqual(saved.templates[EmailEvent.LOAD_FAILED]);
  });

  it('gives the default template of an event with no saved one', () => {
    expect(currentTemplate(saved, EmailEvent.LOAD_FINISHED)).toEqual(DEFAULT_EMAIL_TEMPLATES[EmailEvent.LOAD_FINISHED]);
  });
});
