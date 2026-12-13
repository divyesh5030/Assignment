import { Decimal } from 'decimal.js';
import { DateTime } from 'luxon';

export interface ParsedAmount {
  amountMinor: number;
  currency: 'GBP' | 'USD' | 'EUR' | null;
  display: string;
  confidence: number;
}

export interface ParsedDate {
  isoDate: string;
  confidence: number;
}

export interface ParsedDuration {
  months: number;
  confidence: number;
}

const MONTHS: Record<string, number> = {
  jan: 1,
  january: 1,
  feb: 2,
  february: 2,
  mar: 3,
  march: 3,
  apr: 4,
  april: 4,
  may: 5,
  jun: 6,
  june: 6,
  jul: 7,
  july: 7,
  aug: 8,
  august: 8,
  sep: 9,
  sept: 9,
  september: 9,
  oct: 10,
  october: 10,
  nov: 11,
  november: 11,
  dec: 12,
  december: 12,
};

export function parseAmount(raw: string): ParsedAmount | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;

  let currency: 'GBP' | 'USD' | 'EUR' | null = null;
  if (/£|\bGBP\b/i.test(trimmed)) currency = 'GBP';
  else if (/€|\bEUR\b/i.test(trimmed)) currency = 'EUR';
  else if (/\$|\bUSD\b/i.test(trimmed)) currency = 'USD';

  // Extract numeric part allowing spaces/commas as thousand separators and optional decimal
  const numMatch = trimmed.match(/(\d[\d\s,]*(?:\.\d{1,2})?)/);
  if (!numMatch) return null;

  const numRaw = numMatch[1]!.replace(/[\s,]+/g, '');
  if (!/^\d+(?:\.\d{1,2})?$/.test(numRaw)) return null;

  const dec = new Decimal(numRaw);
  if (!dec.isFinite() || dec.lte(0)) return null;

  const amountMinor = dec.mul(100).toDecimalPlaces(0, Decimal.ROUND_HALF_UP).toNumber();
  const formatted = dec.toFixed(2);
  const confidence = currency ? 0.95 : 0.8;

  return {
    amountMinor,
    currency,
    display: formatted,
    confidence,
  };
}

export function parseDate(raw: string): ParsedDate | null {
  const cleaned = raw
    .trim()
    .replace(/\b(\d{1,2})(st|nd|rd|th)\b/gi, '$1')
    .replace(/\s+/g, ' ');

  // 1. ISO YYYY-MM-DD
  const isoMatch = cleaned.match(/\b(\d{4})-(\d{1,2})-(\d{1,2})\b/);
  if (isoMatch) {
    const dt = DateTime.fromObject(
      {
        year: Number(isoMatch[1]),
        month: Number(isoMatch[2]),
        day: Number(isoMatch[3]),
      },
      { zone: 'UTC' }
    );
    if (dt.isValid) {
      return { isoDate: dt.toISODate()!, confidence: 0.96 };
    }
  }

  // 2. "11 January 2027" or "1 October 2027"
  const dmyTextMatch = cleaned.match(/\b(\d{1,2})\s+([A-Za-z]+),?\s+(\d{4})\b/);
  if (dmyTextMatch) {
    const monthNum = MONTHS[dmyTextMatch[2]!.toLowerCase()];
    if (monthNum) {
      const dt = DateTime.fromObject(
        {
          year: Number(dmyTextMatch[3]),
          month: monthNum,
          day: Number(dmyTextMatch[1]),
        },
        { zone: 'UTC' }
      );
      if (dt.isValid) {
        return { isoDate: dt.toISODate()!, confidence: 0.95 };
      }
    }
  }

  // 3. "January 11, 2027"
  const mdyTextMatch = cleaned.match(/\b([A-Za-z]+)\s+(\d{1,2}),?\s+(\d{4})\b/);
  if (mdyTextMatch) {
    const monthNum = MONTHS[mdyTextMatch[1]!.toLowerCase()];
    if (monthNum) {
      const dt = DateTime.fromObject(
        {
          year: Number(mdyTextMatch[3]),
          month: monthNum,
          day: Number(mdyTextMatch[2]),
        },
        { zone: 'UTC' }
      );
      if (dt.isValid) {
        return { isoDate: dt.toISODate()!, confidence: 0.95 };
      }
    }
  }

  // 4. Numeric dd/mm/yyyy or dd-mm-yyyy (read day-first; lower confidence if ambiguous <= 12)
  const slashMatch = cleaned.match(/\b(\d{1,2})[\/\-](\d{1,2})[\/\-](\d{4})\b/);
  if (slashMatch) {
    const first = Number(slashMatch[1]);
    const second = Number(slashMatch[2]);
    const year = Number(slashMatch[3]);
    const dt = DateTime.fromObject(
      { year, month: second, day: first },
      { zone: 'UTC' }
    );
    if (dt.isValid) {
      const isAmbiguous = first <= 12 && second <= 12 && first !== second;
      return {
        isoDate: dt.toISODate()!,
        confidence: isAmbiguous ? 0.62 : 0.88,
      };
    }
  }

  return null;
}

export function parseDurationMonths(raw: string): ParsedDuration | null {
  const cleaned = raw.trim().toLowerCase();
  if (!cleaned) return null;

  const monthMatch = cleaned.match(/(\d+(?:\.\d+)?)\s*(?:months?|mths?|mos?)\b/i);
  if (monthMatch) {
    const months = Math.round(Number(monthMatch[1]));
    if (months > 0 && months <= 240) {
      return { months, confidence: 0.95 };
    }
  }

  const yearMatch = cleaned.match(/(\d+(?:\.\d+)?)\s*(?:years?|yrs?)\b/i);
  if (yearMatch) {
    const months = Math.round(Number(yearMatch[1]) * 12);
    if (months > 0 && months <= 240) {
      return { months, confidence: 0.93 };
    }
  }

  // Bare integer if isolated on a duration-labelled field
  const bareMatch = cleaned.match(/^(\d{1,3})$/);
  if (bareMatch) {
    const months = Number(bareMatch[1]);
    if (months > 0 && months <= 240) {
      return { months, confidence: 0.72 };
    }
  }

  return null;
}

export function computeDurationFromDates(
  startIso: string,
  endIso: string
): ParsedDuration | null {
  const start = DateTime.fromISO(startIso, { zone: 'UTC' });
  const end = DateTime.fromISO(endIso, { zone: 'UTC' });
  if (!start.isValid || !end.isValid || end <= start) return null;

  const diffMonths = Math.round(end.diff(start, 'months').months);
  if (diffMonths <= 0 || diffMonths > 240) return null;

  return { months: diffMonths, confidence: 0.8 };
}

export function extractEmails(text: string): string[] {
  const matches = text.match(/[a-zA-Z0-9._%+\-]+@[a-zA-Z0-9.\-]+\.[a-zA-Z]{2,}/g) ?? [];
  const unique: string[] = [];
  const seen = new Set<string>();
  for (const m of matches) {
    const lower = m.toLowerCase();
    if (!seen.has(lower)) {
      seen.add(lower);
      unique.push(lower);
    }
  }
  return unique;
}
