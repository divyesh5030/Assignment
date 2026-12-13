import { DateTime } from 'luxon';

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
