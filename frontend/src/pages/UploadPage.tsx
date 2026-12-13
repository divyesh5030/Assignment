import { useEffect, useRef, useState, type DragEvent, type FormEvent } from 'react';
import { useNavigate } from 'react-router-dom';
import { AlertTriangle, FileUp, Upload } from 'lucide-react';
import { apiFetch, ApiError, getStoredToken } from '../api/client';
import type { Applicant, ApplicationSummary, FundingRound } from '../api/types';
import { useToast } from '../components/Toast';

export function UploadPage() {
  const navigate = useNavigate();
  const { pushToast } = useToast();
  const inputRef = useRef<HTMLInputElement | null>(null);

  const [rounds, setRounds] = useState<FundingRound[]>([]);
  const [applicants, setApplicants] = useState<Applicant[]>([]);
  const [roundId, setRoundId] = useState('');
  const [applicantId, setApplicantId] = useState('');
  const [externalRef, setExternalRef] = useState('');
  const [file, setFile] = useState<File | null>(null);
  const [dragActive, setDragActive] = useState(false);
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
        const firstOpen = rRes.rounds.find((r) => !r.is_closed) ?? rRes.rounds[0];
        if (firstOpen) setRoundId(firstOpen.id);
      } catch (err) {
        setError(err instanceof ApiError ? err.message : 'Failed to load form options');
      }
    })();
  }, []);

  const selectedRound = rounds.find((r) => r.id === roundId);

  const handleSelectFile = (chosen: File | null) => {
    setError(null);
    if (!chosen) return;
    if (chosen.size > 10 * 1024 * 1024) {
      setError('File exceeds the 10 MB maximum PDF limit.');
      return;
    }
    setFile(chosen);
  };

  const handleDrop = (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setDragActive(false);
    const dropped = e.dataTransfer.files?.[0] ?? null;
    handleSelectFile(dropped);
  };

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
      pushToast('PDF uploaded! Extraction queued.', 'success');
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
        <div>
          <h1>Upload Grant Application (PDF)</h1>
          <p className="page-subtitle">
            Upload a digital PDF (max 10 MB) to start automatic field extraction.
          </p>
        </div>
      </div>

      {error && <div className="banner banner-error">{error}</div>}
      {selectedRound?.is_closed && (
        <div className="banner banner-warning">
          <div className="row">
            <AlertTriangle size={18} />
            <span>
              <strong>{selectedRound.name}</strong> has already closed ({selectedRound.closing_date}{' '}
              {selectedRound.closing_time}). Submissions into this round will be flagged as{' '}
              <strong>LATE</strong> and require Admin acceptance before review.
            </span>
          </div>
        </div>
      )}

      <div className="card" style={{ maxWidth: 640 }}>
        <form onSubmit={(e) => void handleSubmit(e)} style={{ display: 'grid', gap: '1rem' }}>
          <label className="field">
            Funding Round
            <select value={roundId} onChange={(e) => setRoundId(e.target.value)} required>
              <option value="">Select round...</option>
              {rounds.map((r) => (
                <option key={r.id} value={r.id}>
                  {r.name} {r.is_closed ? '(Closed — marked LATE)' : '(Open)'}
                </option>
              ))}
            </select>
          </label>

          <label className="field">
            Applicant (optional — can also be linked after extraction)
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

          <div>
            <div style={{ fontSize: '0.79rem', fontWeight: 600, color: 'var(--text-muted)', marginBottom: '0.35rem' }}>
              PDF Application Document
            </div>
            <div
              className={`dropzone ${dragActive ? 'active' : ''}`}
              onClick={() => inputRef.current?.click()}
              onDragOver={(e) => {
                e.preventDefault();
                setDragActive(true);
              }}
              onDragLeave={() => setDragActive(false)}
              onDrop={handleDrop}
            >
              <input
                ref={inputRef}
                type="file"
                accept="application/pdf,.pdf"
                style={{ display: 'none' }}
                onChange={(e) => handleSelectFile(e.target.files?.[0] ?? null)}
              />
              <FileUp size={28} style={{ color: 'var(--primary)', marginBottom: '0.35rem' }} />
              {file ? (
                <div>
                  <strong>{file.name}</strong>
                  <div className="muted" style={{ fontSize: '0.8rem' }}>
                    {(file.size / 1024).toFixed(1)} KB · Ready to upload (click or drop to replace)
                  </div>
                </div>
              ) : (
                <div>
                  <strong>Drop a PDF file here, or click to browse</strong>
                  <div className="muted" style={{ fontSize: '0.8rem' }}>
                    Validates %PDF- header · Max 10 MB
                  </div>
                </div>
              )}
            </div>
          </div>

          <button type="submit" className="primary" disabled={submitting || !file}>
            <Upload size={15} /> {submitting ? 'Uploading & Queuing...' : 'Submit Application'}
          </button>
        </form>
      </div>
    </div>
  );
}
