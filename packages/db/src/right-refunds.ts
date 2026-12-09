/** REV-258: the unused part of a purchased right, in whole cents, rounded down (BigInt: price x ms can pass 2^53) */
export function proRataRefundCents(i: { priceCents: number; grantedAt: Date; expiresAt: Date; endedAt: Date }): number {
  const total = i.expiresAt.getTime() - i.grantedAt.getTime();
  if (!(total > 0) || !(i.priceCents > 0)) return 0;
  // Clamped to [0, total]: a clock that runs backwards gives the full price, never more
  const unused = Math.min(total, Math.max(0, i.expiresAt.getTime() - i.endedAt.getTime()));
  return Number((BigInt(Math.trunc(i.priceCents)) * BigInt(unused)) / BigInt(total));
}
