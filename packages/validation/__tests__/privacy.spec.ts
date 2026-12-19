import { describe, expect, it } from 'vitest';
import { PrivacyEraseSchema, PrivacySubjectSchema, privacySubjectOf } from '../src/index.js';

describe('PrivacySubjectSchema (REV-295)', () => {
  it('takes an email, normalised to lower case without spaces', () => {
    expect(PrivacySubjectSchema.parse({ email: '  Jane.Doe@Example.COM ' })).toEqual({
      email: 'jane.doe@example.com',
    });
  });

  it('takes a domain, reduced to the form the platform stores', () => {
    for (const typed of [
      'Smile.example',
      'WWW.smile.example',
      'https://www.smile.example/contact?x=1',
      'smile.example:8080',
    ])
      expect(PrivacySubjectSchema.parse({ domain: typed })).toEqual({ domain: 'smile.example' });
  });

  it('needs exactly one of email and domain', () => {
    expect(PrivacySubjectSchema.safeParse({}).success).toBe(false);
    expect(
      PrivacySubjectSchema.safeParse({ email: 'a@b.example', domain: 'b.example' }).success,
    ).toBe(false);
  });

  it.each([
    [{ email: 'not-an-email' }],
    [{ email: `${'a'.repeat(250)}@b.example` }],
    [{ domain: 'localhost' }],
    [{ domain: 'has space.example' }],
    [{ domain: 'jane@smile.example' }],
    [{ domain: '' }],
    [{ domain: 'a'.repeat(300) + '.example' }],
    [{ email: 'a@b.example', extra: true }],
    [{ email: 5 }],
  ])('refuses %j', (body) => {
    expect(PrivacySubjectSchema.safeParse(body).success).toBe(false);
  });

  it('builds the subject the db package takes', () => {
    expect(privacySubjectOf({ email: 'a@b.example' })).toEqual({
      kind: 'email',
      value: 'a@b.example',
    });
    expect(privacySubjectOf({ domain: 'b.example' })).toEqual({
      kind: 'domain',
      value: 'b.example',
    });
  });
});

describe('PrivacyEraseSchema (REV-295)', () => {
  it('accepts the confirmation typed again in any case', () => {
    expect(
      PrivacyEraseSchema.parse({ email: 'Jane@Example.com', confirm: ' JANE@example.COM ' }),
    ).toEqual({ email: 'jane@example.com', confirm: 'JANE@example.COM' });
  });

  it('accepts a domain confirmed with or without www. or a scheme', () => {
    for (const confirm of ['smile.example', 'WWW.Smile.example', 'https://smile.example/'])
      expect(PrivacyEraseSchema.safeParse({ domain: 'smile.example', confirm }).success).toBe(true);
  });

  it('refuses a confirmation that names another subject, or none', () => {
    const wrong = PrivacyEraseSchema.safeParse({ email: 'a@b.example', confirm: 'c@b.example' });
    expect(wrong.success).toBe(false);
    if (!wrong.success) expect(wrong.error.issues[0]!.path).toEqual(['confirm']);
    expect(PrivacyEraseSchema.safeParse({ email: 'a@b.example' }).success).toBe(false);
    expect(PrivacyEraseSchema.safeParse({ email: 'a@b.example', confirm: '' }).success).toBe(false);
    expect(
      PrivacyEraseSchema.safeParse({ domain: 'b.example', confirm: 'a@b.example' }).success,
    ).toBe(false);
  });

  it('needs exactly one subject and no extra key', () => {
    expect(PrivacyEraseSchema.safeParse({ confirm: 'a@b.example' }).success).toBe(false);
    expect(
      PrivacyEraseSchema.safeParse({
        email: 'a@b.example',
        domain: 'b.example',
        confirm: 'b.example',
      }).success,
    ).toBe(false);
    expect(
      PrivacyEraseSchema.safeParse({ email: 'a@b.example', confirm: 'a@b.example', force: true })
        .success,
    ).toBe(false);
  });
});
