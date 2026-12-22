/** `jane@example.com` → `j•••@example.com`: enough for Jane to tell which account, not enough to hand out her address. */
export const maskEmail = (email: string): string => {
  const at = email.lastIndexOf('@');
  return at < 1 ? '•••' : `${email[0]}•••${email.slice(at)}`;
};

/**
 * Masks every address in a text, and the recipient's name (the part before the @) where it stands alone. A mail
 * server's answer often repeats the address it refuses, or only the name, which next to the masked address in the
 * same log line would give the whole address.
 * An apostrophe can be part of a name (mary.o'neill@), so it doesn't end the part before the @.
 */
export const maskEmailsIn = (text: string, recipient: string): string => {
  const masked = text.replace(/[^\s<>()[\]",;:]+@[^\s<>()[\]"',;:]+/g, email => maskEmail(email));
  // A name with a space in it is written in quotes ("jane doe"@), which the server may leave out
  const name = recipient.slice(0, Math.max(recipient.lastIndexOf('@'), 0)).replace(/^"|"$/g, '');
  if (!name) return masked;
  // Whole words only, and not a name masked just above
  const escapedName = name.replace(/[\\^$.*+?()[\]{}|]/g, '\\$&');
  const nameAlone = new RegExp(`(?<![\\p{L}\\p{N}])${escapedName}(?![\\p{L}\\p{N}•])`, 'giu');
  return masked.replace(nameAlone, () => `${name[0]}•••`);
};
