/** `jane@example.com` → `j•••@example.com`: enough for Jane to tell which account, not enough to hand out her address. */
export const maskEmail = (email: string): string => {
  const at = email.lastIndexOf('@');
  return at < 1 ? '•••' : `${email[0]}•••${email.slice(at)}`;
};

/**
 * Masks every address in a text. A mail server's answer often repeats the one it refuses.
 * An apostrophe can be part of a name (mary.o'neill@), so it doesn't end the part before the @.
 */
export const maskEmailsIn = (text: string): string => text.replace(/[^\s<>()[\]",;:]+@[^\s<>()[\]"',;:]+/g, email => maskEmail(email));
