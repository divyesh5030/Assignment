import { useEffect, useState, type FormEvent } from 'react';
import { useNavigate } from 'react-router-dom';
import { apiFetch, ApiError, getStoredToken } from '../api/client';
import type { Applicant, ApplicationSummary, FundingRound } from '../api/types';

export function UploadPage() {
  const navigate = useNavigate();
  const [rounds, setRounds] = useState<FundingRound[]>([]);
  const [applicants, setApplicants] = useState<Applicant[]>([]);
  const [roundId, setRoundId] = useState('');
  const [applicantId, setApplicantId] = useState('');
  const [externalRef, setExternalRef] = useState('');
  const [file, setFile] = useState<File | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    void (async () => {
      try {
        const [rRes, aRes] = await Promise.all([
          apiFetch<{ rounds: FundingRound[] }>('/api/rounds'),
          apiFetch<{ applicants: Applicant[] }>('/api/applicants'),
        ]);
        setRounds(rRes.rounds);
        setApplicants(aRes.applicants);
        if (rRes.rounds[0]) setRoundId(rRes.rounds[0].id);
      } catch (err) {
        setError(err instanceof ApiError ? err.message : 'Failed to load form options');
      }
    })();
  }, []);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (!file || !roundId) {
      setError('Select a funding round and a PDF file.');
      return;
    }
    setError(null);
    setSubmitting(true);
    try {
      const form = new FormData();
      form.append('round_id', roundId);
      if (applicantId) form.append('applicant_id', applicantId);
      if (externalRef.trim()) form.append('external_reference', externalRef.trim());
      form.append('file', file);

      const headers = new Headers();
      const token = getStoredToken();
      if (token) headers.set('Authorization', `Bearer ${token}`);

      const res = await fetch('/api/applications', {
        method: 'POST',
        headers,
        body: form,
        credentials: 'include',
      });
      const json = await res.json();
      if (!res.ok) {
        throw new Error(json?.error?.message ?? 'Upload failed');
      }
      const created = json.application as ApplicationSummary;
      navigate(`/applications/${created.id}`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Upload failed');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div>
      <div className="page-header">
        <h1>Upload Grant Application (PDF)</h1>
      </div>

      {error && <div className="banner banner-error">{error}</div>}

      <div className="card" style={{ maxWidth: 620 }}>
        <form onSubmit={(e) => void handleSubmit(e)} style={{ display: 'grid', gap: '0.9rem' }}>
          <label className="field">
            Funding Round
            <select value={roundId} onChange={(e) => setRoundId(e.target.value)} required>
              <option value="">Select round...</option>
              {rounds.map((r) => (
                <option key={r.id} value={r.id}>
                  {r.name} {r.is_closed ? '(Closed - submissions marked late)' : ''}
                </option>
              ))}
            </select>
          </label>

          <label className="field">
            Applicant (optional - can be linked later)
            <select value={applicantId} onChange={(e) => setApplicantId(e.target.value)}>
              <option value="">Unlinked</option>
              {applicants.map((a) => (
                <option key={a.id} value={a.id}>
                  {a.name} ({a.type})
                </option>
              ))}
            </select>
          </label>

          <label className="field">
            External Reference (optional)
            <input
              type="text"
              value={externalRef}
              onChange={(e) => setExternalRef(e.target.value)}
              placeholder="e.g. PORTAL-2027-014"
            />
          </label>

          <label className="field">
            PDF Application Document (max 10 MB)
            <input
              type="file"
              accept="application/pdf,.pdf"
              required
              onChange={(e) => setFile(e.target.files?.[0] ?? null)}
            />
          </label>

          <button type="submit" className="primary" disabled={submitting}>
            {submitting ? 'Uploading...' : 'Submit Application'}
          </button>
        </form>
      </div>
    </div>
  );
}
