import { readFileSync } from 'node:fs';
import path from 'node:path';
import type { EmailTemplate } from '../../types/EmailSettings';
import { EmailEvent } from '../../types/enums';
import { hasPlaceholder } from './emailEvents';
import { escapeHtml } from './emailLayout';

// From this file's folder, so it works from src and from dist (the build copies src/assets)
const TEMPLATES_DIR = path.join(__dirname, '../../assets/email-templates');

const readTemplate = (event: EmailEvent): EmailTemplate => {
  const file = path.join(TEMPLATES_DIR, `${event}.html`);
  const match = /^<!-- subject: (.*\S) -->\r?\n([\s\S]*)$/.exec(readFileSync(file, 'utf8'));
  if (!match) {
    throw new Error(`The first line of ${file} must be <!-- subject: ... -->`);
  }
  return { subject: match[1]!, body: match[2]!.trim() };
};

/** The Email Template each Email Event has until an admin changes it. */
export const DEFAULT_EMAIL_TEMPLATES = Object.fromEntries(Object.values(EmailEvent).map(event => [event, readTemplate(event)])) as Record<
  EmailEvent,
  EmailTemplate
>;

// An editor may write a space as &nbsp;, as Quill's getSemanticHTML does with every one
const PLACEHOLDER = /\{\{(?:\s|&nbsp;)*(\w+)(?:\s|&nbsp;)*\}\}/g;

// One that isn't closed goes on to the end, as in a browser. `[^<>]` rather than `[^>]`, which takes far too long on
// a long run of `<style`
const STYLE_BLOCK = /<style\b[^<>]*>[\s\S]*?(?:<\/style|$)/gi;

/**
 * Puts the values in a template's placeholders: escaped in the body, with their line breaks kept, and on one line in
 * the subject. A placeholder without a value, such as a typo, stays as it is.
 */
export const fillTemplate = ({ subject, body }: EmailTemplate, values: Record<string, string>): EmailTemplate => {
  const fill = (text: string, format: (value: string) => string) =>
    text.replace(PLACEHOLDER, (placeholder, name) => (Object.hasOwn(values, name) ? format(values[name]!) : placeholder));
  return {
    subject: fill(subject, value => value.replace(/\s+/g, ' ')),
    body: fill(body, value => escapeHtml(value).replace(/\r?\n/g, '<br>')),
  };
};

/**
 * Each part of the text that looks like a placeholder but isn't one of the event's, a lone `{{` or `}}` included. A
 * lone `}}` in a <style> block is left out: CSS often ends with one, as in `@media print{p{color:red}}`.
 */
export const findUnknownPlaceholders = (event: EmailEvent, text: string): string[] => {
  // A space, as taking a placeholder out could join the braces around it
  const rest = text
    .replace(PLACEHOLDER, (placeholder, name) => (hasPlaceholder(event, name) ? ' ' : placeholder))
    .replace(STYLE_BLOCK, css => css.replace(/\{\{[^{}]*\}\}|\}/g, part => (part === '}' ? ' ' : part)));
  return [...new Set(rest.match(/\{\{(?!\{)(?:[^{}]*\}\})?|\}\}/g))];
};
