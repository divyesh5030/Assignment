/**
 * Formats integer minor currency units (pence/cents) using locale-aware currency formatting.
 */
export function formatMoneyMinor(
  minor: number | null | undefined,
  currency: string | null | undefined = 'GBP'
): string {
  if (minor === null || minor === undefined) return '—';
  const amount = minor / 100;
  try {
    return new Intl.NumberFormat('en-GB', {
      style: 'currency',
      currency: currency || 'GBP',
    }).format(amount);
  } catch {
    return `${currency || 'GBP'} ${amount.toFixed(2)}`;
  }
}

/**
 * Formats fixed-point hundredths score integers into two-decimal strings.
 */
export function formatScore(hundredths: number | null | undefined): string {
  if (hundredths === null || hundredths === undefined) return '—';
  return (hundredths / 100).toFixed(2);
}

/**
 * Formats an ISO/timestamp string in the caller's configured IANA timezone.
 */
export function formatDateTime(
  value: string | null | undefined,
  timezone = 'UTC'
): string {
  if (!value) return '—';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return String(value);
  try {
    return new Intl.DateTimeFormat('en-GB', {
      timeZone: timezone,
      year: 'numeric',
      month: 'short',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
    }).format(date);
  } catch {
    return date.toISOString();
  }
}
