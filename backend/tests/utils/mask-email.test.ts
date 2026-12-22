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
    expect(maskEmailsIn(text, 'someone@example.com')).toBe(expected);
  });

  it.each([
    ['jane.doe@example.com', '550 5.1.1 User jane.doe unknown', '550 5.1.1 User j••• unknown'],
    ['jane.doe@example.com', '550 5.1.1 Jane.Doe: no such user', '550 5.1.1 j•••: no such user'],
    ['jane.doe@example.com', '550 jane.doe%40example.com unknown', '550 j•••%40example.com unknown'],
    ['jane.doe@example.com', '550 <jane.doe@example.com> User jane.doe unknown', '550 <j•••@example.com> User j••• unknown'],
    ['"jane doe"@example.com', '550 <"jane doe"@example.com> unknown', '550 <"j•••"@example.com> unknown'],
    ['jane.doe@[10.0.0.1]', '550 <jane.doe@[10.0.0.1]> unknown', '550 <j•••@[10.0.0.1]> unknown'],
    ['a+b@example.com', '550 User a+b unknown', '550 User a••• unknown'],
    // The server may leave out the tag, the part from the +
    ['jane.doe+soil@example.com', '550 5.1.1 User jane.doe unknown', '550 5.1.1 User j••• unknown'],
    ['jane.doe+soil@example.com', '550 <jane.doe+soil@example.com> User jane.doe unknown', '550 <j•••@example.com> User j••• unknown'],
    ['jane.doe+soil@example.com', '550 jane.doe%2Bsoil%40example.com unknown', '550 j•••%2Bsoil%40example.com unknown'],
    ['+soil@example.com', '550 unknown', '550 unknown'],
    // Only the whole name, not a longer word that holds it
    ['ann@example.com', '550 Cannot deliver to ann', '550 Cannot deliver to a•••'],
    ['j@example.com', '550 <j@example.com> unknown', '550 <j•••@example.com> unknown'],
    ['no-address', '550 unknown', '550 unknown'],
  ])('masks the name of %s wherever "%s" has it', (recipient, text, expected) => {
    expect(maskEmailsIn(text, recipient)).toBe(expected);
  });

  // nodemailer takes an answer of up to 1 MB, and nothing else runs while this one is masked
  it('takes no longer than a moment on a very long answer', () => {
    const text = `550 ${'a'.repeat(100_000)} jane@example.com`;
    const start = Date.now();

    expect(maskEmailsIn(text, 'jane@example.com')).toBe(`550 ${'a'.repeat(100_000)} j•••@example.com`);
    expect(Date.now() - start).toBeLessThan(1000);
  });
});
