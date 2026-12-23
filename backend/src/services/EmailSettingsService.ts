import { StatusCodes } from 'http-status-codes';
import { EMAIL_SETTINGS_CONFIG_ID } from '../constants/constants';
import { JsonStorage } from '../entities/JsonStorage';
import { RequestData } from '../interfaces/RequestData';
import { EMAIL_EVENTS, sampleValues } from '../jobs/notification-email/emailEvents';
import { getEmailBranding, renderEmail, renderPreview, SAMPLE_APP, type EmailContent } from '../jobs/notification-email/emailLayout';
import { currentTemplate, readEmailSettings } from '../jobs/notification-email/emailSettings';
import { DEFAULT_EMAIL_TEMPLATES, fillTemplate, findUnknownPlaceholders } from '../jobs/notification-email/emailTemplates';
import type {
  AdminRecipient,
  EmailEventView,
  EmailPreview,
  EmailSampleBody,
  EmailSettings,
  EmailSettingsView,
  EmailTemplate,
  EmailTestResult,
  UserEmailEvent,
} from '../types/EmailSettings';
import type { EmailEvent } from '../types/enums';
import { getAppAddress } from '../utils/app-url';
import { requireEmailSubject } from '../utils/auth';
import { canSendEmail, errorCodeOf, sendEmail } from '../utils/email';
import { ErrorResponse, getErrorMessage } from '../utils/error';
import { log } from '../utils/logger';
import { maskEmail, maskEmailsIn } from '../utils/mask-email';

// Nobody retries a test and the caller is waiting, so it needs no long wait for a slow server
const TEST_SOCKET_TIMEOUT_MS = 30_000;

const EVENTS = Object.keys(EMAIL_EVENTS) as EmailEvent[];
const USER_EVENTS = EVENTS.filter((event): event is UserEmailEvent => EMAIL_EVENTS[event].audience === 'user');

const invalid = (message: string) => new ErrorResponse(message, StatusCodes.BAD_REQUEST);

// An image is content too. `[^<>]` rather than `[^>]`, which takes far too long on a long run of `<`
const hasContent = (html: string): boolean => html.replace(/<(?!img\b)[^<>]*>|&nbsp;|\s/gi, '') !== '';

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

const viewOf = (settings: EmailSettings): EmailSettingsView => ({
  ...settings,
  user_events: userEvents(settings.user_events),
  can_send: canSendEmail(),
  events: eventViews(),
});

/** What super-admins set for Notification Emails, and a look at what those emails will be. */
export default class EmailSettingsService {
  getSettings = async (requestData: RequestData): Promise<EmailSettingsView> => viewOf(await readEmailSettings(requestData.entityManager));

  /** Replaces the settings as a whole, so an event left out of `templates` goes back to its default. */
  saveSettings = async (requestData: RequestData, body: EmailSettings): Promise<EmailSettingsView> => {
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
    await requestData.entityManager
      .getRepository(JsonStorage)
      .upsert([{ id: EMAIL_SETTINGS_CONFIG_ID, data: settings, deleted_at: null }], ['id']);
    return viewOf(settings);
  };

  preview = async (requestData: RequestData, body: EmailSampleBody): Promise<EmailPreview> => {
    const { content, branding } = await this.sampleEmail(requestData, body);
    return { subject: content.subject, html: renderPreview(content, branding) };
  };

  /** Sends to the caller at once, past the queue and the main switch, and answers with what the mail server said. */
  sendTest = async (requestData: RequestData, body: EmailSampleBody): Promise<EmailTestResult> => {
    if (!canSendEmail()) {
      throw new ErrorResponse("This deployment can't send email: set SMTP_HOST and a usable APP_BASE_URL", StatusCodes.CONFLICT);
    }
    const to = requireEmailSubject(requestData, 'send a test email');
    const { content, branding } = await this.sampleEmail(requestData, body);
    const message = { to, subject: content.subject, ...renderEmail(content, branding) };
    const attributes = { event: body.event, to: maskEmail(to) };
    try {
      const answer = await sendEmail(message, { socketTimeoutMs: TEST_SOCKET_TIMEOUT_MS });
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
