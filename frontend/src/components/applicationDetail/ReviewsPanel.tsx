import { useState } from 'react';
import { ClipboardCheck } from 'lucide-react';
import { apiFetch } from '../../api/client';
import type { ApplicationSummary, AuthUser, OrgUserRow, ReviewPlace } from '../../api/types';
import { formatScore } from '../../utils/format';
import { PriorityBadge } from '../StatusBadge';

interface ReviewsPanelProps {
  app: ApplicationSummary;
  reviews: ReviewPlace[];
  users: OrgUserRow[];
  currentUser: AuthUser | null;
  onRunMutation: (fn: () => Promise<void>, successMessage?: string) => Promise<void>;
}

/**
 * Renders review claiming, weighted scoring submission, blind peer reviews, and Admin reassignment.
 */
export function ReviewsPanel({
  app,
  reviews,
  users,
  currentUser,
  onRunMutation,
}: ReviewsPanelProps) {
  const [scoreForm, setScoreForm] = useState({ impact: 7, feasibility: 7, vfm: 7, comments: '' });
  const [reassignTargets, setReassignTargets] = useState<Record<string, string>>({});

  const isAdmin = currentUser?.role === 'Admin';
  const isReviewerOrAdmin = currentUser?.role === 'Reviewer' || isAdmin;

  const myClaimedReview = reviews.find(
    (r) => r.reviewer_id === currentUser?.id && r.status === 'claimed'
  );
  const mySubmittedReview = reviews.find(
    (r) => r.reviewer_id === currentUser?.id && r.status === 'submitted'
  );
  const hasOpenPlace = reviews.some((r) => r.status === 'open');
  const canAttemptClaim =
    isReviewerOrAdmin &&
    app.state === 'In review' &&
    hasOpenPlace &&
    !myClaimedReview &&
    !mySubmittedReview &&
    app.sent_to_review_by !== currentUser?.id;

  const liveWeightedPreview = (
    scoreForm.impact * 0.5 +
    scoreForm.feasibility * 0.3 +
    scoreForm.vfm * 0.2
  ).toFixed(2);

  return (
    <div className="card">
      <div className="row" style={{ justifyContent: 'space-between', marginBottom: '0.65rem' }}>
        <h2 className="section-title" style={{ margin: 0 }}>
          <ClipboardCheck size={17} /> Peer Reviews
        </h2>
        {canAttemptClaim && (
          <button
            type="button"
            className="primary small"
            onClick={() =>
              void onRunMutation(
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
            <span className="badge badge-info num">
              Weighted preview: {liveWeightedPreview} / 10.00
            </span>
          </div>
          <div className="form-grid">
            <label className="field">
              Impact (50%, 0-10)
              <input
                type="number"
                min={0}
                max={10}
                value={scoreForm.impact}
                onChange={(e) => setScoreForm((s) => ({ ...s, impact: Number(e.target.value) }))}
              />
            </label>
            <label className="field">
              Feasibility (30%, 0-10)
              <input
                type="number"
                min={0}
                max={10}
                value={scoreForm.feasibility}
                onChange={(e) =>
                  setScoreForm((s) => ({ ...s, feasibility: Number(e.target.value) }))
                }
              />
            </label>
            <label className="field">
              Value for money (20%, 0-10)
              <input
                type="number"
                min={0}
                max={10}
                value={scoreForm.vfm}
                onChange={(e) => setScoreForm((s) => ({ ...s, vfm: Number(e.target.value) }))}
              />
            </label>
          </div>
          <label className="field" style={{ marginTop: '0.6rem' }}>
            Comments
            <textarea
              rows={2}
              placeholder="Strengths, risks, conditions..."
              value={scoreForm.comments}
              onChange={(e) => setScoreForm((s) => ({ ...s, comments: e.target.value }))}
            />
          </label>
          <button
            type="button"
            className="primary"
            style={{ marginTop: '0.65rem' }}
            onClick={() =>
              void onRunMutation(
                () =>
                  apiFetch(`/api/reviews/${myClaimedReview.id}/submit`, {
                    method: 'POST',
                    json: {
                      impact: scoreForm.impact,
                      feasibility: scoreForm.feasibility,
                      value_for_money: scoreForm.vfm,
                      comments: scoreForm.comments || null,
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
                      <span
                        className={`badge ${
                          r.status === 'submitted'
                            ? 'badge-success'
                            : r.status === 'voided'
                            ? 'badge-danger'
                            : 'badge-neutral'
                        }`}
                      >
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
                              value={reassignTargets[r.id] ?? ''}
                              onChange={(e) =>
                                setReassignTargets((prev) => ({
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
                              disabled={!reassignTargets[r.id]}
                              onClick={() =>
                                void onRunMutation(
                                  () =>
                                    apiFetch(`/api/reviews/${r.id}/reassign`, {
                                      method: 'POST',
                                      json: { reviewer_id: reassignTargets[r.id] },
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
  );
}
