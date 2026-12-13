import { Decimal } from 'decimal.js';

/**
 * Converts a major-unit decimal currency amount (number or string) to integer minor units (half-up).
 */
export function majorToMinor(amount: number | string): number {
  return new Decimal(String(amount))
    .mul(100)
    .toDecimalPlaces(0, Decimal.ROUND_HALF_UP)
    .toNumber();
}

/**
 * Resolves an optional minor/major amount pair into integer minor units.
 */
export function resolveMinorAmount(input: {
  minor?: number;
  major?: number | string;
}): number | undefined {
  if (input.minor !== undefined) return input.minor;
  if (input.major !== undefined) return majorToMinor(input.major);
  return undefined;
}
