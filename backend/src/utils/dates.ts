import { ValidationError } from '../middleware/errors.js';

/**
 * Validates an IANA timezone identifier via Intl.DateTimeFormat.
 */
export function isValidTimezone(tz: string): boolean {
  try {
    Intl.DateTimeFormat(undefined, { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

/**
 * Parses a date-only (YYYY-MM-DD) or ISO datetime string into a UTC Date boundary.
 */
export function parseDateBoundary(
  raw: string | undefined,
  endOfDay: boolean,
  label = 'date parameter'
): Date | undefined {
  if (!raw) return undefined;
  const iso = /^\d{4}-\d{2}-\d{2}$/.test(raw)
    ? `${raw}T${endOfDay ? '23:59:59.999' : '00:00:00.000'}Z`
    : raw;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) {
    throw new ValidationError(`Invalid ${label}: ${raw}`);
  }
  return d;
}

/**
 * Parses an optional ISO/datetime query parameter, throwing ValidationError if malformed.
 */
export function parseOptionalTimestamp(raw: string | undefined, label = 'timestamp'): Date | undefined {
  if (!raw) return undefined;
  const d = new Date(raw);
  if (Number.isNaN(d.getTime())) {
    throw new ValidationError(`Invalid ${label}`);
  }
  return d;
}
