/**
 * Pure POS integrity rules (BR-032, BR-055..BR-058). Integer arithmetic only (AGENTS.md §4).
 */

/** Manual discounts up to this share of gross need no extra permission (20.00 %). */
export const FREE_MANUAL_DISCOUNT_LIMIT_BPS = 2_000;

/**
 * True when `discountMinor` exceeds the free limit relative to `grossMinor`.
 * A discount over a zero gross is always flagged. Uses BigInt to avoid overflow.
 */
export function exceedsFreeDiscountLimit(discountMinor: number, grossMinor: number): boolean {
  if (!Number.isSafeInteger(discountMinor) || discountMinor < 0) {
    throw new RangeError('discountMinor must be a non-negative safe integer.');
  }
  if (!Number.isSafeInteger(grossMinor) || grossMinor < 0) {
    throw new RangeError('grossMinor must be a non-negative safe integer.');
  }
  if (discountMinor === 0) return false;
  return (
    BigInt(discountMinor) * 10_000n > BigInt(grossMinor) * BigInt(FREE_MANUAL_DISCOUNT_LIMIT_BPS)
  );
}
