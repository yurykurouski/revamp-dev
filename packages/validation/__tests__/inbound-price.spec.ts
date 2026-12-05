import { describe, expect, it } from 'vitest';
import { inboundLotPriceFromEnv } from '../src/inbound-price';

describe('inboundLotPriceFromEnv (REV-257)', () => {
  it('INBOUND_LOT_PRICE_CENTS defaults to 14900', () => {
    expect(inboundLotPriceFromEnv({}, 500)).toBe(14900);
  });

  it('reads a valid value', () => {
    expect(inboundLotPriceFromEnv({ INBOUND_LOT_PRICE_CENTS: '20000' }, 500)).toBe(20000);
  });

  it('accepts the default although it is not a multiple of the price step (the platform cap 9900 is not either)', () => {
    expect(14900 % 500).not.toBe(0);
    expect(inboundLotPriceFromEnv({ INBOUND_LOT_PRICE_CENTS: '14900' }, 500)).toBe(14900);
  });

  it('refuses a fraction of a cent', () => {
    expect(() => inboundLotPriceFromEnv({ INBOUND_LOT_PRICE_CENTS: '14900.5' }, 500)).toThrow();
  });

  it('refuses below one step and above 1 000 000', () => {
    expect(() => inboundLotPriceFromEnv({ INBOUND_LOT_PRICE_CENTS: '0' }, 500)).toThrow();
    expect(() => inboundLotPriceFromEnv({ INBOUND_LOT_PRICE_CENTS: '400' }, 500)).toThrow();
    expect(() => inboundLotPriceFromEnv({ INBOUND_LOT_PRICE_CENTS: '1000500' }, 500)).toThrow();
    expect(() => inboundLotPriceFromEnv({ INBOUND_LOT_PRICE_CENTS: 'abc' }, 500)).toThrow();
  });

  it('an empty string counts as unset', () => {
    expect(inboundLotPriceFromEnv({ INBOUND_LOT_PRICE_CENTS: '  ' }, 500)).toBe(14900);
  });
});
