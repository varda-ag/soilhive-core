import { describe, expect, it } from '@jest/globals';
import { maskEmail, maskEmailsIn } from '../../src/utils/mask-email';

describe('maskEmail', () => {
  it.each([
    ['jane@example.com', 'j•••@example.com'],
    ['@example.com', '•••'],
    ['no-address', '•••'],
  ])('masks %s', (email, expected) => {
    expect(maskEmail(email)).toBe(expected);
  });
});

describe('maskEmailsIn', () => {
  it.each([
    ['550 5.1.1 <jane.doe+x@example.com>: Recipient address rejected', '550 5.1.1 <j•••@example.com>: Recipient address rejected'],
    [
      'Recipient jane@example.com not found, sent by no-reply@example.org',
      'Recipient j•••@example.com not found, sent by n•••@example.org',
    ],
    ["550 <mary.o'neill@example.com> unknown", '550 <m•••@example.com> unknown'],
    ['connect ECONNREFUSED 127.0.0.1:25', 'connect ECONNREFUSED 127.0.0.1:25'],
  ])('masks every address in "%s"', (text, expected) => {
    expect(maskEmailsIn(text)).toBe(expected);
  });
});
