import { beforeEach, describe, expect, it, jest } from '@jest/globals';
import { FRONTEND_LOGO_CONFIG_ID, THEME_CONFIG_ID } from '../../../src/constants/constants';
import { JsonStorage } from '../../../src/entities/JsonStorage';
import { getEmailBranding, renderEmail, renderPreview } from '../../../src/jobs/notification-email/emailLayout';
import FileService from '../../../src/services/FileService';
import { EmailEvent } from '../../../src/types/enums';
import { getEntityManager } from '../../../src/utils/data-source';

const PNG = Buffer.from('89504e470d0a1a0a0000000d', 'hex');
const JPEG = Buffer.from('ffd8ffe000104a464946', 'hex');
const content = { event: EmailEvent.LOAD_FAILED, subject: 'Load <failed>', body: '<p>The load of <b>Kenya</b> failed.</p>' };
const branding = { primaryColor: '#123456', logo: null };

beforeEach(() => {
  process.env.APP_BASE_URL = 'https://staging.example.org';
  process.env.APP_BASE_PATH = '/app';
});

describe('renderEmail', () => {
  it.each([
    ['PNG', PNG, 'image/png', 'logo.png'],
    ['JPEG', JPEG, 'image/jpeg', 'logo.jpg'],
  ])('attaches a %s logo and shows it from the attachment', (_, logo, contentType, filename) => {
    const { html, attachments } = renderEmail(content, { ...branding, logo });

    expect(attachments).toEqual([{ filename, content: logo, contentType, cid: 'logo' }]);
    expect(html).toContain('<img src="cid:logo" alt="staging.example.org"');
    expect(html).toContain('background-color:#123456;');
  });

  it.each([
    ['is an SVG', Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>')],
    ['is empty', Buffer.alloc(0)],
    ['is not set', null],
  ])('shows the colour band alone when the logo %s', (_, logo) => {
    const { html, attachments } = renderEmail(content, { ...branding, logo });

    expect(attachments).toEqual([]);
    expect(html).not.toContain('<img');
    expect(html).toContain('background-color:#123456;');
  });

  it('puts the body in as it is, and escapes the subject', () => {
    const { html } = renderEmail(content, branding);

    expect(html).toContain('<p>The load of <b>Kenya</b> failed.</p>');
    expect(html).toContain('<title>Load &lt;failed&gt;</title>');
  });

  it.each([
    [EmailEvent.LOAD_FINISHED, 'Load finished'],
    [EmailEvent.LOAD_FAILED, 'Load failed'],
    [EmailEvent.USER_REQUEST_ARRIVED, 'User Request arrived'],
  ])('tells an Admin Recipient why they get %s, and where to stop it', (event, name) => {
    const { html } = renderEmail({ ...content, event }, branding);

    expect(html).toContain(`You get this because you're an Admin Recipient for ${name} on staging.example.org.`);
    expect(html).toContain('href="https://staging.example.org/app/admin/notification-emails"');
  });

  it.each([EmailEvent.ACCESS_REQUEST_DECIDED, EmailEvent.USER_REQUEST_CLOSED, EmailEvent.INVITE_SENT])(
    'tells a person why they get %s, and where to stop it',
    event => {
      const { html } = renderEmail({ ...content, event }, branding);

      expect(html).toContain('You get this because of a request you made, or an Invite sent to you, on staging.example.org.');
      expect(html).toContain('href="https://staging.example.org/app/profile/emails"');
      expect(html).not.toContain('Admin Recipient');
    },
  );

  it('refuses to render without the address of the app', () => {
    delete process.env.APP_BASE_URL;

    expect(() => renderEmail(content, branding)).toThrow('APP_BASE_URL');
  });
});

describe('renderPreview', () => {
  const dataUri = `data:image/png;base64,${PNG.toString('base64')}`;

  it('shows the logo from a data: URI, and no cid: is left', () => {
    const html = renderPreview(content, { ...branding, logo: PNG });

    expect(html).toContain(`<img src="${dataUri}" alt="staging.example.org"`);
    expect(html).not.toContain('cid:');
  });

  it('puts the logo in once, however often the body names it', () => {
    const html = renderPreview({ ...content, body: '<img src="cid:logo">'.repeat(3) }, { ...branding, logo: PNG });

    expect(html.split(dataUri)).toHaveLength(2);
    expect(html).toContain('<img src="cid:logo">'.repeat(3));
  });

  it('is the same HTML as renderEmail, apart from the logo', () => {
    const preview = renderPreview(content, { ...branding, logo: PNG });
    const { html } = renderEmail(content, { ...branding, logo: PNG });

    expect(preview.replace(dataUri, 'cid:logo')).toBe(html);
  });

  it('works with no APP_BASE_URL, and names soilhive.example in the footer', () => {
    delete process.env.APP_BASE_URL;

    const html = renderPreview({ ...content, event: EmailEvent.LOAD_FAILED }, branding);

    expect(html).toContain("You get this because you're an Admin Recipient for Load failed on soilhive.example.");
    expect(html).toContain('href="https://soilhive.example/admin/notification-emails"');
  });
});

describe('getEmailBranding', () => {
  const save = async (id: string, data: object) => (await getEntityManager()).getRepository(JsonStorage).save({ id, data });

  it('reads the logo and primary colour of Look and Feel', async () => {
    await save(THEME_CONFIG_ID, { colors: { 'primary-default': '#ABCDEF', 'primary-hover': '#000000' } });
    await save(FRONTEND_LOGO_CONFIG_ID, { fileKey: 'logo.png', bytes: PNG.toString('base64') });

    expect(await getEmailBranding(await getEntityManager())).toEqual({ primaryColor: '#ABCDEF', logo: PNG });
  });

  it('falls back to the default colour and no logo', async () => {
    expect(await getEmailBranding(await getEntityManager())).toEqual({ primaryColor: '#3E7F77', logo: null });
  });

  it.each(['red;background:url(https://example.com)', '"><script>', '#12', 42, null])('ignores %s as a colour', async color => {
    await save(THEME_CONFIG_ID, { colors: { 'primary-default': color } });

    expect((await getEmailBranding(await getEntityManager())).primaryColor).toBe('#3E7F77');
  });

  it('leaves the logo out when it cannot be read', async () => {
    const getLogo = jest.spyOn(FileService, 'getLogo').mockRejectedValue(new Error('gone from storage'));

    expect((await getEmailBranding(await getEntityManager())).logo).toBeNull();
    getLogo.mockRestore();
  });
});
