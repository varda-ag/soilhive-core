import { EntityManager } from 'typeorm';
import { THEME_CONFIG_ID } from '../../constants/constants';
import { FRONTEND_ROUTES } from '../../constants/frontendRoutes';
import { JsonStorage } from '../../entities/JsonStorage';
import FileService from '../../services/FileService';
import { EmailEvent } from '../../types/enums';
import { AppAddress, getAppAddress } from '../../utils/app-url';
import { EmailAttachment } from '../../utils/email';
import { getErrorMessage } from '../../utils/error';
import { log } from '../../utils/logger';
import { EMAIL_EVENTS } from './emailEvents';

/** What Look and Feel sets that an email shows. */
export interface EmailBranding {
  primaryColor: string;
  logo: Buffer | null;
}

export interface EmailContent {
  event: EmailEvent;
  subject: string;
  /** HTML, with every value in it escaped (fillTemplate). */
  body: string;
}

// The frontend's own default (defaultColors in frontend/src/configuration/colors.ts)
const DEFAULT_PRIMARY_COLOR = '#3E7F77';

const LOGO_CID = 'logo';
// As tall as in the app's header
const LOGO_HEIGHT = 47;

/** Stands in for the app in a preview on a deployment with no usable APP_BASE_URL. */
export const SAMPLE_APP: AppAddress = { host: 'soilhive.example', baseUrl: 'https://soilhive.example' };

const HTML_ENTITIES: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };

export const escapeHtml = (text: string): string => text.replace(/[&<>"']/g, character => HTML_ENTITIES[character]!);

export const getEmailBranding = async (entityManager: EntityManager): Promise<EmailBranding> => {
  const repo = entityManager.getRepository(JsonStorage);
  const theme = await repo.findOneBy({ id: THEME_CONFIG_ID });
  // The theme config has no schema, and the admin can type any text as a colour
  const color = (theme?.data as { colors?: Record<string, unknown> } | undefined)?.colors?.['primary-default'];
  const primaryColor = typeof color === 'string' && /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.test(color) ? color : DEFAULT_PRIMARY_COLOR;
  try {
    const logo = await FileService.getLogo(repo);
    return { primaryColor, logo: logo?.buffer ?? null };
  } catch (error) {
    // An old logo lives only in storage, which may not have it any more. The email matters more
    log.warn('Notification Email without the logo, which could not be read', { error: getErrorMessage(error) });
    return { primaryColor, logo: null };
  }
};

/** The logo to attach, or null when it isn't a PNG or JPEG: mail apps may not show anything else. Told by its first bytes, as its name can lie. */
const logoAttachment = (logo: Buffer | null): EmailAttachment | null => {
  if (logo?.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) {
    return { filename: 'logo.png', content: logo, contentType: 'image/png', cid: LOGO_CID };
  }
  if (logo?.subarray(0, 3).equals(Buffer.from([0xff, 0xd8, 0xff]))) {
    return { filename: 'logo.jpg', content: logo, contentType: 'image/jpeg', cid: LOGO_CID };
  }
  return null;
};

const footer = (event: EmailEvent, host: string, baseUrl: string): string => {
  const link = (path: string, text: string) => `<a href="${escapeHtml(`${baseUrl}${path}`)}" style="color:#595959;">${text}</a>`;
  const { name, audience } = EMAIL_EVENTS[event];
  return audience === 'admin'
    ? `You get this because you're an Admin Recipient for ${name} on ${escapeHtml(host)}. A super-admin can take you off the list in ${link(FRONTEND_ROUTES.NOTIFICATION_EMAILS, 'Notification Emails')}.`
    : `You get this because of a request you made, or an Invite sent to you, on ${escapeHtml(host)}. ${link(FRONTEND_ROUTES.PROFILE_EMAILS, 'Turn off these emails')}.`;
};

/**
 * Puts an email's body in the Email Layout, the frame every Notification Email shares. Check canSendEmail first.
 * Tables and inline styles because Outlook ignores most other CSS. The logo is attached rather than linked, as
 * Outlook and Gmail hide linked images until the reader allows them.
 */
export const renderEmail = (
  { event, subject, body }: EmailContent,
  { primaryColor, logo }: EmailBranding,
  app: AppAddress | undefined = getAppAddress(),
): { html: string; attachments: EmailAttachment[] } => {
  if (!app) {
    throw new Error('APP_BASE_URL is unset, or it or APP_BASE_PATH is unusable');
  }
  const attachment = logoAttachment(logo);
  const logoRow = attachment
    ? `
          <tr>
            <td style="padding:16px 32px;">
              <img src="cid:${LOGO_CID}" alt="${escapeHtml(app.host)}" height="${LOGO_HEIGHT}" style="display:block;height:${LOGO_HEIGHT}px;width:auto;max-width:100%;border:0;">
            </td>
          </tr>`
    : '';
  const html = `<!DOCTYPE html>
<html lang="en">
  <head>
    <meta charset="utf-8">
    <meta name="viewport" content="width=device-width, initial-scale=1">
    <title>${escapeHtml(subject)}</title>
  </head>
  <body style="margin:0;padding:0;background-color:#f4f4f4;">
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background-color:#f4f4f4;">
      <tr>
        <td align="center" style="padding:24px 12px;">
          <table role="presentation" width="600" cellpadding="0" cellspacing="0" border="0" style="width:100%;max-width:600px;background-color:#ffffff;font-family:Arial,Helvetica,sans-serif;text-align:left;">${logoRow}
          <tr>
            <td height="8" bgcolor="${primaryColor}" style="height:8px;font-size:0;line-height:0;background-color:${primaryColor};">&nbsp;</td>
          </tr>
          <tr>
            <td style="padding:32px;font-size:16px;line-height:24px;color:#262626;">${body}</td>
          </tr>
          <tr>
            <td style="padding:16px 32px;border-top:1px solid #e0e0e0;font-size:13px;line-height:20px;color:#595959;">${footer(event, app.host, app.baseUrl)}</td>
          </tr>
          </table>
        </td>
      </tr>
    </table>
  </body>
</html>`;
  return { html, attachments: attachment ? [attachment] : [] };
};

/** The email as a browser can show it: `cid:logo` works only in an email, so the logo goes inside the HTML. */
export const renderPreview = (content: EmailContent, branding: EmailBranding): string => {
  const { html, attachments } = renderEmail(content, branding, getAppAddress() ?? SAMPLE_APP);
  const [logo] = attachments;
  // Only the first, the header's own: a body full of them would make the answer as many times larger
  return logo ? html.replace(`src="cid:${LOGO_CID}"`, `src="data:${logo.contentType};base64,${logo.content.toString('base64')}"`) : html;
};
