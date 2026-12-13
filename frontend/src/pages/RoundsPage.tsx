import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { CalendarClock, CheckCircle2, Lock, Pencil, Plus } from 'lucide-react';
import { apiFetch, getErrorMessage } from '../api/client';
import type { FundingRound } from '../api/types';
import { ErrorBanner } from '../components/ui/Banner';
import { PageHeader } from '../components/ui/PageHeader';
import { useAuth } from '../hooks/useAuth';
import { formatDateTime, formatMoneyMinor } from '../utils/format';

export function RoundsPage() {
  const { user, orgSettings } = useAuth();
  const [rounds, setRounds] = useState<FundingRound[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);

  const [name, setName] = useState('');
  const [budget, setBudget] = useState('');
  const [currency, setCurrency] = useState(orgSettings?.currency ?? 'GBP');
  const [closingDate, setClosingDate] = useState('');
  const [closingTime, setClosingTime] = useState(orgSettings?.default_closing_time ?? '17:00');
  const [editingId, setEditingId] = useState<string | null>(null);

  const isAdmin = user?.role === 'Admin';

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await apiFetch<{ rounds: FundingRound[] }>('/api/rounds');
      setRounds(res.rounds);
    } catch (err) {
      setError(getErrorMessage(err, 'Failed to load rounds'));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const handleSave = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    setMsg(null);
    try {
      const payload = {
        name,
        budget,
        currency,
        closing_date: closingDate,
        closing_time: closingTime,
      };
      if (editingId) {
        await apiFetch(`/api/rounds/${editingId}`, { method: 'PATCH', json: payload });
        setMsg('Funding round updated.');
      } else {
        await apiFetch('/api/rounds', { method: 'POST', json: payload });
        setMsg('Funding round created.');
      }
      setEditingId(null);
      setName('');
      setBudget('');
      setClosingDate('');
      await load();
    } catch (err) {
      setError(getErrorMessage(err, 'Save failed'));
    }
  };

  return (
    <div>
      <PageHeader title="Funding Rounds" />

      <ErrorBanner error={error} />
      {msg && <div className="banner banner-success">{msg}</div>}

      {isAdmin && (
        <div className="card">
          <h2 className="section-title">
            {editingId ? <Pencil size={16} /> : <Plus size={16} />}
            {editingId ? 'Edit Funding Round' : 'Create Funding Round'}
          </h2>
          <form onSubmit={(e) => void handleSave(e)} className="form-grid">
            <label className="field">
              Round Name
              <input value={name} onChange={(e) => setName(e.target.value)} required />
            </label>
            <label className="field">
              Budget (major units)
              <input
                type="number"
                step="0.01"
                min="0"
                value={budget}
                onChange={(e) => setBudget(e.target.value)}
                required
              />
            </label>
            <label className="field">
              Currency
              <input
                maxLength={3}
                value={currency}
                onChange={(e) => setCurrency(e.target.value.toUpperCase())}
                required
              />
            </label>
            <label className="field">
              Closing Date (Org TZ: {orgSettings?.timezone ?? 'UTC'})
              <input
                type="date"
                value={closingDate}
                onChange={(e) => setClosingDate(e.target.value)}
                required
              />
            </label>
            <label className="field">
              Closing Time (24h)
              <input
                type="text"
                pattern="^([01]\d|2[0-3]):[0-5]\d$"
                value={closingTime}
                onChange={(e) => setClosingTime(e.target.value)}
                required
              />
            </label>
            <div className="row">
              <button type="submit" className="primary">
                {editingId ? 'Update Round' : 'Create Round'}
              </button>
              {editingId && (
                <button
                  type="button"
                  onClick={() => {
                    setEditingId(null);
                    setName('');
                    setBudget('');
                    setClosingDate('');
                  }}
                >
                  Cancel
                </button>
              )}
            </div>
          </form>
        </div>
      )}

      <div className="card">
        <h2 className="section-title"><CalendarClock size={17} /> Rounds</h2>
        {loading ? (
          <div className="empty-state">Loading rounds...</div>
        ) : rounds.length === 0 ? (
          <div className="empty-state">No funding rounds created yet.</div>
        ) : (
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Name</th>
                  <th>Budget</th>
                  <th>Closing (Org Local)</th>
                  <th>Closing (Your TZ)</th>
                  <th>Status</th>
                  {isAdmin && <th>Actions</th>}
                </tr>
              </thead>
              <tbody>
                {rounds.map((r) => (
                  <tr key={r.id}>
                    <td style={{ fontWeight: 600 }}>{r.name}</td>
                    <td>{formatMoneyMinor(r.budget_minor, r.currency)}</td>
                    <td>
                      {r.closing_date} {r.closing_time}
                    </td>
                    <td>{formatDateTime(r.closing_at_utc, user?.timezone)}</td>
                    <td>
                      <span className={`badge ${r.is_closed ? 'badge-danger' : 'badge-success'}`}>
                        {r.is_closed ? <Lock size={11} /> : <CheckCircle2 size={11} />}
                        {r.is_closed ? 'Closed' : 'Open'}
                      </span>
                    </td>
                    {isAdmin && (
                      <td>
                        <button
                          type="button"
                          className="small"
                          onClick={() => {
                            setEditingId(r.id);
                            setName(r.name);
                            setBudget((r.budget_minor / 100).toFixed(2));
                            setCurrency(r.currency);
                            setClosingDate(r.closing_date);
                            setClosingTime(r.closing_time);
                          }}
                        >
                          <Pencil size={12} /> Edit
                        </button>
                      </td>
                    )}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}
