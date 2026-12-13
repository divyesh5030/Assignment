import { Decimal } from 'decimal.js';

export interface ReviewScoresInput {
  impact: number;
  feasibility: number;
  valueForMoney: number;
}

/**
 * Computes weighted sum for a single review:
 * Impact (50%), Feasibility (30%), Value for money (20%), each integer 0..10.
 * Returns exact score in hundredths (e.g. 7.9 -> 790) without floating-point arithmetic.
 */
export function computeReviewScoreHundredths(scores: ReviewScoresInput): number {
  for (const [k, v] of Object.entries(scores)) {
    if (!Number.isInteger(v) || v < 0 || v > 10) {
      throw new Error(`Invalid score for ${k}: must be integer 0..10`);
    }
  }

  const weighted = new Decimal(scores.impact)
    .mul('0.5')
    .plus(new Decimal(scores.feasibility).mul('0.3'))
    .plus(new Decimal(scores.valueForMoney).mul('0.2'));

  return weighted.mul(100).toDecimalPlaces(0, Decimal.ROUND_HALF_UP).toNumber();
}

/**
 * Computes the final application score as the arithmetic mean of individual
 * review scores, rounding half up to 2 decimal places ONLY on the final average.
 * Returns integer hundredths (e.g. 8.03 -> 803).
 */
export function computeFinalScoreHundredths(reviewScoreHundredthsList: number[]): number {
  if (reviewScoreHundredthsList.length === 0) {
    throw new Error('Cannot compute final score with zero reviews');
  }

  let total = new Decimal(0);
  for (const scoreHundredths of reviewScoreHundredthsList) {
    total = total.plus(new Decimal(scoreHundredths).div(100));
  }

  const average = total.div(reviewScoreHundredthsList.length);
  const rounded = average.toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
  return rounded.mul(100).toDecimalPlaces(0, Decimal.ROUND_HALF_UP).toNumber();
}

export function formatScoreHundredths(hundredths: number | null | undefined): string | null {
  if (hundredths === null || hundredths === undefined) return null;
  return new Decimal(hundredths).div(100).toFixed(2);
}
