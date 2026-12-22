/** `jane@example.com` → `j•••@example.com`: enough for Jane to tell which account, not enough to hand out her address. */
export const maskEmail = (email: string): string => {
  const at = email.lastIndexOf('@');
  return at < 1 ? '•••' : `${email[0]}•••${email.slice(at)}`;
};

/**
 * Masks every address in a text, and the recipient's name (the part before the @) where it stands alone, with or
 * without its tag (the part from a +). A mail server's answer often repeats the address it refuses, or only the
 * name, which next to the masked address in the same log line would give the whole address.
 */
export const maskEmailsIn = (text: string, recipient: string): string => {
  // Word by word, as an expression for a whole address looks for the @ again from every character: on an answer of
  // 100,000 characters without one, it stopped the whole process for 5 seconds.
  // An apostrophe can be part of a name (mary.o'neill@), so it doesn't end a word
  const masked = text.replace(/[^\s<>()[\]",;:]+/g, word => (word.lastIndexOf('@') > 0 ? maskEmail(word) : word));
  // A name with a space in it is written in quotes ("jane doe"@), which the server may leave out
  const name = recipient.slice(0, Math.max(recipient.lastIndexOf('@'), 0)).replace(/^"|"$/g, '');
  if (!name) return masked;
  // The whole name first, so that its tag is masked with it
  const names = [name, name.split('+')[0]!].filter(Boolean).map(part => part.replace(/[\\^$.*+?()[\]{}|]/g, '\\$&'));
  // Whole words only, and not a name masked just above
  const nameAlone = new RegExp(`(?<![\\p{L}\\p{N}])(?:${names.join('|')})(?![\\p{L}\\p{N}•])`, 'giu');
  return masked.replace(nameAlone, () => `${name[0]}•••`);
};
