import { describe, expect, it } from 'vitest';
import type { IAudit } from '@revamp/shared-types';
import { env } from '../../config/env.js';
import { pageContext } from '../mvp-page-publish.js';

const audit = {
  extractedContacts: { phone: '+370 600 00000', email: 'info@biz.example', socialLinks: [] },
  extractedServices: [],
  extractedBrandTokens: { primaryColor: '', secondaryColor: '', accentColor: '', fontFamilies: [] },
} as unknown as IAudit;
const lead = {
  businessName: 'Biz',
  niche: 'dental' as const,
  city: 'Vilnius',
  originalUrl: 'https://biz.example',
};

describe('pageContext (REV-256)', () => {
  it('takes a lead with no contact fields (an owner prototype): contacts come from the audit only', () => {
    const { finish, brief } = pageContext(lead, audit, { tracker: false });
    expect(finish.contacts).toEqual({ phone: '+370 600 00000', email: 'info@biz.example' });
    expect(brief.placeholders).toEqual(expect.arrayContaining(['phone', 'email', 'booking']));
  });

  it('keeps the tracker for a studio page and leaves it out with tracker: false', () => {
    const original = env.PUBLIC_API_URL;
    try {
      (env as { PUBLIC_API_URL: string }).PUBLIC_API_URL = 'https://api.example.test';
      expect(pageContext(lead, audit).finish.publicApiUrl).toBe('https://api.example.test');
      expect(pageContext(lead, audit, { tracker: true }).finish.publicApiUrl).toBe(
        'https://api.example.test',
      );
      expect(pageContext(lead, audit, { tracker: false }).finish).not.toHaveProperty(
        'publicApiUrl',
      );
    } finally {
      (env as { PUBLIC_API_URL: string }).PUBLIC_API_URL = original;
    }
  });
});
