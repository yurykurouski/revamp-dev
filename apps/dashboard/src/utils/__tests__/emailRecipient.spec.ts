import { describe, it, expect } from 'vitest';
import { recipientOf } from '../emailRecipient.js';

const lead = (extra: Record<string, unknown> = {}) => ({
  businessName: 'Demo Fitness Club',
  phone: '+48 600 000 000',
  ...extra,
});

describe('recipientOf (REV-301)', () => {
  it('uses the owner name when there is one', () => {
    expect(
      recipientOf(lead({ ownerName: ' Anna Nowak ', contactEmail: 'anna@club.test' })),
    ).toEqual({ name: 'Anna Nowak', address: 'anna@club.test' });
  });

  it('falls back to the business name', () => {
    expect(recipientOf(lead({ contactEmail: 'info@club.test' }))).toEqual({
      name: 'Demo Fitness Club',
      address: 'info@club.test',
    });
  });

  it('treats a whitespace-only owner name as missing', () => {
    expect(recipientOf(lead({ ownerName: '   ', contactEmail: 'info@club.test' }))?.name).toBe(
      'Demo Fitness Club',
    );
  });

  it('returns null without an address', () => {
    expect(recipientOf(lead())).toBeNull();
    expect(recipientOf(lead({ contactEmail: '' }))).toBeNull();
    expect(recipientOf(lead({ contactEmail: '  ' }))).toBeNull();
  });

  it('never uses the phone number', () => {
    const r = recipientOf(lead({ contactEmail: 'info@club.test' }));
    expect(JSON.stringify(r)).not.toContain('600');
  });
});
