import { useState } from 'react';
import { Award, Banknote, Send, ShieldCheck, UserCheck, XCircle, Zap } from 'lucide-react';
import { apiFetch } from '../../api/client';
import type { ApplicationSummary, OrgUserRow } from '../../api/types';

interface WorkflowActionsPanelProps {
  app: ApplicationSummary;
  users: OrgUserRow[];
  isAdmin: boolean;
  initialAwardAmount: string;
  onRunMutation: (fn: () => Promise<void>, successMessage?: string) => Promise<void>;
}

/**
 * Displays role-gated workflow transitions and financial actions for an application.
 */
export function WorkflowActionsPanel({
  app,
  users,
  isAdmin,
  initialAwardAmount,
  onRunMutation,
}: WorkflowActionsPanelProps) {
  const [assignOfficerId, setAssignOfficerId] = useState('');
  const [lateReason, setLateReason] = useState('');
  const [declineReason, setDeclineReason] = useState('');
  const [awardAmount, setAwardAmount] = useState(initialAwardAmount);
  const [paymentRef, setPaymentRef] = useState('');

  return (
    <div className="card">
      <h2 className="section-title">
        <Zap size={17} /> Workflow Actions
      </h2>

      {app.state === 'Submitted' && (
        <div className="row" style={{ marginBottom: '0.75rem' }}>
          <button
            type="button"
            className="primary"
            onClick={() =>
              void onRunMutation(
                () =>
                  apiFetch(`/api/applications/${app.id}/pickup`, {
                    method: 'POST',
                    json: { version: app.version },
                  }),
                'Picked up application for eligibility'
              )
            }
          >
            <UserCheck size={15} /> Pick up for Eligibility
          </button>
        </div>
      )}

      {isAdmin && (app.state === 'Submitted' || app.state === 'Eligibility') && (
        <div className="row" style={{ marginBottom: '0.75rem' }}>
          <select value={assignOfficerId} onChange={(e) => setAssignOfficerId(e.target.value)}>
            <option value="">Assign Officer...</option>
            {users
              .filter((u) => u.role === 'Officer' || u.role === 'Admin')
              .map((u) => (
                <option key={u.id} value={u.id}>
                  {u.name} ({u.role})
                </option>
              ))}
          </select>
          <button
            type="button"
            disabled={!assignOfficerId}
            onClick={() =>
              void onRunMutation(
                () =>
                  apiFetch(`/api/applications/${app.id}/assign`, {
                    method: 'POST',
                    json: { officer_id: assignOfficerId, version: app.version },
                  }),
                'Officer assigned'
              )
            }
          >
            <UserCheck size={14} /> Assign Officer
          </button>
        </div>
      )}

      {isAdmin && Boolean(app.is_late) && !app.late_accepted_at && (
        <div className="banner banner-warning" style={{ marginBottom: '0.75rem' }}>
          <div style={{ width: '100%' }}>
            <div style={{ fontWeight: 600, marginBottom: '0.4rem' }}>
              Late Submission Gate: Admin approval required before sending to review.
            </div>
            <div className="row">
              <input
                type="text"
                placeholder="Reason for accepting late application"
                value={lateReason}
                onChange={(e) => setLateReason(e.target.value)}
                style={{ flex: 1 }}
              />
              <button
                type="button"
                className="primary small"
                disabled={!lateReason.trim()}
                onClick={() =>
                  void onRunMutation(
                    () =>
                      apiFetch(`/api/applications/${app.id}/accept-late`, {
                        method: 'POST',
                        json: { reason: lateReason, version: app.version },
                      }),
                    'Late application accepted'
                  )
                }
              >
                <ShieldCheck size={14} /> Accept Late
              </button>
            </div>
          </div>
        </div>
      )}

      {app.state === 'Eligibility' && (
        <div style={{ display: 'grid', gap: '0.75rem' }}>
          <div className="row">
            <button
              type="button"
              className="primary"
              onClick={() =>
                void onRunMutation(
                  () =>
                    apiFetch(`/api/applications/${app.id}/send-to-review`, {
                      method: 'POST',
                      json: { version: app.version },
                    }),
                  'Rules evaluated and sent to review'
                )
              }
            >
              <Send size={14} /> Send to Review
            </button>
          </div>
          <div className="row">
            <input
              type="text"
              placeholder="Ineligibility reason..."
              value={declineReason}
              onChange={(e) => setDeclineReason(e.target.value)}
              style={{ flex: 1 }}
            />
            <button
              type="button"
              className="danger"
              disabled={!declineReason.trim()}
              onClick={() =>
                void onRunMutation(
                  () =>
                    apiFetch(`/api/applications/${app.id}/decline-ineligible`, {
                      method: 'POST',
                      json: { reason: declineReason, version: app.version },
                    }),
                  'Application declined as ineligible'
                )
              }
            >
              <XCircle size={14} /> Decline Ineligible
            </button>
          </div>
        </div>
      )}

      {isAdmin && app.state === 'Scored' && (
        <div style={{ display: 'grid', gap: '0.75rem' }}>
          <div className="row">
            <input
              type="number"
              step="0.01"
              placeholder="Award amount"
              value={awardAmount}
              onChange={(e) => setAwardAmount(e.target.value)}
            />
            <button
              type="button"
              className="primary"
              disabled={!awardAmount}
              onClick={() =>
                void onRunMutation(
                  () =>
                    apiFetch(`/api/applications/${app.id}/award`, {
                      method: 'POST',
                      json: { amount: awardAmount, version: app.version },
                    }),
                  'Grant awarded'
                )
              }
            >
              <Award size={14} /> Award Grant
            </button>
          </div>

          <div className="row">
            <input
              type="text"
              placeholder="Decline reason..."
              value={declineReason}
              onChange={(e) => setDeclineReason(e.target.value)}
              style={{ flex: 1 }}
            />
            <button
              type="button"
              className="danger"
              disabled={!declineReason.trim()}
              onClick={() =>
                void onRunMutation(
                  () =>
                    apiFetch(`/api/applications/${app.id}/decline`, {
                      method: 'POST',
                      json: { reason: declineReason, version: app.version },
                    }),
                  'Application declined'
                )
              }
            >
              <XCircle size={14} /> Decline
            </button>
          </div>
        </div>
      )}

      {isAdmin && app.state === 'Awarded' && (
        <div className="row">
          <input
            type="text"
            placeholder="Payment reference (e.g. BACS-001)"
            value={paymentRef}
            onChange={(e) => setPaymentRef(e.target.value)}
            style={{ flex: 1 }}
          />
          <button
            type="button"
            className="primary"
            disabled={!paymentRef.trim()}
            onClick={() =>
              void onRunMutation(
                () =>
                  apiFetch(`/api/applications/${app.id}/disburse`, {
                    method: 'POST',
                    json: { payment_reference: paymentRef, version: app.version },
                  }),
                'Grant marked disbursed'
              )
            }
          >
            <Banknote size={15} /> Mark Disbursed
          </button>
        </div>
      )}

      {(app.state === 'In review' || app.state === 'Declined' || app.state === 'Disbursed') && (
        <div className="muted" style={{ fontSize: '0.84rem' }}>
          {app.state === 'In review'
            ? 'Awaiting peer reviews before scoring completes.'
            : `Application is in final state "${app.state}".`}
        </div>
      )}
    </div>
  );
}
