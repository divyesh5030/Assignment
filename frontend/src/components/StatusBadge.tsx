import type { ApplicationState } from '../api/types';

export function StateBadge({ state }: { state: ApplicationState | string }) {
  const cls =
    state === 'Awarded' || state === 'Disbursed'
      ? 'badge-success'
      : state === 'Declined'
      ? 'badge-danger'
      : state === 'In review' || state === 'Scored'
      ? 'badge-info'
      : state === 'Eligibility'
      ? 'badge-warning'
      : 'badge-neutral';

  return <span className={`badge ${cls}`}>{state}</span>;
}

export function ProcessingBadge({ status }: { status: string }) {
  const cls =
    status === 'done'
      ? 'badge-success'
      : status === 'failed'
      ? 'badge-danger'
      : status === 'processing'
      ? 'badge-info'
      : 'badge-neutral';

  return <span className={`badge ${cls}`}>{status}</span>;
}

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

export function formatScore(hundredths: number | null | undefined): string {
  if (hundredths === null || hundredths === undefined) return '—';
  return (hundredths / 100).toFixed(2);
}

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
