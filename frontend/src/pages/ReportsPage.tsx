import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { apiFetch, ApiError } from '../api/client';
import type { FundingRound } from '../api/types';
import { formatMoneyMinor, StateBadge } from '../components/StatusBadge';

export function ReportsPage() {
  const [rounds, setRounds] = useState<FundingRound[]>([]);
  const [roundId, setRoundId] = useState('');
  const [dateFrom, setDateFrom] = useState('');
  const [dateTo, setDateTo] = useState('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [ranking, setRanking] = useState<any[]>([]);
  const [budgetUse, setBudgetUse] = useState<any[]>([]);
  const [decisionTimes, setDecisionTimes] = useState<{
    decided_count: number;
    average_days_to_decision: number | null;
  } | null>(null);
  const [pendingReviews, setPendingReviews] = useState<{
    by_reviewer: any[];
    open_unclaimed_places: number;
  } | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const qs = new URLSearchParams();
      if (roundId) qs.set('round_id', roundId);
      if (dateFrom) qs.set('date_from', dateFrom);
      if (dateTo) qs.set('date_to', dateTo);
      const q = qs.toString() ? `?${qs.toString()}` : '';

      const [rList, rankRes, budRes, decRes, pendRes] = await Promise.all([
        apiFetch<{ rounds: FundingRound[] }>('/api/rounds'),
        apiFetch<{ ranking: any[] }>(`/api/reports/round-ranking${q}`),
        apiFetch<{ rounds: any[] }>(`/api/reports/budget-use${q}`),
        apiFetch<{ decided_count: number; average_days_to_decision: number | null }>(
          `/api/reports/decision-times${q}`
        ),
        apiFetch<{ by_reviewer: any[]; open_unclaimed_places: number }>(
          `/api/reports/pending-reviews${q}`
        ),
      ]);
      setRounds(rList.rounds);
      setRanking(rankRes.ranking);
      setBudgetUse(budRes.rounds);
      setDecisionTimes(decRes);
      setPendingReviews(pendRes);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to load reports');
    } finally {
      setLoading(false);
    }
  }, [roundId, dateFrom, dateTo]);

  useEffect(() => {
    void load();
  }, [load]);

  return (
    <div>
      <div className="page-header">
        <h1>Admin Reports</h1>
      </div>

      <div className="card">
        <div className="form-grid">
          <label className="field">
            Round Filter
            <select value={roundId} onChange={(e) => setRoundId(e.target.value)}>
              <option value="">All rounds</option>
              {rounds.map((r) => (
                <option key={r.id} value={r.id}>
                  {r.name}
                </option>
              ))}
            </select>
          </label>
          <label className="field">
            Received From
            <input type="date" value={dateFrom} onChange={(e) => setDateFrom(e.target.value)} />
          </label>
          <label className="field">
            Received To
            <input type="date" value={dateTo} onChange={(e) => setDateTo(e.target.value)} />
          </label>
        </div>
      </div>

      {error && <div className="banner banner-error">{error}</div>}

      {loading ? (
        <div className="card empty-state">Loading reports...</div>
      ) : (
        <>
          <div className="grid-2">
            <div className="card">
              <h2>Turnaround: Received to Decision</h2>
              <div style={{ fontSize: '2rem', fontWeight: 700 }}>
                {decisionTimes?.average_days_to_decision !== null &&
                decisionTimes?.average_days_to_decision !== undefined
                  ? `${decisionTimes.average_days_to_decision} days`
                  : '—'}
              </div>
              <div className="muted">
                Based on {decisionTimes?.decided_count ?? 0} decided application(s)
              </div>
            </div>

            <div className="card">
              <h2>Pending Reviews per Reviewer</h2>
              <div className="muted" style={{ marginBottom: '0.5rem' }}>
                Open unclaimed places: <strong>{pendingReviews?.open_unclaimed_places ?? 0}</strong>
              </div>
              <div className="table-wrap">
                <table>
                  <thead>
                    <tr>
                      <th>Reviewer</th>
                      <th>Role</th>
                      <th>Claimed Pending</th>
                    </tr>
                  </thead>
                  <tbody>
                    {(pendingReviews?.by_reviewer ?? []).map((rev) => (
                      <tr key={rev.reviewer_id}>
                        <td>{rev.reviewer_name}</td>
                        <td>{rev.reviewer_role}</td>
                        <td>
                          <strong>{rev.pending_count}</strong>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          </div>

          <div className="card">
            <h2>Budget Use per Round &amp; Programme</h2>
            {budgetUse.length === 0 ? (
              <div className="empty-state">No funding rounds found.</div>
            ) : (
              budgetUse.map((b) => (
                <div
                  key={b.round_id}
                  style={{
                    borderBottom: '1px solid var(--border)',
                    paddingBottom: '0.75rem',
                    marginBottom: '0.75rem',
                  }}
                >
                  <div className="row" style={{ justifyContent: 'space-between', marginBottom: '0.4rem' }}>
                    <strong>{b.round_name}</strong>
                    <span>
                      Budget: <strong>{formatMoneyMinor(b.budget_minor, b.currency)}</strong> ·
                      Awarded (unpaid): {formatMoneyMinor(b.awarded_minor, b.currency)} · Disbursed:{' '}
                      {formatMoneyMinor(b.disbursed_minor, b.currency)} · Remaining:{' '}
                      <strong>{formatMoneyMinor(b.remaining_minor, b.currency)}</strong>
                    </span>
                  </div>
                  {b.by_programme.length > 0 ? (
                    <div className="table-wrap">
                      <table>
                        <thead>
                          <tr>
                            <th>Programme</th>
                            <th>Awarded (Pending Payment)</th>
                            <th>Disbursed</th>
                            <th>Total Committed</th>
                          </tr>
                        </thead>
                        <tbody>
                          {b.by_programme.map((p: any) => (
                            <tr key={p.programme}>
                              <td>{p.programme}</td>
                              <td>{formatMoneyMinor(p.awarded_minor, b.currency)}</td>
                              <td>{formatMoneyMinor(p.disbursed_minor, b.currency)}</td>
                              <td>{formatMoneyMinor(p.total_committed_minor, b.currency)}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  ) : (
                    <div className="muted">No awarded or disbursed applications yet.</div>
                  )}
                </div>
              ))
            )}
          </div>

          <div className="card">
            <h2>Round Ranking (Scored Applications)</h2>
            {ranking.length === 0 ? (
              <div className="empty-state">No scored applications in this filter range.</div>
            ) : (
              <div className="table-wrap">
                <table>
                  <thead>
                    <tr>
                      <th>Rank</th>
                      <th>Application</th>
                      <th>Applicant</th>
                      <th>Round</th>
                      <th>Reviews</th>
                      <th>Final Score</th>
                      <th>State</th>
                    </tr>
                  </thead>
                  <tbody>
                    {ranking.map((r) => (
                      <tr key={r.id}>
                        <td>
                          <strong>#{r.rank}</strong>
                        </td>
                        <td>
                          <Link to={`/applications/${r.id}`}>{r.id.slice(0, 12)}...</Link>
                        </td>
                        <td>{r.applicant_name ?? '—'}</td>
                        <td>{r.round_name ?? '—'}</td>
                        <td>{r.review_count}</td>
                        <td>
                          <strong>{r.final_score}</strong>
                        </td>
                        <td>
                          <StateBadge state={r.state} />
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
