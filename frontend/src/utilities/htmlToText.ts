import sanitizeHtml from 'sanitize-html';

// Tags that end a run of text: each becomes a space, so the words either side stay apart
const BREAK_TAGS = [
  'address',
  'article',
  'aside',
  'blockquote',
  'br',
  'dd',
  'div',
  'dl',
  'dt',
  'figcaption',
  'figure',
  'footer',
  'h1',
  'h2',
  'h3',
  'h4',
  'h5',
  'h6',
  'header',
  'hr',
  'li',
  'ol',
  'p',
  'pre',
  'section',
  'table',
  'td',
  'th',
  'tr',
  'ul',
];

/** The text of an HTML fragment: no tags, entities read, white space collapsed. The same on the server and in the browser */
export function htmlToText(html: string): string {
  // Only the break tags are left, with no attributes; "<", ">" and "&" in the text come back escaped
  const breaksOnly = sanitizeHtml(html, { allowedTags: BREAK_TAGS, allowedAttributes: {} });
  return breaksOnly
    .replace(/<[^>]*>/g, ' ')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&')
    .replace(/\s+/g, ' ')
    .trim();
}
