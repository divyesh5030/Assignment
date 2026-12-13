import { Check } from 'lucide-react';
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

export function PriorityBadge({ priority }: { priority: string | null | undefined }) {
  if (!priority) return null;
  const cls =
    priority === 'Urgent'
      ? 'badge-danger'
      : priority === 'High'
      ? 'badge-warning'
      : priority === 'Normal'
      ? 'badge-info'
      : 'badge-neutral';
  return <span className={`badge ${cls}`}>{priority}</span>;
}

const HAPPY_PATH: ApplicationState[] = [
  'Submitted',
  'Eligibility',
  'In review',
  'Scored',
  'Awarded',
  'Disbursed',
];

export function WorkflowStepper({ state }: { state: ApplicationState }) {
  if (state === 'Declined') {
    return (
      <div className="stepper" aria-label="Workflow status">
        <div className="step-item declined">
          <span className="step-dot">✕</span>
          <span>Declined (Final)</span>
        </div>
      </div>
    );
  }

  const currentIdx = HAPPY_PATH.indexOf(state);
  return (
    <div className="stepper" aria-label="Workflow progress">
      {HAPPY_PATH.map((step, idx) => {
        const isDone = idx < currentIdx || state === 'Disbursed';
        const isCurrent = idx === currentIdx && state !== 'Disbursed';
        return (
          <div key={step} style={{ display: 'contents' }}>
            <div className={`step-item ${isDone ? 'done' : isCurrent ? 'current' : ''}`}>
              <span className="step-dot">
                {isDone ? <Check size={11} /> : idx + 1}
              </span>
              <span>{step}</span>
            </div>
            {idx < HAPPY_PATH.length - 1 && (
              <div className={`step-line ${idx < currentIdx ? 'done' : ''}`} />
            )}
          </div>
        );
      })}
    </div>
  );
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
