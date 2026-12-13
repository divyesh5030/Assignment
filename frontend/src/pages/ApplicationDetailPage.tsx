import { useCallback, useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import {
  AlertTriangle,
  Award,
  Banknote,
  Building2,
  Check,
  ClipboardCheck,
  ExternalLink,
  Eye,
  FileText,
  History,
  Link2,
  RefreshCw,
  Send,
  ShieldCheck,
  Sparkles,
  UserCheck,
  XCircle,
  Zap,
} from 'lucide-react';
import { apiFetch, ApiError } from '../api/client';
import type {
  Applicant,
  ApplicationSummary,
  ApplicationValue,
  AuditLogRow,
  FundingRound,
  OrgUserRow,
  PresenceViewer,
  ReviewPlace,
} from '../api/types';
import {
  formatDateTime,
  formatMoneyMinor,
  formatScore,
  PriorityBadge,
  ProcessingBadge,
  StateBadge,
  WorkflowStepper,
} from '../components/StatusBadge';
import { useToast } from '../components/Toast';
import { useAuth } from '../hooks/useAuth';
import { useOrgEvents } from '../hooks/useSse';

const FIELD_LABELS: Record<string, string> = {
  applicant_name: 'Applicant name',
  charity_number: 'Charity number',
  project_title: 'Project title',
  amount_requested: 'Amount requested',
  project_start_date: 'Project start date',
  duration_months: 'Duration (months)',
  contact_email: 'Contact email',
  suggested_programme: 'Suggested programme',
};

const ORDERED_FIELDS = [
  'applicant_name',
  'charity_number',
  'project_title',
  'amount_requested',
  'project_start_date',
  'duration_months',
  'contact_email',
  'suggested_programme',
];

export function ApplicationDetailPage() {
  const { id } = useParams<{ id: string }>();
  const { user } = useAuth();
  const { pushToast } = useToast();

  const [app, setApp] = useState<ApplicationSummary | null>(null);
  const [values, setValues] = useState<ApplicationValue[]>([]);
  const [reviews, setReviews] = useState<ReviewPlace[]>([]);
  const [round, setRound] = useState<FundingRound | null>(null);
  const [applicant, setApplicant] = useState<Applicant | null>(null);
  const [history, setHistory] = useState<AuditLogRow[]>([]);
  const [documentUrl, setDocumentUrl] = useState<string | null>(null);
  const [viewers, setViewers] = useState<PresenceViewer[]>([]);
  const [applicants, setApplicants] = useState<Applicant[]>([]);
  const [users, setUsers] = useState<OrgUserRow[]>([]);

  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [conflictBanner, setConflictBanner] = useState<string | null>(null);
  const [dirtyEdits, setDirtyEdits] = useState(false);

  // Editable state
  const [editFieldValues, setEditFieldValues] = useState<Record<string, { val: string; cur: string }>>({});
  const [selectedApplicantId, setSelectedApplicantId] = useState('');
  const [assignOfficerId, setAssignOfficerId] = useState('');
  const [lateReason, setLateReason] = useState('');
  const [declineReason, setDeclineReason] = useState('');
  const [awardAmount, setAwardAmount] = useState('');
  const [paymentRef, setPaymentRef] = useState('');
  const [reviewScoreForm, setReviewScoreForm] = useState<{
    impact: number;
    feasibility: number;
    vfm: number;
    comments: string;
  }>({ impact: 7, feasibility: 7, vfm: 7, comments: '' });
  const [reassignTargetByReview, setReassignTargetByReview] = useState<Record<string, string>>({});

  const loadDetail = useCallback(async () => {
    if (!id) return;
    setError(null);
    try {
      const [detailRes, applRes, usersRes] = await Promise.all([
        apiFetch<{
          application: ApplicationSummary;
          values: ApplicationValue[];
          reviews: ReviewPlace[];
          round: FundingRound | null;
          applicant: Applicant | null;
          history: AuditLogRow[];
          document_url: string | null;
        }>(`/api/applications/${id}`),
        apiFetch<{ applicants: Applicant[] }>('/api/applicants'),
        apiFetch<{ users: OrgUserRow[] }>('/api/users'),
      ]);

      setApp(detailRes.application);
      setValues(detailRes.values);
      setReviews(detailRes.reviews);
      setRound(detailRes.round);
      setApplicant(detailRes.applicant);
      setHistory(detailRes.history);
      setDocumentUrl(detailRes.document_url);
      setApplicants(applRes.applicants);
      setUsers(usersRes.users);

      setSelectedApplicantId(detailRes.application.applicant_id ?? '');
      if (detailRes.application.amount_requested_minor) {
        setAwardAmount((detailRes.application.amount_requested_minor / 100).toFixed(2));
      }

      const initialEdits: Record<string, { val: string; cur: string }> = {};
      for (const fname of ORDERED_FIELDS) {
        const row = detailRes.values.find((v) => v.field_name === fname);
        initialEdits[fname] = {
          val: row?.corrected_value ?? row?.extracted_value ?? '',
          cur: row?.corrected_currency ?? row?.extracted_currency ?? '',
        };
      }
      setEditFieldValues(initialEdits);
      setDirtyEdits(false);
      setConflictBanner(null);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to load application');
    } finally {
      setLoading(false);
    }
  }, [id]);

  useEffect(() => {
    void loadDetail();
  }, [loadDetail]);

  // Presence heartbeat every 10s + leave on unmount
  useEffect(() => {
    if (!id || !user) return;
    let active = true;
    const beat = async () => {
      try {
        const res = await apiFetch<{ viewers: PresenceViewer[] }>(
          `/api/applications/${id}/presence`,
          { method: 'POST' }
        );
        if (active) setViewers(res.viewers);
      } catch {
        // ignore if blocked by conflict
      }
    };
    void beat();
    const timer = setInterval(() => void beat(), 10_000);
    return () => {
      active = false;
      clearInterval(timer);
      void apiFetch(`/api/applications/${id}/presence`, { method: 'DELETE' }).catch(() => {});
    };
  }, [id, user]);

  useOrgEvents(Boolean(user && id), (ev) => {
    if (ev.applicationId === id) {
      void loadDetail();
    }
  });

  const runMutation = async (fn: () => Promise<void>, successMessage?: string) => {
    setError(null);
    try {
      await fn();
      if (successMessage) pushToast(successMessage, 'success');
      await loadDetail();
    } catch (err) {
      if (err instanceof ApiError && err.status === 409 && err.details?.current) {
        setConflictBanner(
          `Version conflict (409): This application was modified by someone else (latest version ${err.details.current.version}, state "${err.details.current.state}"). Reload before saving.`
        );
      } else {
        setError(err instanceof ApiError ? err.message : 'Action failed');
      }
    }
  };

  if (loading) return <div className="empty-state">Loading application...</div>;
  if (!app) {
    return (
      <div>
        <div className="banner banner-error">{error ?? 'Application not found'}</div>
        <Link to="/applications" className="btn">
          &larr; Back to applications
        </Link>
      </div>
    );
  }

  const isOfficerOrAdmin = user?.role === 'Officer' || user?.role === 'Admin';
  const isAdmin = user?.role === 'Admin';
  const isReviewerOrAdmin = user?.role === 'Reviewer' || user?.role === 'Admin';

  const myClaimedReview = reviews.find(
    (r) => r.reviewer_id === user?.id && r.status === 'claimed'
  );
  const mySubmittedReview = reviews.find(
    (r) => r.reviewer_id === user?.id && r.status === 'submitted'
  );
  const hasOpenPlace = reviews.some((r) => r.status === 'open');
  const canAttemptClaim =
    isReviewerOrAdmin &&
    app.state === 'In review' &&
    hasOpenPlace &&
    !myClaimedReview &&
    !mySubmittedReview &&
    app.sent_to_review_by !== user?.id;

  const liveWeightedPreview = (
    reviewScoreForm.impact * 0.5 +
    reviewScoreForm.feasibility * 0.3 +
    reviewScoreForm.vfm * 0.2
  ).toFixed(2);

  return (
    <div>
      <div className="page-header">
        <div>
          <Link to="/applications" className="muted">
            &larr; Back to applications
          </Link>
          <h1 style={{ marginTop: '0.25rem' }}>{app.pdf_filename}</h1>
          <div className="row" style={{ marginTop: '0.4rem' }}>
            <StateBadge state={app.state} />
            <ProcessingBadge status={app.processing_status} />
            <PriorityBadge priority={app.review_priority} />
            {Boolean(app.is_late) && (
              <span className="badge badge-danger">
                {app.late_accepted_at ? 'LATE (Accepted by Admin)' : 'LATE'}
              </span>
            )}
            <span className="badge badge-neutral mono">v{app.version}</span>
            {app.final_score_hundredths !== null && (
              <span className="badge badge-info">
                Final score: {formatScore(app.final_score_hundredths)} / 10.00
              </span>
            )}
          </div>
        </div>

        <div className="row">
          <div
            className="row"
            style={{
              background: 'var(--surface)',
              border: '1px solid var(--border)',
              padding: '0.35rem 0.65rem',
              borderRadius: 999,
            }}
            title="Live presence"
          >
            <Eye size={14} className="muted" />
            {viewers.length > 0 ? (
              viewers.map((v) => (
                <span key={v.userId} className="row" style={{ gap: '0.3rem' }}>
                  <span className="avatar sm">{v.name.slice(0, 2).toUpperCase()}</span>
                  <span style={{ fontSize: '0.78rem', fontWeight: 600 }}>{v.name}</span>
                </span>
              ))
            ) : (
              <span className="muted" style={{ fontSize: '0.78rem' }}>Just you</span>
            )}
          </div>
          <button type="button" onClick={() => void loadDetail()}>
            <RefreshCw size={15} /> Reload
          </button>
        </div>
      </div>

      <WorkflowStepper state={app.state} />

      {conflictBanner && (
        <div className="banner banner-warning">
          <div className="row">
            <AlertTriangle size={18} />
            <span>{conflictBanner}</span>
          </div>
          <button type="button" className="primary small" onClick={() => void loadDetail()}>
            Reload Latest State
          </button>
        </div>
      )}

      {error && <div className="banner banner-error">{error}</div>}
      {app.processing_status === 'failed' && app.processing_error && (
        <div className="banner banner-error">
          PDF Extraction Failed: {app.processing_error}
        </div>
      )}

      <div className="grid-detail">
        {/* Left column: Actions, Summary, Extracted Values */}
        <div>
          {isOfficerOrAdmin && (
            <div className="card">
              <h2 className="section-title"><Zap size={17} /> Workflow Actions</h2>

              {app.state === 'Submitted' && (
                <div className="row" style={{ marginBottom: '0.75rem' }}>
                  <button
                    type="button"
                    className="primary"
                    onClick={() =>
                      void runMutation(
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
                  <select
                    value={assignOfficerId}
                    onChange={(e) => setAssignOfficerId(e.target.value)}
                  >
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
                      void runMutation(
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
                          void runMutation(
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
                        void runMutation(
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
                        void runMutation(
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
                        void runMutation(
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
                        void runMutation(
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
                      void runMutation(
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
          )}

          <div className="card">
            <h2 className="section-title"><Building2 size={17} /> Summary &amp; Applicant</h2>
            <div className="grid-2" style={{ gap: '0.5rem', marginBottom: '0.85rem' }}>
              <div>
                <div className="muted" style={{ fontSize: '0.75rem' }}>Round</div>
                <strong>{round?.name ?? app.round_id}</strong>
              </div>
              <div>
                <div className="muted" style={{ fontSize: '0.75rem' }}>Linked Applicant</div>
                <strong>{applicant ? `${applicant.name} (${applicant.type})` : 'Unlinked'}</strong>
              </div>
              <div>
                <div className="muted" style={{ fontSize: '0.75rem' }}>Received</div>
                <span>{formatDateTime(app.received_at, user?.timezone)}</span>
              </div>
              <div>
                <div className="muted" style={{ fontSize: '0.75rem' }}>Requested</div>
                <strong>{formatMoneyMinor(app.amount_requested_minor, app.amount_currency)}</strong>
              </div>
              {app.awarded_amount_minor !== null && (
                <div>
                  <div className="muted" style={{ fontSize: '0.75rem' }}>Awarded</div>
                  <strong>{formatMoneyMinor(app.awarded_amount_minor, app.awarded_currency)}</strong>
                </div>
              )}
              {app.payment_reference && (
                <div>
                  <div className="muted" style={{ fontSize: '0.75rem' }}>Payment Ref</div>
                  <span className="mono">{app.payment_reference}</span>
                </div>
              )}
              {app.decline_reason && (
                <div style={{ gridColumn: '1 / -1' }}>
                  <div className="muted" style={{ fontSize: '0.75rem' }}>Decline Reason</div>
                  <span>{app.decline_reason}</span>
                </div>
              )}
            </div>

            {isOfficerOrAdmin && (
              <div className="row">
                <select
                  value={selectedApplicantId}
                  onChange={(e) => setSelectedApplicantId(e.target.value)}
                >
                  <option value="">-- Unlinked --</option>
                  {applicants.map((ap) => (
                    <option key={ap.id} value={ap.id}>
                      {ap.name} ({ap.type})
                    </option>
                  ))}
                </select>
                <button
                  type="button"
                  onClick={() =>
                    void runMutation(
                      () =>
                        apiFetch(`/api/applications/${app.id}/link-applicant`, {
                          method: 'POST',
                          json: {
                            applicant_id: selectedApplicantId || null,
                            version: app.version,
                          },
                        }),
                      'Applicant linked'
                    )
                  }
                >
                  <Link2 size={14} /> Link Applicant
                </button>
              </div>
            )}
          </div>

          <div className="card">
            <div className="row" style={{ justifyContent: 'space-between', marginBottom: '0.65rem' }}>
              <div className="row">
                <h2 style={{ margin: 0 }}>Extracted &amp; Corrected Values</h2>
                {dirtyEdits && <span className="badge badge-warning">Unsaved changes</span>}
              </div>
              {isOfficerOrAdmin && (
                <button
                  type="button"
                  className="small"
                  onClick={() =>
                    void runMutation(
                      () =>
                        apiFetch(`/api/applications/${app.id}/re-extract`, {
                          method: 'POST',
                        }),
                      'Re-extraction queued'
                    )
                  }
                >
                  <Sparkles size={13} /> Re-extract PDF
                </button>
              )}
            </div>

            <div className="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>Field</th>
                    <th>Extracted &amp; Confidence</th>
                    <th>Effective / User Correction</th>
                  </tr>
                </thead>
                <tbody>
                  {ORDERED_FIELDS.map((fname) => {
                    const row = values.find((v) => v.field_name === fname);
                    const conf = row ? Number(row.confidence) : 0;
                    const pct = Math.round(conf * 100);
                    const barClass =
                      conf >= 0.85 ? 'success' : conf >= 0.5 ? 'warning' : 'danger';
                    const editState = editFieldValues[fname] ?? { val: '', cur: '' };

                    return (
                      <tr key={fname}>
                        <td style={{ fontWeight: 600 }}>{FIELD_LABELS[fname]}</td>
                        <td style={{ minWidth: 165 }}>
                          <div>
                            {row?.extracted_value ? (
                              <>
                                {row.extracted_currency ? `${row.extracted_currency} ` : ''}
                                {row.extracted_value}
                              </>
                            ) : (
                              <span className="muted">null</span>
                            )}
                          </div>
                          <div className="row" style={{ gap: '0.4rem', marginTop: '0.25rem' }}>
                            <div className="progress-track" style={{ width: 80 }}>
                              <div className={`progress-fill ${barClass}`} style={{ width: `${pct}%` }} />
                            </div>
                            <span className="muted num" style={{ fontSize: '0.73rem' }}>{pct}%</span>
                          </div>
                        </td>
                        <td>
                          {isOfficerOrAdmin ? (
                            <div className="row" style={{ gap: '0.35rem' }}>
                              {fname === 'suggested_programme' ? (
                                <select
                                  value={editState.val}
                                  onChange={(e) => {
                                    setDirtyEdits(true);
                                    setEditFieldValues((prev) => ({
                                      ...prev,
                                      [fname]: { ...editState, val: e.target.value },
                                    }));
                                  }}
                                >
                                  <option value="">--</option>
                                  {[
                                    'Education',
                                    'Health',
                                    'Environment',
                                    'Arts and culture',
                                    'Community',
                                    'Other',
                                  ].map((p) => (
                                    <option key={p} value={p}>
                                      {p}
                                    </option>
                                  ))}
                                </select>
                              ) : (
                                <input
                                  type="text"
                                  value={editState.val}
                                  onChange={(e) => {
                                    setDirtyEdits(true);
                                    setEditFieldValues((prev) => ({
                                      ...prev,
                                      [fname]: { ...editState, val: e.target.value },
                                    }));
                                  }}
                                  style={{ width: fname === 'amount_requested' ? 110 : 195 }}
                                />
                              )}
                              {fname === 'amount_requested' && (
                                <input
                                  type="text"
                                  placeholder="GBP"
                                  maxLength={3}
                                  value={editState.cur}
                                  onChange={(e) => {
                                    setDirtyEdits(true);
                                    setEditFieldValues((prev) => ({
                                      ...prev,
                                      [fname]: {
                                        ...editState,
                                        cur: e.target.value.toUpperCase(),
                                      },
                                    }));
                                  }}
                                  style={{ width: 62 }}
                                />
                              )}
                              {row?.corrected_value !== null && row?.corrected_value !== undefined && (
                                <span className="badge badge-info">Corrected</span>
                              )}
                            </div>
                          ) : (
                            <span>
                              {row?.corrected_value ?? row?.extracted_value ?? '—'}
                            </span>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>

            {isOfficerOrAdmin && (
              <div style={{ marginTop: '0.85rem' }}>
                <button
                  type="button"
                  className="primary"
                  onClick={() =>
                    void runMutation(
                      () =>
                        apiFetch(`/api/applications/${app.id}/values`, {
                          method: 'PATCH',
                          json: {
                            version: app.version,
                            values: ORDERED_FIELDS.map((fname) => ({
                              field_name: fname,
                              corrected_value: editFieldValues[fname]?.val.trim() || null,
                              ...(fname === 'amount_requested'
                                ? {
                                    corrected_currency:
                                      editFieldValues[fname]?.cur.trim() || null,
                                  }
                                : {}),
                            })),
                          },
                        }),
                      'Corrected values saved'
                    )
                  }
                >
                  <Check size={14} /> Save Corrections
                </button>
              </div>
            )}
          </div>
        </div>

        {/* Right column: Document, Reviews, History */}
        <div>
          <div className="card">
            <div className="row" style={{ justifyContent: 'space-between', marginBottom: '0.65rem' }}>
              <h2 className="section-title" style={{ margin: 0 }}><FileText size={17} /> Document Preview</h2>
              {documentUrl && (
                <a href={documentUrl} target="_blank" rel="noreferrer" className="btn small">
                  <ExternalLink size={14} /> Open Presigned PDF
                </a>
              )}
            </div>
            {documentUrl ? (
              <iframe
                title="Application PDF"
                src={documentUrl}
                style={{ width: '100%', height: 360, border: '1px solid var(--border)', borderRadius: 6 }}
              />
            ) : (
              <div className="muted">Document URL unavailable.</div>
            )}
          </div>

          <div className="card">
            <div className="row" style={{ justifyContent: 'space-between', marginBottom: '0.65rem' }}>
              <h2 className="section-title" style={{ margin: 0 }}><ClipboardCheck size={17} /> Peer Reviews</h2>
              {canAttemptClaim && (
                <button
                  type="button"
                  className="primary small"
                  onClick={() =>
                    void runMutation(
                      () =>
                        apiFetch(`/api/applications/${app.id}/reviews/claim`, {
                          method: 'POST',
                        }),
                      'Review place claimed'
                    )
                  }
                >
                  Claim Review Place
                </button>
              )}
            </div>

            {myClaimedReview && (
              <div
                style={{
                  background: 'var(--surface-muted)',
                  border: '1px solid var(--border)',
                  padding: '0.95rem',
                  borderRadius: 8,
                  marginBottom: '0.9rem',
                }}
              >
                <div className="row" style={{ justifyContent: 'space-between', marginBottom: '0.55rem' }}>
                  <h3 style={{ margin: 0 }}>Score Review (Place #{myClaimedReview.place_number})</h3>
                  <span className="badge badge-info num">Weighted preview: {liveWeightedPreview} / 10.00</span>
                </div>
                <div className="form-grid">
                  <label className="field">
                    Impact (50%, 0-10)
                    <input
                      type="number"
                      min={0}
                      max={10}
                      value={reviewScoreForm.impact}
                      onChange={(e) =>
                        setReviewScoreForm((s) => ({ ...s, impact: Number(e.target.value) }))
                      }
                    />
                  </label>
                  <label className="field">
                    Feasibility (30%, 0-10)
                    <input
                      type="number"
                      min={0}
                      max={10}
                      value={reviewScoreForm.feasibility}
                      onChange={(e) =>
                        setReviewScoreForm((s) => ({ ...s, feasibility: Number(e.target.value) }))
                      }
                    />
                  </label>
                  <label className="field">
                    Value for money (20%, 0-10)
                    <input
                      type="number"
                      min={0}
                      max={10}
                      value={reviewScoreForm.vfm}
                      onChange={(e) =>
                        setReviewScoreForm((s) => ({ ...s, vfm: Number(e.target.value) }))
                      }
                    />
                  </label>
                </div>
                <label className="field" style={{ marginTop: '0.6rem' }}>
                  Comments
                  <textarea
                    rows={2}
                    placeholder="Strengths, risks, conditions..."
                    value={reviewScoreForm.comments}
                    onChange={(e) =>
                      setReviewScoreForm((s) => ({ ...s, comments: e.target.value }))
                    }
                  />
                </label>
                <button
                  type="button"
                  className="primary"
                  style={{ marginTop: '0.65rem' }}
                  onClick={() =>
                    void runMutation(
                      () =>
                        apiFetch(`/api/reviews/${myClaimedReview.id}/submit`, {
                          method: 'POST',
                          json: {
                            impact: reviewScoreForm.impact,
                            feasibility: reviewScoreForm.feasibility,
                            value_for_money: reviewScoreForm.vfm,
                            comments: reviewScoreForm.comments || null,
                          },
                        }),
                      'Review submitted'
                    )
                  }
                >
                  Submit Review
                </button>
              </div>
            )}

            {reviews.length === 0 ? (
              <div className="muted">No review places created yet.</div>
            ) : (
              <div className="table-wrap">
                <table>
                  <thead>
                    <tr>
                      <th>Place</th>
                      <th>Status</th>
                      <th>Reviewer</th>
                      <th>Score</th>
                      {isAdmin && <th>Reassign</th>}
                    </tr>
                  </thead>
                  <tbody>
                    {reviews.map((r) => {
                      const revUser = users.find((u) => u.id === r.reviewer_id);
                      return (
                        <tr key={r.id}>
                          <td>
                            #{r.place_number} <PriorityBadge priority={r.priority} />
                          </td>
                          <td>
                            <span className={`badge ${r.status === 'submitted' ? 'badge-success' : r.status === 'voided' ? 'badge-danger' : 'badge-neutral'}`}>
                              {r.status}
                            </span>
                          </td>
                          <td>
                            {r.hidden_until_submitted
                              ? 'Hidden until you submit'
                              : revUser?.name ?? (r.reviewer_id ? r.reviewer_id.slice(0, 8) : 'Open')}
                          </td>
                          <td>
                            {r.hidden_until_submitted ? (
                              <span className="muted">Hidden</span>
                            ) : r.weighted_score_hundredths !== null ? (
                              <div>
                                <strong className="num">{formatScore(r.weighted_score_hundredths)}</strong>
                                <div className="muted num" style={{ fontSize: '0.75rem' }}>
                                  I:{r.impact_score} · F:{r.feasibility_score} · V:{r.vfm_score}
                                </div>
                                {r.comments && (
                                  <div style={{ fontSize: '0.8rem', marginTop: '0.2rem' }}>
                                    {r.comments}
                                  </div>
                                )}
                              </div>
                            ) : (
                              '—'
                            )}
                          </td>
                          {isAdmin && (
                            <td>
                              {(r.status === 'open' || r.status === 'claimed') && (
                                <div className="row" style={{ gap: '0.25rem' }}>
                                  <select
                                    value={reassignTargetByReview[r.id] ?? ''}
                                    onChange={(e) =>
                                      setReassignTargetByReview((prev) => ({
                                        ...prev,
                                        [r.id]: e.target.value,
                                      }))
                                    }
                                  >
                                    <option value="">Reviewer...</option>
                                    {users
                                      .filter((u) => u.role === 'Reviewer' || u.role === 'Admin')
                                      .map((u) => (
                                        <option key={u.id} value={u.id}>
                                          {u.name}
                                        </option>
                                      ))}
                                  </select>
                                  <button
                                    type="button"
                                    className="small"
                                    disabled={!reassignTargetByReview[r.id]}
                                    onClick={() =>
                                      void runMutation(
                                        () =>
                                          apiFetch(`/api/reviews/${r.id}/reassign`, {
                                            method: 'POST',
                                            json: { reviewer_id: reassignTargetByReview[r.id] },
                                          }),
                                        'Review reassigned'
                                      )
                                    }
                                  >
                                    Assign
                                  </button>
                                </div>
                              )}
                            </td>
                          )}
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </div>

          <div className="card">
            <h2 className="section-title"><History size={17} /> Audit History</h2>
            {history.length === 0 ? (
              <div className="muted">No audit history yet.</div>
            ) : (
              <div className="table-wrap">
                <table>
                  <thead>
                    <tr>
                      <th>When</th>
                      <th>Action</th>
                      <th>Actor</th>
                      <th>Details</th>
                    </tr>
                  </thead>
                  <tbody>
                    {history.map((h) => (
                      <tr key={h.id}>
                        <td className="num">{formatDateTime(h.created_at, user?.timezone)}</td>
                        <td className="mono">{h.action}</td>
                        <td>
                          {h.actor_name ?? (h.api_key_id ? `API Key ${h.api_key_id.slice(0, 8)}` : 'System')}
                        </td>
                        <td className="mono" style={{ maxWidth: 260, wordBreak: 'break-word' }}>
                          {h.after_json
                            ? typeof h.after_json === 'string'
                              ? h.after_json
                              : JSON.stringify(h.after_json)
                            : '—'}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
