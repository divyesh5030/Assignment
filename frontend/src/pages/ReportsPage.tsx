import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { ClipboardList, Inbox, Timer, Trophy, Users, Wallet } from 'lucide-react';
import { apiFetch, getErrorMessage } from '../api/client';
import type { FundingRound } from '../api/types';
import { StateBadge } from '../components/StatusBadge';
import { ErrorBanner } from '../components/ui/Banner';
import { PageHeader } from '../components/ui/PageHeader';
import { formatMoneyMinor } from '../utils/format';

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
      setError(getErrorMessage(err, 'Failed to load reports'));
    } finally {
      setLoading(false);
    }
  }, [roundId, dateFrom, dateTo]);

  useEffect(() => {
    void load();
  }, [load]);

  const totalPendingClaimed = (pendingReviews?.by_reviewer ?? []).reduce(
    (sum, r) => sum + Number(r.pending_count ?? 0),
    0
  );

  return (
    <div>
      <PageHeader
        title="Admin Reports"
        subtitle="Round rankings, budget utilisation by programme, decision turnaround, and reviewer workload."
      />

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

      <ErrorBanner error={error} />

      {loading ? (
        <div className="card empty-state">Loading reports...</div>
      ) : (
        <>
          <div className="kpi-grid">
            <div className="kpi-card">
              <div className="kpi-head">
                <span className="kpi-label">Avg Days to Decision</span>
                <span className="kpi-icon"><Timer size={15} /></span>
              </div>
              <div className="kpi-value">
                {decisionTimes?.average_days_to_decision !== null &&
                decisionTimes?.average_days_to_decision !== undefined
                  ? `${decisionTimes.average_days_to_decision}d`
                  : '—'}
              </div>
              <div className="kpi-hint">{decisionTimes?.decided_count ?? 0} decided application(s)</div>
            </div>
            <div className="kpi-card">
              <div className="kpi-head">
                <span className="kpi-label">Scored Applications</span>
                <span className="kpi-icon"><Trophy size={15} /></span>
              </div>
              <div className="kpi-value">{ranking.length}</div>
              <div className="kpi-hint">Included in ranking</div>
            </div>
            <div className="kpi-card">
              <div className="kpi-head">
                <span className="kpi-label">Pending Claimed Reviews</span>
                <span className="kpi-icon"><ClipboardList size={15} /></span>
              </div>
              <div className="kpi-value">{totalPendingClaimed}</div>
              <div className="kpi-hint">In progress with reviewers</div>
            </div>
            <div className="kpi-card">
              <div className="kpi-head">
                <span className="kpi-label">Open Unclaimed Places</span>
                <span className="kpi-icon"><Inbox size={15} /></span>
              </div>
              <div className="kpi-value">{pendingReviews?.open_unclaimed_places ?? 0}</div>
              <div className="kpi-hint">Awaiting claim</div>
            </div>
          </div>

          <div className="card">
            <h2 className="section-title"><Wallet size={17} /> Budget Use per Round &amp; Programme</h2>
            {budgetUse.length === 0 ? (
              <div className="empty-state">No funding rounds found.</div>
            ) : (
              budgetUse.map((b) => {
                const pct =
                  b.budget_minor > 0
                    ? Math.min(100, Math.round((b.committed_minor / b.budget_minor) * 100))
                    : 0;
                const fillClass = pct >= 95 ? 'danger' : pct >= 75 ? 'warning' : 'success';

                return (
                  <div
                    key={b.round_id}
                    style={{
                      borderBottom: '1px solid var(--border)',
                      paddingBottom: '1rem',
                      marginBottom: '1rem',
                    }}
                  >
                    <div className="row" style={{ justifyContent: 'space-between', marginBottom: '0.4rem' }}>
                      <strong style={{ fontSize: '1rem' }}>{b.round_name}</strong>
                      <span className="num">
                        Committed: <strong>{formatMoneyMinor(b.committed_minor, b.currency)}</strong> /{' '}
                        {formatMoneyMinor(b.budget_minor, b.currency)} ({pct}%) · Remaining:{' '}
                        <strong>{formatMoneyMinor(b.remaining_minor, b.currency)}</strong>
                      </span>
                    </div>

                    <div className="progress-track" style={{ height: 10, marginBottom: '0.75rem' }}>
                      <div className={`progress-fill ${fillClass}`} style={{ width: `${pct}%` }} />
                    </div>

                    {b.by_programme.length > 0 ? (
                      <div className="table-wrap">
                        <table>
                          <thead>
                            <tr>
                              <th>Programme</th>
                              <th className="num">Awarded (Unpaid)</th>
                              <th className="num">Disbursed</th>
                              <th className="num">Total Committed</th>
                            </tr>
                          </thead>
                          <tbody>
                            {b.by_programme.map((p: any) => (
                              <tr key={p.programme}>
                                <td>
                                  <span className="badge badge-neutral">{p.programme}</span>
                                </td>
                                <td className="num">{formatMoneyMinor(p.awarded_minor, b.currency)}</td>
                                <td className="num">{formatMoneyMinor(p.disbursed_minor, b.currency)}</td>
                                <td className="num">
                                  <strong>{formatMoneyMinor(p.total_committed_minor, b.currency)}</strong>
                                </td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    ) : (
                      <div className="muted">No awarded or disbursed applications yet.</div>
                    )}
                  </div>
                );
              })
            )}
          </div>

          <div className="grid-2">
            <div className="card">
              <h2 className="section-title"><Trophy size={17} /> Round Ranking (Shared Ties)</h2>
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
                        <th className="num">Reviews</th>
                        <th className="num">Score</th>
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
                            <Link to={`/applications/${r.id}`} className="mono">
                              {r.id.slice(0, 10)}...
                            </Link>
                          </td>
                          <td>{r.applicant_name ?? '—'}</td>
                          <td className="num">{r.review_count}</td>
                          <td className="num">
                            <span className="badge badge-info">{r.final_score}</span>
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

            <div className="card">
              <h2 className="section-title"><Users size={17} /> Pending Reviews per Reviewer</h2>
              <div className="table-wrap">
                <table>
                  <thead>
                    <tr>
                      <th>Reviewer</th>
                      <th>Role</th>
                      <th className="num">Claimed Pending</th>
                    </tr>
                  </thead>
                  <tbody>
                    {(pendingReviews?.by_reviewer ?? []).map((rev) => (
                      <tr key={rev.reviewer_id}>
                        <td style={{ fontWeight: 600 }}>{rev.reviewer_name}</td>
                        <td>{rev.reviewer_role}</td>
                        <td className="num">
                          <strong>{rev.pending_count}</strong>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          </div>
        </>
      )}
    </div>
  );
}
