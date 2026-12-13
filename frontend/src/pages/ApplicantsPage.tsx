import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { apiFetch, ApiError } from '../api/client';
import type { Applicant, ConflictItem } from '../api/types';
import { useAuth } from '../hooks/useAuth';

export function ApplicantsPage() {
  const { user } = useAuth();
  const [applicants, setApplicants] = useState<Applicant[]>([]);
  const [conflicts, setConflicts] = useState<ConflictItem[]>([]);
  const [revealedIbans, setRevealedIbans] = useState<Record<string, string | null>>({});
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);

  const [name, setName] = useState('');
  const [type, setType] = useState<Applicant['type']>('Charity');
  const [charityNumber, setCharityNumber] = useState('');
  const [iban, setIban] = useState('');
  const [editingId, setEditingId] = useState<string | null>(null);

  const isOfficerOrAdmin = user?.role === 'Officer' || user?.role === 'Admin';
  const isAdmin = user?.role === 'Admin';

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [aRes, cRes] = await Promise.all([
        apiFetch<{ applicants: Applicant[] }>('/api/applicants'),
        apiFetch<{ conflicts: ConflictItem[] }>('/api/conflicts'),
      ]);
      setApplicants(aRes.applicants);
      setConflicts(cRes.conflicts);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to load applicants');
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
    setMessage(null);
    try {
      const payload: Record<string, unknown> = {
        name,
        type,
        charity_number: charityNumber.trim() || null,
      };
      if (iban.trim()) payload.iban = iban.trim();

      if (editingId) {
        await apiFetch(`/api/applicants/${editingId}`, { method: 'PATCH', json: payload });
        setMessage('Applicant updated.');
      } else {
        await apiFetch('/api/applicants', { method: 'POST', json: payload });
        setMessage('Applicant created.');
      }
      setEditingId(null);
      setName('');
      setCharityNumber('');
      setIban('');
      await load();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Save failed');
    }
  };

  const revealIban = async (id: string) => {
    setError(null);
    try {
      const res = await apiFetch<{ iban: string | null }>(`/api/applicants/${id}/iban`);
      setRevealedIbans((prev) => ({ ...prev, [id]: res.iban }));
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to reveal IBAN');
    }
  };

  const toggleConflict = async (applicant: Applicant) => {
    setError(null);
    setMessage(null);
    const existing = conflicts.find((c) => c.applicant_id === applicant.id);
    try {
      if (existing) {
        await apiFetch(`/api/conflicts/${existing.id}`, { method: 'DELETE' });
        setMessage(`Removed conflict for ${applicant.name}`);
      } else {
        await apiFetch('/api/conflicts', {
          method: 'POST',
          json: { applicant_id: applicant.id, reason: 'Declared in applicant directory' },
        });
        setMessage(`Declared conflict for ${applicant.name}`);
      }
      await load();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Conflict update failed');
    }
  };

  return (
    <div>
      <div className="page-header">
        <h1>Applicants</h1>
      </div>

      {error && <div className="banner banner-error">{error}</div>}
      {message && <div className="banner banner-success">{message}</div>}

      {isOfficerOrAdmin && (
        <div className="card">
          <h2>{editingId ? 'Edit Applicant' : 'Add Applicant'}</h2>
          <form onSubmit={(e) => void handleSave(e)} className="form-grid">
            <label className="field">
              Organisation Name
              <input value={name} onChange={(e) => setName(e.target.value)} required />
            </label>
            <label className="field">
              Type
              <select value={type} onChange={(e) => setType(e.target.value as Applicant['type'])}>
                <option value="Charity">Charity</option>
                <option value="Social enterprise">Social enterprise</option>
                <option value="Community group">Community group</option>
                <option value="School">School</option>
              </select>
            </label>
            <label className="field">
              Charity Number
              <input value={charityNumber} onChange={(e) => setCharityNumber(e.target.value)} />
            </label>
            <label className="field">
              IBAN (write-only for Officers)
              <input
                value={iban}
                onChange={(e) => setIban(e.target.value)}
                placeholder={editingId ? 'Leave blank to keep existing' : 'GB82WEST12345698765432'}
              />
            </label>
            <div className="row">
              <button type="submit" className="primary">
                {editingId ? 'Save Changes' : 'Create Applicant'}
              </button>
              {editingId && (
                <button
                  type="button"
                  onClick={() => {
                    setEditingId(null);
                    setName('');
                    setCharityNumber('');
                    setIban('');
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
        {loading ? (
          <div className="empty-state">Loading applicants...</div>
        ) : applicants.length === 0 ? (
          <div className="empty-state">No applicants found.</div>
        ) : (
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Name</th>
                  <th>Type</th>
                  <th>Charity No.</th>
                  <th>Bank Account (IBAN)</th>
                  <th>Actions</th>
                </tr>
              </thead>
              <tbody>
                {applicants.map((a) => {
                  const hasConflict = conflicts.some((c) => c.applicant_id === a.id);
                  const revealed = revealedIbans[a.id];
                  return (
                    <tr key={a.id}>
                      <td style={{ fontWeight: 600 }}>{a.name}</td>
                      <td>{a.type}</td>
                      <td>{a.charity_number ?? '—'}</td>
                      <td>
                        {!a.has_iban ? (
                          <span className="muted">Not set</span>
                        ) : revealed !== undefined ? (
                          <span className="mono">{revealed ?? 'Not set'}</span>
                        ) : (
                          <div className="row">
                            <span className="badge badge-neutral">Encrypted on file</span>
                            {isAdmin && (
                              <button
                                type="button"
                                className="small"
                                onClick={() => void revealIban(a.id)}
                              >
                                Reveal IBAN (Audited)
                              </button>
                            )}
                          </div>
                        )}
                      </td>
                      <td>
                        <div className="row">
                          {isOfficerOrAdmin && (
                            <button
                              type="button"
                              className="small"
                              onClick={() => {
                                setEditingId(a.id);
                                setName(a.name);
                                setType(a.type);
                                setCharityNumber(a.charity_number ?? '');
                                setIban('');
                              }}
                            >
                              Edit
                            </button>
                          )}
                          <button
                            type="button"
                            className={`small ${hasConflict ? 'danger' : ''}`}
                            onClick={() => void toggleConflict(a)}
                          >
                            {hasConflict ? 'Remove Conflict' : 'Declare Conflict'}
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}
