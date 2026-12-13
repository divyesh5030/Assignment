import { useCallback, useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import {
  AlertTriangle,
  Building2,
  ExternalLink,
  Eye,
  FileText,
  Link2,
  RefreshCw,
} from 'lucide-react';
import { apiFetch, ApiError, getErrorMessage } from '../api/client';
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
import { AuditHistoryPanel } from '../components/applicationDetail/AuditHistoryPanel';
import { ExtractedFieldsPanel } from '../components/applicationDetail/ExtractedFieldsPanel';
import { ReviewsPanel } from '../components/applicationDetail/ReviewsPanel';
import { WorkflowActionsPanel } from '../components/applicationDetail/WorkflowActionsPanel';
import {
  PriorityBadge,
  ProcessingBadge,
  StateBadge,
  WorkflowStepper,
} from '../components/StatusBadge';
import { useToast } from '../components/Toast';
import { ErrorBanner } from '../components/ui/Banner';
import { PageHeader } from '../components/ui/PageHeader';
import { ORDERED_APPLICATION_FIELDS } from '../constants/domain';
import { useAuth } from '../hooks/useAuth';
import { useOrgEvents } from '../hooks/useSse';
import { formatDateTime, formatMoneyMinor, formatScore } from '../utils/format';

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

  const [editFieldValues, setEditFieldValues] = useState<Record<string, { val: string; cur: string }>>({});
  const [selectedApplicantId, setSelectedApplicantId] = useState('');
  const [awardAmount, setAwardAmount] = useState('');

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
      for (const fname of ORDERED_APPLICATION_FIELDS) {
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
      setError(getErrorMessage(err, 'Failed to load application'));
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
        setError(getErrorMessage(err, 'Action failed'));
      }
    }
  };

  if (loading) return <div className="empty-state">Loading application...</div>;
  if (!app) {
    return (
      <div>
        <ErrorBanner error={error ?? 'Application not found'} />
        <Link to="/applications" className="btn">
          &larr; Back to applications
        </Link>
      </div>
    );
  }

  const isOfficerOrAdmin = user?.role === 'Officer' || user?.role === 'Admin';
  const isAdmin = user?.role === 'Admin';

  return (
    <div>
      <PageHeader
        title={app.pdf_filename}
        backTo="/applications"
        backLabel="Back to applications"
        badges={
          <>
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
          </>
        }
        actions={
          <>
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
                <span className="muted" style={{ fontSize: '0.78rem' }}>
                  Just you
                </span>
              )}
            </div>
            <button type="button" onClick={() => void loadDetail()}>
              <RefreshCw size={15} /> Reload
            </button>
          </>
        }
      />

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

      <ErrorBanner error={error} />
      {app.processing_status === 'failed' && app.processing_error && (
        <ErrorBanner error={`PDF Extraction Failed: ${app.processing_error}`} />
      )}

      <div className="grid-detail">
        <div>
          {isOfficerOrAdmin && (
            <WorkflowActionsPanel
              app={app}
              users={users}
              isAdmin={isAdmin}
              initialAwardAmount={awardAmount}
              onRunMutation={runMutation}
            />
          )}

          <div className="card">
            <h2 className="section-title">
              <Building2 size={17} /> Summary &amp; Applicant
            </h2>
            <div className="grid-2" style={{ gap: '0.5rem', marginBottom: '0.85rem' }}>
              <div>
                <div className="muted" style={{ fontSize: '0.75rem' }}>
                  Round
                </div>
                <strong>{round?.name ?? app.round_id}</strong>
              </div>
              <div>
                <div className="muted" style={{ fontSize: '0.75rem' }}>
                  Linked Applicant
                </div>
                <strong>{applicant ? `${applicant.name} (${applicant.type})` : 'Unlinked'}</strong>
              </div>
              <div>
                <div className="muted" style={{ fontSize: '0.75rem' }}>
                  Received
                </div>
                <span>{formatDateTime(app.received_at, user?.timezone)}</span>
              </div>
              <div>
                <div className="muted" style={{ fontSize: '0.75rem' }}>
                  Requested
                </div>
                <strong>{formatMoneyMinor(app.amount_requested_minor, app.amount_currency)}</strong>
              </div>
              {app.awarded_amount_minor !== null && (
                <div>
                  <div className="muted" style={{ fontSize: '0.75rem' }}>
                    Awarded
                  </div>
                  <strong>{formatMoneyMinor(app.awarded_amount_minor, app.awarded_currency)}</strong>
                </div>
              )}
              {app.payment_reference && (
                <div>
                  <div className="muted" style={{ fontSize: '0.75rem' }}>
                    Payment Ref
                  </div>
                  <span className="mono">{app.payment_reference}</span>
                </div>
              )}
              {app.decline_reason && (
                <div style={{ gridColumn: '1 / -1' }}>
                  <div className="muted" style={{ fontSize: '0.75rem' }}>
                    Decline Reason
                  </div>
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

          <ExtractedFieldsPanel
            applicationId={app.id}
            version={app.version}
            values={values}
            editFieldValues={editFieldValues}
            dirtyEdits={dirtyEdits}
            isOfficerOrAdmin={isOfficerOrAdmin}
            onFieldChange={(fieldName, next) => {
              setDirtyEdits(true);
              setEditFieldValues((prev) => ({ ...prev, [fieldName]: next }));
            }}
            onRunMutation={runMutation}
          />
        </div>

        <div>
          <div className="card">
            <div className="row" style={{ justifyContent: 'space-between', marginBottom: '0.65rem' }}>
              <h2 className="section-title" style={{ margin: 0 }}>
                <FileText size={17} /> Document Preview
              </h2>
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

          <ReviewsPanel
            app={app}
            reviews={reviews}
            users={users}
            currentUser={user}
            onRunMutation={runMutation}
          />

          <AuditHistoryPanel history={history} timezone={user?.timezone} />
        </div>
      </div>
    </div>
  );
}
