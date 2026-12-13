import { Decimal } from 'decimal.js';

export function majorToMinor(amount: number | string): number {
  return new Decimal(String(amount))
    .mul(100)
    .toDecimalPlaces(0, Decimal.ROUND_HALF_UP)
    .toNumber();
}

export function resolveMinorAmount(input: {
  minor?: number;
  major?: number | string;
}): number | undefined {
  if (input.minor !== undefined) return input.minor;
  if (input.major !== undefined) return majorToMinor(input.major);
  return undefined;
}
