import { StatusCodes } from 'http-status-codes';
import { EMAIL_SETTINGS_CONFIG_ID } from '../constants/constants';
import { JsonStorage } from '../entities/JsonStorage';
import { RequestData } from '../interfaces/RequestData';
import { EMAIL_EVENTS, sampleValues } from '../jobs/notification-email/emailEvents';
import { getEmailBranding, renderEmail, renderPreview, SAMPLE_APP, type EmailContent } from '../jobs/notification-email/emailLayout';
import {
  currentTemplate,
  readEmailSettings,
  readSavedEmailSettings,
  type SavedEmailSettings,
} from '../jobs/notification-email/emailSettings';
import { DEFAULT_EMAIL_TEMPLATES, fillTemplate, findUnknownPlaceholders } from '../jobs/notification-email/emailTemplates';
import type {
  AdminRecipient,
  EmailEventView,
  EmailPreview,
  EmailSampleBody,
  EmailSettings,
  EmailSettingsBody,
  EmailSettingsView,
  EmailTemplate,
  EmailTestResult,
  UserEmailEvent,
} from '../types/EmailSettings';
import type { EmailEvent } from '../types/enums';
import { getAppAddress } from '../utils/app-url';
import { requireEmailSubject } from '../utils/auth';
import { canSendEmail, errorCodeOf, hasFromAddress, sendEmail } from '../utils/email';
import { ErrorResponse, getErrorMessage } from '../utils/error';
import { log } from '../utils/logger';
import { maskEmail, maskEmailsIn } from '../utils/mask-email';

// Below the 15 seconds a gateway often gives a request (Envoy's default). After that, the caller gets the gateway's
// error and never what went wrong with the mail server
const TEST_TIMEOUT_MS = 10_000;

const EVENTS = Object.keys(EMAIL_EVENTS) as EmailEvent[];
const USER_EVENTS = EVENTS.filter((event): event is UserEmailEvent => EMAIL_EVENTS[event].audience === 'user');

const invalid = (message: string) => new ErrorResponse(message, StatusCodes.BAD_REQUEST);

// Whole comments and <style> blocks (one that isn't closed goes on to the end, as in a browser), tags and spaces. Not an
// image, which is content too. `[^<>]` rather than `[^>]`, which takes far too long on a long run of `<`
const NOT_CONTENT = /<!--[\s\S]*?(?:-->|$)|<style\b[^<>]*>[\s\S]*?(?:<\/style[^<>]*>|$)|<(?!img\b)[^<>]*>|&nbsp;|&#(?:160|xa0);|\s/gi;
const hasContent = (html: string): boolean => html.replace(NOT_CONTENT, '') !== '';

// Stricter than the worker, which retries an email while SMTP_FROM holds no address, so it still goes out once that is fixed
const canSend = (): boolean => canSendEmail() && hasFromAddress();

/** The template as it is saved, once it is known to work for the event. */
const checkedTemplate = (event: EmailEvent, { subject, body }: EmailTemplate): EmailTemplate => {
  const { name, placeholders } = EMAIL_EVENTS[event];
  const fail = (problem: string) => {
    const known = Object.keys(placeholders)
      .map(placeholder => `{{${placeholder}}}`)
      .join(', ');
    return invalid(`Email Template "${name}": ${problem}. Its placeholders are ${known}`);
  };
  const line = subject.replace(/\s+/g, ' ').trim();
  if (!line) {
    throw fail('the subject is blank');
  }
  if (!hasContent(body)) {
    throw fail('the body has no content');
  }
  for (const [part, text] of Object.entries({ subject: line, body })) {
    const unknown = findUnknownPlaceholders(event, text);
    if (unknown.length > 0) {
      throw fail(`the ${part} has unknown or unclosed placeholders: ${unknown.join(', ')}`);
    }
  }
  return { subject: line, body };
};

/** As a number, so the same time written in another way is equal. Null, before the first save, stays null. */
const timeOf = (time: string | null) => time && Date.parse(time);

const userEvents = (switches: EmailSettings['user_events']) =>
  Object.fromEntries(USER_EVENTS.map(event => [event, switches[event] ?? false])) as Record<UserEmailEvent, boolean>;

const recipientsOf = (recipients: AdminRecipient[]): AdminRecipient[] => {
  const positions = new Map<string, number>();
  return recipients.map(({ email, events }, index) => {
    const address = email.toLowerCase();
    const first = positions.get(address);
    if (first !== undefined) {
      throw invalid(`Admin Recipient ${index + 1} has the same address as Admin Recipient ${first}`);
    }
    positions.set(address, index + 1);
    return { email: address, events };
  });
};

