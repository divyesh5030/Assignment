import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { Download, RefreshCw } from 'lucide-react';
import { apiFetch, ApiError } from '../api/client';
import type {
  ApplicationSummary,
  CsvExportRow,
  FundingRound,
  OrgUserRow,
} from '../api/types';
import {
  formatDateTime,
  formatMoneyMinor,
  formatScore,
  ProcessingBadge,
  StateBadge,
} from '../components/StatusBadge';
import { useAuth } from '../hooks/useAuth';
import { useOrgEvents } from '../hooks/useSse';

const STATES = [
  'Submitted',
  'Eligibility',
  'In review',
  'Scored',
  'Awarded',
  'Declined',
  'Disbursed',
] as const;

const PROGRAMMES = [
  'Education',
  'Health',
  'Environment',
  'Arts and culture',
  'Community',
  'Other',
] as const;

export function ApplicationsListPage() {
  const { user } = useAuth();
  const [applications, setApplications] = useState<ApplicationSummary[]>([]);
  const [rounds, setRounds] = useState<FundingRound[]>([]);
  const [users, setUsers] = useState<OrgUserRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  // Filters & sorting
  const [roundId, setRoundId] = useState('');
  const [state, setState] = useState('');
  const [programme, setProgramme] = useState('');
  const [reviewerId, setReviewerId] = useState('');
  const [isLate, setIsLate] = useState('');
  const [dateFrom, setDateFrom] = useState('');
  const [dateTo, setDateTo] = useState('');
  const [search, setSearch] = useState('');
  const [sortBy, setSortBy] = useState('received_at');
  const [sortDir, setSortDir] = useState<'asc' | 'desc'>('desc');

  // Cursor pagination history stack
  const [cursorStack, setCursorStack] = useState<string[]>([]);
  const [currentCursor, setCurrentCursor] = useState<string | null>(null);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [hasMore, setHasMore] = useState(false);

  // CSV Export status
  const [exportState, setExportState] = useState<{
    id: string;
    status: CsvExportRow['status'];
    downloadUrl: string | null;
    rowCount: number;
  } | null>(null);

  const loadMetadata = useCallback(async () => {
    try {
      const [rRes, uRes] = await Promise.all([
        apiFetch<{ rounds: FundingRound[] }>('/api/rounds'),
        apiFetch<{ users: OrgUserRow[] }>('/api/users'),
      ]);
      setRounds(rRes.rounds);
      setUsers(uRes.users);
    } catch {
      // non-fatal
    }
  }, []);

  const loadApplications = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const params = new URLSearchParams();
      if (roundId) params.set('round_id', roundId);
      if (state) params.set('state', state);
      if (programme) params.set('programme', programme);
      if (reviewerId) params.set('reviewer_id', reviewerId);
      if (isLate) params.set('is_late', isLate);
      if (dateFrom) params.set('date_from', dateFrom);
      if (dateTo) params.set('date_to', dateTo);
      if (search.trim()) params.set('search', search.trim());
      params.set('sort_by', sortBy);
      params.set('sort_dir', sortDir);
      params.set('limit', '25');
      if (currentCursor) params.set('cursor', currentCursor);

      const data = await apiFetch<{
        applications: ApplicationSummary[];
        next_cursor: string | null;
        has_more: boolean;
      }>(`/api/applications?${params.toString()}`);

      setApplications(data.applications);
      setNextCursor(data.next_cursor);
      setHasMore(data.has_more);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to load applications');
    } finally {
      setLoading(false);
    }
  }, [
    roundId,
    state,
    programme,
    reviewerId,
    isLate,
    dateFrom,
    dateTo,
    search,
    sortBy,
    sortDir,
    currentCursor,
  ]);

  useEffect(() => {
    void loadMetadata();
  }, [loadMetadata]);

  useEffect(() => {
    void loadApplications();
  }, [loadApplications]);

  const pollExport = useCallback(async (exportId: string) => {
    try {
      const res = await apiFetch<{ export: CsvExportRow; download_url: string | null }>(
        `/api/exports/${exportId}`
      );
      setExportState({
        id: exportId,
        status: res.export.status,
        downloadUrl: res.download_url,
        rowCount: res.export.row_count,
      });
    } catch {
      // ignore transient poll error
    }
  }, []);

  useEffect(() => {
    if (!exportState || exportState.status === 'done' || exportState.status === 'failed') {
      return;
    }
    const timer = setInterval(() => void pollExport(exportState.id), 1500);
    return () => clearInterval(timer);
  }, [exportState, pollExport]);

  useOrgEvents(Boolean(user), (ev) => {
    if (ev.type === 'export.ready' && exportState && ev.payload?.exportId === exportState.id) {
      void pollExport(exportState.id);
      return;
    }
    if (ev.type.startsWith('application.') || ev.type.startsWith('review.')) {
      void loadApplications();
    }
  });

  const resetPaging = () => {
    setCursorStack([]);
    setCurrentCursor(null);
  };

  const handleStartExport = async () => {
    try {
      const payload: Record<string, unknown> = {
        sort_by: sortBy,
        sort_dir: sortDir,
      };
      if (roundId) payload.round_id = roundId;
      if (state) payload.state = state;
      if (programme) payload.programme = programme;
      if (reviewerId) payload.reviewer_id = reviewerId;
      if (isLate) payload.is_late = isLate === 'true';
      if (dateFrom) payload.date_from = dateFrom;
      if (dateTo) payload.date_to = dateTo;
      if (search.trim()) payload.search = search.trim();

      const res = await apiFetch<{ export: CsvExportRow }>('/api/exports', {
        method: 'POST',
        json: payload,
      });
      setExportState({
        id: res.export.id,
        status: res.export.status,
        downloadUrl: null,
        rowCount: 0,
      });
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to start CSV export');
    }
  };

  return (
    <div>
      <div className="page-header">
        <h1>Applications</h1>
        <div className="row">
          <button type="button" onClick={() => void handleStartExport()}>
            <Download size={15} /> Export CSV
          </button>
          <button type="button" onClick={() => void loadApplications()}>
            <RefreshCw size={15} /> Refresh
          </button>
          {(user?.role === 'Officer' || user?.role === 'Admin') && (
            <Link to="/upload" className="btn primary">
              Upload PDF
            </Link>
          )}
        </div>
      </div>

      {exportState && (
        <div className={`banner ${exportState.status === 'failed' ? 'banner-error' : 'banner-info'}`}>
          <span>
            {exportState.status === 'queued' || exportState.status === 'processing'
              ? 'Preparing CSV export in background...'
              : exportState.status === 'done'
              ? `CSV export ready (${exportState.rowCount.toLocaleString()} rows).`
              : 'CSV export failed.'}
          </span>
          {exportState.status === 'done' && exportState.downloadUrl && (
            <a
              href={exportState.downloadUrl}
              target="_blank"
              rel="noreferrer"
              className="btn primary small"
            >
              Download CSV
            </a>
          )}
        </div>
      )}

      <div className="card">
        <div className="form-grid">
          <label className="field">
            Round
            <select
              value={roundId}
              onChange={(e) => {
                setRoundId(e.target.value);
                resetPaging();
              }}
            >
              <option value="">All rounds</option>
              {rounds.map((r) => (
                <option key={r.id} value={r.id}>
                  {r.name}
                </option>
              ))}
            </select>
          </label>

          <label className="field">
            State
            <select
              value={state}
              onChange={(e) => {
                setState(e.target.value);
                resetPaging();
              }}
            >
              <option value="">All states</option>
              {STATES.map((s) => (
                <option key={s} value={s}>
                  {s}
                </option>
              ))}
            </select>
          </label>

          <label className="field">
            Programme
            <select
              value={programme}
              onChange={(e) => {
                setProgramme(e.target.value);
                resetPaging();
              }}
            >
              <option value="">All programmes</option>
              {PROGRAMMES.map((p) => (
                <option key={p} value={p}>
                  {p}
                </option>
              ))}
            </select>
          </label>

          <label className="field">
            Reviewer
            <select
              value={reviewerId}
              onChange={(e) => {
                setReviewerId(e.target.value);
                resetPaging();
              }}
            >
              <option value="">Any reviewer</option>
              {users
                .filter((u) => u.role === 'Reviewer' || u.role === 'Admin')
                .map((u) => (
                  <option key={u.id} value={u.id}>
                    {u.name} ({u.role})
                  </option>
                ))}
            </select>
          </label>

          <label className="field">
            Late status
            <select
              value={isLate}
              onChange={(e) => {
                setIsLate(e.target.value);
                resetPaging();
              }}
            >
              <option value="">All</option>
              <option value="true">Late only</option>
              <option value="false">On time only</option>
            </select>
          </label>

          <label className="field">
            Received from
            <input
              type="date"
              value={dateFrom}
              onChange={(e) => {
                setDateFrom(e.target.value);
                resetPaging();
              }}
            />
          </label>

          <label className="field">
            Received to
            <input
              type="date"
              value={dateTo}
              onChange={(e) => {
                setDateTo(e.target.value);
                resetPaging();
              }}
            />
          </label>

          <label className="field">
            Search
            <input
              type="text"
              placeholder="ID, applicant, ref..."
              value={search}
              onChange={(e) => {
                setSearch(e.target.value);
                resetPaging();
              }}
            />
          </label>

          <label className="field">
            Sort by
            <select
              value={sortBy}
              onChange={(e) => {
                setSortBy(e.target.value);
                resetPaging();
              }}
            >
              <option value="received_at">Received date</option>
              <option value="final_score">Final score</option>
              <option value="amount_requested">Amount requested</option>
              <option value="updated_at">Last updated</option>
            </select>
          </label>

          <label className="field">
            Direction
            <select
              value={sortDir}
              onChange={(e) => {
                setSortDir(e.target.value as 'asc' | 'desc');
                resetPaging();
              }}
            >
              <option value="desc">Descending</option>
              <option value="asc">Ascending</option>
            </select>
          </label>
        </div>
      </div>

      {error && <div className="banner banner-error">{error}</div>}

      <div className="card">
        {loading ? (
          <div className="empty-state">Loading applications...</div>
        ) : applications.length === 0 ? (
          <div className="empty-state">No applications match the selected filters.</div>
        ) : (
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Application</th>
                  <th>Applicant</th>
                  <th>Round</th>
                  <th>Programme</th>
                  <th>Requested</th>
                  <th>State</th>
                  <th>Extraction</th>
                  <th>Score</th>
                  <th>Received</th>
                </tr>
              </thead>
              <tbody>
                {applications.map((a) => (
                  <tr key={a.id}>
                    <td>
                      <Link to={`/applications/${a.id}`} style={{ fontWeight: 600 }}>
                        {a.pdf_filename || a.id.slice(0, 8)}
                      </Link>
                      <div className="mono muted">{a.id.slice(0, 12)}...</div>
                      {Boolean(a.is_late) && (
                        <span className="badge badge-danger" style={{ marginTop: '0.25rem' }}>
                          {a.late_accepted_at ? 'LATE (Accepted)' : 'LATE'}
                        </span>
                      )}
                    </td>
                    <td>{a.applicant_name ?? <span className="muted">Unlinked</span>}</td>
                    <td>{a.round_name ?? a.round_id.slice(0, 8)}</td>
                    <td>{a.programme ?? '—'}</td>
                    <td>{formatMoneyMinor(a.amount_requested_minor, a.amount_currency)}</td>
                    <td>
                      <StateBadge state={a.state} />
                    </td>
                    <td>
                      <ProcessingBadge status={a.processing_status} />
                    </td>
                    <td style={{ fontWeight: 600 }}>{formatScore(a.final_score_hundredths)}</td>
                    <td>{formatDateTime(a.received_at, user?.timezone)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        <div className="row" style={{ justifyContent: 'space-between', marginTop: '1rem' }}>
          <button
            type="button"
            disabled={cursorStack.length === 0}
            onClick={() => {
              const prevStack = [...cursorStack];
              const prevCursor = prevStack.pop() ?? null;
              setCursorStack(prevStack);
              setCurrentCursor(prevCursor === '__FIRST__' ? null : prevCursor);
            }}
          >
            Previous
          </button>
          <span className="muted">Page {cursorStack.length + 1}</span>
          <button
            type="button"
            disabled={!hasMore || !nextCursor}
            onClick={() => {
              if (!nextCursor) return;
              setCursorStack((s) => [...s, currentCursor ?? '__FIRST__']);
              setCurrentCursor(nextCursor);
            }}
          >
            Next
          </button>
        </div>
      </div>
    </div>
  );
}
