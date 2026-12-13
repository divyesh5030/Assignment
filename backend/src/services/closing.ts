import { DateTime } from 'luxon';

/**
 * Converts a funding round's closing date (YYYY-MM-DD) and closing time (HH:MM)
 * interpreted in the organisation's IANA timezone into a UTC Date.
 *
 * Uses Luxon's DST handling:
 * - During spring-forward nonexistent local times (e.g. 01:30 when clocks jump 01:00 -> 02:00),
 *   Luxon shifts forward to the valid wall time after the gap.
 * - During fall-back ambiguous local times (e.g. 01:30 occurring twice), Luxon uses the
 *   first (pre-transition) occurrence deterministically.
 */
export function computeClosingMomentUtc(
  closingDate: string,
  closingTime: string,
  orgTimezone: string
): Date {
  const matchDate = /^(\d{4})-(\d{2})-(\d{2})$/.exec(closingDate);
  const matchTime = /^(\d{2}):(\d{2})$/.exec(closingTime);
  if (!matchDate || !matchTime) {
    throw new Error(`Invalid closing date/time: ${closingDate} ${closingTime}`);
  }

  const dt = DateTime.fromObject(
    {
      year: Number(matchDate[1]),
      month: Number(matchDate[2]),
      day: Number(matchDate[3]),
      hour: Number(matchTime[1]),
      minute: Number(matchTime[2]),
      second: 0,
      millisecond: 0,
    },
    { zone: orgTimezone }
  );

  if (!dt.isValid) {
    throw new Error(`Invalid closing moment in timezone ${orgTimezone}: ${dt.invalidReason}`);
  }

  return dt.toUTC().toJSDate();
}

export function isApplicationLate(receivedAtUtc: Date, closingAtUtc: Date): boolean {
  return receivedAtUtc.getTime() >= closingAtUtc.getTime();
}
