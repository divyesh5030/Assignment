import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { Building2, Copy, Eye, Lock, Pencil, Plus, Search, ShieldAlert } from 'lucide-react';
import { apiFetch, ApiError } from '../api/client';
import type { Applicant, ConflictItem } from '../api/types';
import { useToast } from '../components/Toast';
import { useAuth } from '../hooks/useAuth';

export function ApplicantsPage() {
  const { user } = useAuth();
  const { pushToast } = useToast();
  const [applicants, setApplicants] = useState<Applicant[]>([]);
  const [conflicts, setConflicts] = useState<ConflictItem[]>([]);
  const [revealedIbans, setRevealedIbans] = useState<Record<string, string | null>>({});
  const [search, setSearch] = useState('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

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
    try {
      const payload: Record<string, unknown> = {
        name,
        type,
        charity_number: charityNumber.trim() || null,
      };
      if (iban.trim()) payload.iban = iban.trim();

      if (editingId) {
        await apiFetch(`/api/applicants/${editingId}`, { method: 'PATCH', json: payload });
        pushToast('Applicant updated.', 'success');
      } else {
        await apiFetch('/api/applicants', { method: 'POST', json: payload });
        pushToast('Applicant created.', 'success');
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
      pushToast('IBAN decrypted and access audited.', 'info');
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to reveal IBAN');
    }
  };

  const toggleConflict = async (applicant: Applicant) => {
    setError(null);
    const existing = conflicts.find((c) => c.applicant_id === applicant.id);
    try {
      if (existing) {
        await apiFetch(`/api/conflicts/${existing.id}`, { method: 'DELETE' });
        pushToast(`Removed conflict for ${applicant.name}`, 'info');
      } else {
        await apiFetch('/api/conflicts', {
          method: 'POST',
          json: { applicant_id: applicant.id, reason: 'Declared in applicant directory' },
        });
        pushToast(`Declared conflict for ${applicant.name}`, 'success');
      }
      await load();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Conflict update failed');
    }
  };

  const filtered = applicants.filter((a) => {
    const q = search.trim().toLowerCase();
    if (!q) return true;
    return (
      a.name.toLowerCase().includes(q) ||
      a.type.toLowerCase().includes(q) ||
      (a.charity_number ?? '').toLowerCase().includes(q)
    );
  });

  return (
    <div>
      <div className="page-header">
        <div>
          <h1>Applicants</h1>
          <p className="page-subtitle">
            Manage applicant organisations, encrypted IBAN bank details, and conflicts of interest.
          </p>
        </div>
      </div>

      {error && <div className="banner banner-error">{error}</div>}

      {isOfficerOrAdmin && (
        <div className="card">
          <h2 className="section-title">
            {editingId ? <Pencil size={16} /> : <Plus size={16} />}
            {editingId ? 'Edit Applicant' : 'Add Applicant'}
          </h2>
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
        <div className="row" style={{ justifyContent: 'space-between', marginBottom: '0.85rem' }}>
          <h2 className="section-title" style={{ margin: 0 }}><Building2 size={17} /> Directory ({filtered.length})</h2>
          <div className="input-with-icon">
            <span className="input-icon">
              <Search size={14} />
            </span>
            <input
              type="text"
              placeholder="Filter applicants..."
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
          </div>
        </div>

        {loading ? (
          <div className="empty-state">Loading applicants...</div>
        ) : filtered.length === 0 ? (
          <div className="empty-state">No applicants match your search.</div>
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
                {filtered.map((a) => {
                  const hasConflict = conflicts.some((c) => c.applicant_id === a.id);
                  const revealed = revealedIbans[a.id];
                  return (
                    <tr key={a.id}>
                      <td style={{ fontWeight: 600 }}>{a.name}</td>
                      <td>
                        <span className="badge badge-neutral">{a.type}</span>
                      </td>
                      <td className="mono">{a.charity_number ?? '—'}</td>
                      <td>
                        {!a.has_iban ? (
                          <span className="muted">Not set</span>
                        ) : revealed !== undefined ? (
                          <div className="row" style={{ gap: '0.35rem' }}>
                            <span className="mono" style={{ fontWeight: 600 }}>{revealed ?? 'Not set'}</span>
                            {revealed && (
                              <button
                                type="button"
                                className="small"
                                onClick={() => {
                                  void navigator.clipboard?.writeText(revealed);
                                  pushToast('IBAN copied to clipboard', 'info');
                                }}
                                title="Copy IBAN"
                              >
                                <Copy size={12} />
                              </button>
                            )}
                          </div>
                        ) : (
                          <div className="row">
                            <span className="badge badge-neutral"><Lock size={11} /> Encrypted (AES-256-GCM)</span>
                            {isAdmin && (
                              <button
                                type="button"
                                className="small"
                                onClick={() => void revealIban(a.id)}
                              >
                                <Eye size={13} /> Reveal IBAN (Audited)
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
                              <Pencil size={12} /> Edit
                            </button>
                          )}
                          <button
                            type="button"
                            className={`small ${hasConflict ? 'danger' : ''}`}
                            onClick={() => void toggleConflict(a)}
                          >
                            <ShieldAlert size={12} /> {hasConflict ? 'Remove Conflict' : 'Declare Conflict'}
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
