import { describe, it, expect } from 'vitest';
import { tableLabel } from '../tableLabel.js';

describe('tableLabel (REV-290)', () => {
  it('has no tooltip when the short label is the full one', () => {
    expect(tableLabel('Sent', 'Sent')).toEqual({ label: 'Sent', tooltip: null });
  });

  it('puts the full label in the tooltip when the short one differs', () => {
    expect(tableLabel('Engaged', 'Engaged (30s+ / CTA)')).toEqual({
      label: 'Engaged',
      tooltip: 'Engaged (30s+ / CTA)',
    });
  });
});