const eventViews = (): EmailEventView[] =>
  EVENTS.map(event => {
    const { name, audience, placeholders } = EMAIL_EVENTS[event];
    return {
      event,
      name,
      audience,
      placeholders: Object.entries<{ description: string }>(placeholders).map(([placeholder, { description }]) => ({
        name: placeholder,
        description,
      })),
      default_template: DEFAULT_EMAIL_TEMPLATES[event],
    };
  });

const viewOf = ({ settings, updated_at }: SavedEmailSettings): EmailSettingsView => ({
  ...settings,
  user_events: userEvents(settings.user_events),
  updated_at,
  can_send: canSend(),
  events: eventViews(),
});

/** What super-admins set for Notification Emails, and a look at what those emails will be. */
export default class EmailSettingsService {
  getSettings = async ({ entityManager }: RequestData): Promise<EmailSettingsView> => viewOf(await readSavedEmailSettings(entityManager));

  /**
   * Replaces the settings as a whole, so an event left out of `templates` goes back to its default. With `updated_at`,
   * only the settings of that time: a save from a page opened earlier would bring back an address removed since.
   */
  saveSettings = async ({ entityManager }: RequestData, body: EmailSettingsBody): Promise<EmailSettingsView> => {
    const settings: EmailSettings = {
      enabled: body.enabled,
      admin_recipients: recipientsOf(body.admin_recipients),
      user_events: userEvents(body.user_events),
      templates: Object.fromEntries(
        (Object.entries(body.templates) as [EmailEvent, EmailTemplate][]).map(([event, template]) => [
          event,
          checkedTemplate(event, template),
        ]),
      ),
    };
    // Saves wait for each other, so two at once can't both find the settings unchanged. Not a lock on the row: the
    // first save has none yet
    await entityManager.query(`SELECT pg_advisory_xact_lock(hashtextextended($1, 0))`, [EMAIL_SETTINGS_CONFIG_ID]);
    if (body.updated_at !== undefined && timeOf(body.updated_at) !== timeOf((await readSavedEmailSettings(entityManager)).updated_at)) {
      throw new ErrorResponse('The email settings were changed since they were read. Read them again before saving', StatusCodes.CONFLICT);
    }
    await entityManager.getRepository(JsonStorage).upsert([{ id: EMAIL_SETTINGS_CONFIG_ID, data: settings, deleted_at: null }], ['id']);
    return viewOf(await readSavedEmailSettings(entityManager));
  };

  preview = async (requestData: RequestData, body: EmailSampleBody): Promise<EmailPreview> => {
    const { content, branding } = await this.sampleEmail(requestData, body);
    return { subject: content.subject, html: renderPreview(content, branding) };
  };

  /** Sends to the caller at once, past the queue and the main switch, and answers with what the mail server said. */
  sendTest = async (requestData: RequestData, body: EmailSampleBody): Promise<EmailTestResult> => {
    if (!canSend()) {
      throw new ErrorResponse(
        "This deployment can't send email: set SMTP_HOST, an email address in SMTP_FROM and a usable APP_BASE_URL",
        StatusCodes.CONFLICT,
      );
    }
    const to = requireEmailSubject(requestData, 'send a test email');
    const { content, branding } = await this.sampleEmail(requestData, body);
    const message = { to, subject: content.subject, ...renderEmail(content, branding) };
    const attributes = { event: body.event, to: maskEmail(to) };
    try {
      const answer = await sendEmail(message, { timeoutMs: TEST_TIMEOUT_MS });
      log.info('Test Notification Email sent', attributes);
      return { result: 'sent', to, answer };
    } catch (error) {
      const answer = getErrorMessage(error);
      log.warn('Test Notification Email not sent', { ...attributes, error: maskEmailsIn(answer, to) });
      return { result: errorCodeOf(error) === undefined ? 'failed' : 'refused', to, answer };
    }
  };

  /** The given template, else the current one, filled with the event's sample values. */
  private sampleEmail = async ({ entityManager }: RequestData, { event, template }: EmailSampleBody) => {
    const chosen = template ? checkedTemplate(event, template) : currentTemplate(await readEmailSettings(entityManager), event);
    const { baseUrl } = getAppAddress() ?? SAMPLE_APP;
    const content: EmailContent = { event, ...fillTemplate(chosen, sampleValues(event, baseUrl)) };
    return { content, branding: await getEmailBranding(entityManager) };
  };
}
