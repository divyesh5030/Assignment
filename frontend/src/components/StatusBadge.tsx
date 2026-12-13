import {
  AlertCircle,
  ArrowUpRight,
  Award,
  Banknote,
  Check,
  CheckCircle2,
  Clock,
  Eye,
  FileSearch,
  Flame,
  Loader2,
  Minus,
  Star,
  XCircle,
} from 'lucide-react';
import type { ApplicationState } from '../api/types';

export function StateBadge({ state }: { state: ApplicationState | string }) {
  const map: Record<string, { cls: string; icon: React.ReactNode }> = {
    Submitted: { cls: 'badge-neutral', icon: <Clock size={12} /> },
    Eligibility: { cls: 'badge-warning', icon: <FileSearch size={12} /> },
    'In review': { cls: 'badge-info', icon: <Eye size={12} /> },
    Scored: { cls: 'badge-info', icon: <Star size={12} /> },
    Awarded: { cls: 'badge-success', icon: <Award size={12} /> },
    Disbursed: { cls: 'badge-success', icon: <Banknote size={12} /> },
    Declined: { cls: 'badge-danger', icon: <XCircle size={12} /> },
  };
  const cfg = map[state] ?? { cls: 'badge-neutral', icon: null };
  return (
    <span className={`badge ${cfg.cls}`}>
      {cfg.icon} {state}
    </span>
  );
}

export function ProcessingBadge({ status }: { status: string }) {
  const map: Record<string, { cls: string; icon: React.ReactNode }> = {
    done: { cls: 'badge-success', icon: <CheckCircle2 size={12} /> },
    failed: { cls: 'badge-danger', icon: <AlertCircle size={12} /> },
    processing: { cls: 'badge-info', icon: <Loader2 size={12} /> },
    queued: { cls: 'badge-neutral', icon: <Clock size={12} /> },
  };
  const cfg = map[status] ?? { cls: 'badge-neutral', icon: null };
  return (
    <span className={`badge ${cfg.cls}`}>
      {cfg.icon} {status}
    </span>
  );
}

export function PriorityBadge({ priority }: { priority: string | null | undefined }) {
  if (!priority) return null;
  const map: Record<string, { cls: string; icon: React.ReactNode }> = {
    Urgent: { cls: 'badge-danger', icon: <Flame size={12} /> },
    High: { cls: 'badge-warning', icon: <ArrowUpRight size={12} /> },
    Normal: { cls: 'badge-info', icon: <Minus size={12} /> },
    Low: { cls: 'badge-neutral', icon: <Minus size={12} /> },
  };
  const cfg = map[priority] ?? { cls: 'badge-neutral', icon: null };
  return (
    <span className={`badge ${cfg.cls}`}>
      {cfg.icon} {priority}
    </span>
  );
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
          <span className="step-dot">
            <XCircle size={12} />
          </span>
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
