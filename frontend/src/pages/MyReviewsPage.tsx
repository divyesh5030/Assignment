import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { Link } from 'react-router-dom';
import { apiFetch, ApiError } from '../api/client';
import type { Applicant, ConflictItem, ReviewPlace } from '../api/types';
import { formatDateTime, formatMoneyMinor, formatScore, StateBadge } from '../components/StatusBadge';
import { useAuth } from '../hooks/useAuth';
import { useOrgEvents } from '../hooks/useSse';

export function MyReviewsPage() {
  const { user } = useAuth();
  const [assigned, setAssigned] = useState<ReviewPlace[]>([]);
  const [claimable, setClaimable] = useState<ReviewPlace[]>([]);
  const [conflicts, setConflicts] = useState<ConflictItem[]>([]);
  const [applicants, setApplicants] = useState<Applicant[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);

  const [conflictApplicantId, setConflictApplicantId] = useState('');
  const [conflictReason, setConflictReason] = useState('');

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [revRes, confRes, applRes] = await Promise.all([
        apiFetch<{ assigned: ReviewPlace[]; claimable: ReviewPlace[] }>('/api/reviews/mine'),
        apiFetch<{ conflicts: ConflictItem[] }>('/api/conflicts'),
        apiFetch<{ applicants: Applicant[] }>('/api/applicants'),
      ]);
      setAssigned(revRes.assigned);
      setClaimable(revRes.claimable);
      setConflicts(confRes.conflicts);
      setApplicants(applRes.applicants);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to load reviews');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  useOrgEvents(Boolean(user), (ev) => {
    if (ev.type.startsWith('review.') || ev.type === 'application.status_changed') {
      void load();
    }
  });

  const handleClaim = async (appId: string) => {
    setError(null);
    setMsg(null);
    try {
      await apiFetch(`/api/applications/${appId}/reviews/claim`, { method: 'POST' });
      setMsg('Review place claimed! Open the application to submit your score.');
      await load();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not claim review');
    }
  };

  const handleAddConflict = async (e: FormEvent) => {
    e.preventDefault();
    if (!conflictApplicantId) return;
    setError(null);
    setMsg(null);
    try {
      const res = await apiFetch<{ voidedReviewIds: string[] }>('/api/conflicts', {
        method: 'POST',
        json: { applicant_id: conflictApplicantId, reason: conflictReason || null },
      });
      setConflictApplicantId('');
      setConflictReason('');
      setMsg(
        res.voidedReviewIds.length > 0
          ? `Conflict declared; ${res.voidedReviewIds.length} active review(s) voided and replaced.`
          : 'Conflict declared.'
      );
      await load();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to declare conflict');
    }
  };

  const handleRemoveConflict = async (id: string) => {
    setError(null);
    try {
      await apiFetch(`/api/conflicts/${id}`, { method: 'DELETE' });
      await load();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to remove conflict');
    }
  };

  const pendingAssigned = assigned.filter((r) => r.status === 'claimed');
  const submittedAssigned = assigned.filter((r) => r.status === 'submitted');

  return (
    <div>
      <div className="page-header">
        <h1>My Reviews &amp; Conflicts of Interest</h1>
      </div>

      {error && <div className="banner banner-error">{error}</div>}
      {msg && <div className="banner banner-success">{msg}</div>}

      {loading ? (
        <div className="card empty-state">Loading reviews...</div>
      ) : (
        <>
          <div className="card">
            <h2>Pending Reviews ({pendingAssigned.length})</h2>
            {pendingAssigned.length === 0 ? (
              <div className="muted">No claimed pending reviews. Claim an open place below.</div>
            ) : (
              <div className="table-wrap">
                <table>
                  <thead>
                    <tr>
                      <th>Application</th>
                      <th>Priority</th>
                      <th>Programme</th>
                      <th>Requested</th>
                      <th>Action</th>
                    </tr>
                  </thead>
                  <tbody>
                    {pendingAssigned.map((r) => (
                      <tr key={r.id}>
                        <td>
                          <Link to={`/applications/${r.application_id}`} style={{ fontWeight: 600 }}>
                            {r.application_id.slice(0, 12)}...
                          </Link>
                        </td>
                        <td>
                          <span className="badge badge-warning">{r.priority}</span>
                        </td>
                        <td>{r.programme ?? '—'}</td>
                        <td>{formatMoneyMinor(r.amount_requested_minor, r.amount_currency)}</td>
                        <td>
                          <Link to={`/applications/${r.application_id}`} className="btn primary small">
                            Score Application
                          </Link>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>

          <div className="card">
            <h2>Open Review Places You Can Claim ({claimable.length})</h2>
            {claimable.length === 0 ? (
              <div className="muted">No open review places available right now.</div>
            ) : (
              <div className="table-wrap">
                <table>
                  <thead>
                    <tr>
                      <th>Application</th>
                      <th>Priority</th>
                      <th>Programme</th>
                      <th>Requested</th>
                      <th>Received</th>
                      <th>Action</th>
                    </tr>
                  </thead>
                  <tbody>
                    {claimable.map((r) => (
                      <tr key={r.id}>
                        <td>
                          <Link to={`/applications/${r.application_id}`}>
                            {r.application_id.slice(0, 12)}...
                          </Link>
                        </td>
                        <td>
                          <span className="badge badge-info">{r.priority}</span>
                        </td>
                        <td>{r.programme ?? '—'}</td>
                        <td>{formatMoneyMinor(r.amount_requested_minor, r.amount_currency)}</td>
                        <td>{formatDateTime(r.received_at, user?.timezone)}</td>
                        <td>
                          <button
                            type="button"
                            className="primary small"
                            onClick={() => void handleClaim(r.application_id)}
                          >
                            Claim Place #{r.place_number}
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>

          <div className="card">
            <h2>Submitted Reviews ({submittedAssigned.length})</h2>
            {submittedAssigned.length === 0 ? (
              <div className="muted">No submitted reviews yet.</div>
            ) : (
              <div className="table-wrap">
                <table>
                  <thead>
                    <tr>
                      <th>Application</th>
                      <th>App State</th>
                      <th>Weighted Score</th>
                      <th>Submitted</th>
                    </tr>
                  </thead>
                  <tbody>
                    {submittedAssigned.map((r) => (
                      <tr key={r.id}>
                        <td>
                          <Link to={`/applications/${r.application_id}`}>
                            {r.application_id.slice(0, 12)}...
                          </Link>
                        </td>
                        <td>{r.application_state ? <StateBadge state={r.application_state} /> : '—'}</td>
                        <td>
                          <strong>{formatScore(r.weighted_score_hundredths)}</strong>
                        </td>
                        <td>{formatDateTime(r.submitted_at, user?.timezone)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>

          <div className="card">
            <h2>My Declared Conflicts of Interest</h2>
            <p className="muted" style={{ marginTop: 0 }}>
              Applications from these applicants are hidden from you. Declaring a conflict voids
              any active/scored review you submitted for that applicant.
            </p>
            <form onSubmit={(e) => void handleAddConflict(e)} className="form-grid" style={{ marginBottom: '1rem' }}>
              <label className="field">
                Applicant
                <select
                  value={conflictApplicantId}
                  onChange={(e) => setConflictApplicantId(e.target.value)}
                  required
                >
                  <option value="">Select applicant...</option>
                  {applicants.map((a) => (
                    <option key={a.id} value={a.id}>
                      {a.name} ({a.type})
                    </option>
                  ))}
                </select>
              </label>
              <label className="field">
                Reason (optional)
                <input
                  value={conflictReason}
                  onChange={(e) => setConflictReason(e.target.value)}
                  placeholder="Trustee, relative, former employee..."
                />
              </label>
              <button type="submit" className="primary">
                Declare Conflict
              </button>
            </form>

            {conflicts.length === 0 ? (
              <div className="muted">No conflicts declared.</div>
            ) : (
              <div className="table-wrap">
                <table>
                  <thead>
                    <tr>
                      <th>Applicant</th>
                      <th>Type</th>
                      <th>Reason</th>
                      <th>Declared</th>
                      <th>Action</th>
                    </tr>
                  </thead>
                  <tbody>
                    {conflicts.map((c) => (
                      <tr key={c.id}>
                        <td style={{ fontWeight: 600 }}>{c.applicant_name}</td>
                        <td>{c.applicant_type}</td>
                        <td>{c.reason ?? '—'}</td>
                        <td>{formatDateTime(c.created_at, user?.timezone)}</td>
                        <td>
                          <button
                            type="button"
                            className="small danger"
                            onClick={() => void handleRemoveConflict(c.id)}
                          >
                            Remove
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </>
      )}
    </div>
  );
}
