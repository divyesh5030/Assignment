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
import type { ReactNode } from 'react';
import type { ApplicationState } from '../api/types';

export { formatDateTime, formatMoneyMinor, formatScore } from '../utils/format';

interface BadgeSpec {
  cls: string;
  icon: ReactNode;
}

function renderMappedBadge(value: string, map: Record<string, BadgeSpec>) {
  const cfg = map[value] ?? { cls: 'badge-neutral', icon: null };
  return (
    <span className={`badge ${cfg.cls}`}>
      {cfg.icon} {value}
    </span>
  );
}

const STATE_BADGES: Record<string, BadgeSpec> = {
  Submitted: { cls: 'badge-neutral', icon: <Clock size={12} /> },
  Eligibility: { cls: 'badge-warning', icon: <FileSearch size={12} /> },
  'In review': { cls: 'badge-info', icon: <Eye size={12} /> },
  Scored: { cls: 'badge-info', icon: <Star size={12} /> },
  Awarded: { cls: 'badge-success', icon: <Award size={12} /> },
  Disbursed: { cls: 'badge-success', icon: <Banknote size={12} /> },
  Declined: { cls: 'badge-danger', icon: <XCircle size={12} /> },
};

const PROCESSING_BADGES: Record<string, BadgeSpec> = {
  done: { cls: 'badge-success', icon: <CheckCircle2 size={12} /> },
  failed: { cls: 'badge-danger', icon: <AlertCircle size={12} /> },
  processing: { cls: 'badge-info', icon: <Loader2 size={12} /> },
  queued: { cls: 'badge-neutral', icon: <Clock size={12} /> },
};

const PRIORITY_BADGES: Record<string, BadgeSpec> = {
  Urgent: { cls: 'badge-danger', icon: <Flame size={12} /> },
  High: { cls: 'badge-warning', icon: <ArrowUpRight size={12} /> },
  Normal: { cls: 'badge-info', icon: <Minus size={12} /> },
  Low: { cls: 'badge-neutral', icon: <Minus size={12} /> },
};

export function StateBadge({ state }: { state: ApplicationState | string }) {
  return renderMappedBadge(state, STATE_BADGES);
}

export function ProcessingBadge({ status }: { status: string }) {
  return renderMappedBadge(status, PROCESSING_BADGES);
}

export function PriorityBadge({ priority }: { priority: string | null | undefined }) {
  if (!priority) return null;
  return renderMappedBadge(priority, PRIORITY_BADGES);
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
              <span className="step-dot">{isDone ? <Check size={11} /> : idx + 1}</span>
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
