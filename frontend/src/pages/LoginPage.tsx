import { useState, type FormEvent } from 'react';
import { Navigate, useNavigate } from 'react-router-dom';
import { Eye, EyeOff, ShieldCheck } from 'lucide-react';
import { ApiError } from '../api/client';
import { useAuth } from '../hooks/useAuth';

const DEMO_ACCOUNTS = [
  { label: 'Admin (Heron)', email: 'admin@heron.org', role: 'Admin' },
  { label: 'Officer (Heron)', email: 'officer@heron.org', role: 'Officer' },
  { label: 'Reviewer 1 (Heron)', email: 'reviewer1@heron.org', role: 'Reviewer' },
  { label: 'Reviewer 2 (Heron)', email: 'reviewer2@heron.org', role: 'Reviewer' },
  { label: 'Admin (Atlantic Org 2)', email: 'admin@atlantic.org', role: 'Admin' },
];

export function LoginPage() {
  const { user, login } = useAuth();
  const navigate = useNavigate();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  if (user) {
    return <Navigate to="/applications" replace />;
  }

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    setSubmitting(true);
    try {
      await login(email, password);
      navigate('/applications', { replace: true });
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Login failed');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="login-page">
      <div className="login-shell">
        <div className="login-hero">
          <div>
            <div className="row" style={{ marginBottom: '1.25rem' }}>
              <div className="brand-mark" style={{ width: 40, height: 40, fontSize: '1.15rem' }}>
                H
              </div>
              <div>
                <div style={{ fontSize: '1.25rem', fontWeight: 700 }}>Heron Grants</div>
                <div style={{ fontSize: '0.8rem', opacity: 0.85 }}>
                  Multi-Tenant Grant Management
                </div>
              </div>
            </div>

            <h2 style={{ fontSize: '1.45rem', lineHeight: 1.3, marginTop: '0.5rem' }}>
              Structured grant intake, local PDF extraction, and transparent review scoring.
            </h2>
            <p style={{ opacity: 0.88, fontSize: '0.9rem' }}>
              Built for funding officers, independent reviewers, and grant administrators with
              strict organisation isolation and full audit trails.
            </p>
          </div>

          <div style={{ fontSize: '0.78rem', opacity: 0.85, display: 'flex', alignItems: 'center', gap: '0.45rem' }}>
            <ShieldCheck size={16} /> AES-256-GCM bank encryption · Optimistic locking · Live SSE
          </div>
        </div>

        <div className="login-form-pane">
          <h1 style={{ marginTop: 0, marginBottom: '0.25rem', fontSize: '1.4rem' }}>Sign in</h1>
          <p className="muted" style={{ marginTop: 0, marginBottom: '1.1rem' }}>
            Enter your account credentials or choose a seeded demo user below.
          </p>

          {error && <div className="banner banner-error">{error}</div>}

          <form onSubmit={(e) => void handleSubmit(e)} style={{ display: 'grid', gap: '0.85rem' }}>
            <label className="field">
              Email address
              <input
                type="email"
                required
                autoComplete="email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="officer@heron.org"
              />
            </label>

            <label className="field">
              Password
              <div className="row" style={{ gap: '0.35rem' }}>
                <input
                  type={showPassword ? 'text' : 'password'}
                  required
                  autoComplete="current-password"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="Enter password"
                  style={{ flex: 1 }}
                />
                <button
                  type="button"
                  className="small"
                  onClick={() => setShowPassword((s) => !s)}
                  aria-label={showPassword ? 'Hide password' : 'Show password'}
                >
                  {showPassword ? <EyeOff size={15} /> : <Eye size={15} />}
                </button>
              </div>
            </label>

            <button type="submit" className="primary" disabled={submitting}>
              {submitting ? 'Signing in...' : 'Sign in'}
            </button>
          </form>

          <div style={{ marginTop: '1.35rem', borderTop: '1px solid var(--border)', paddingTop: '1rem' }}>
            <div style={{ fontSize: '0.75rem', fontWeight: 700, color: 'var(--text-muted)', marginBottom: '0.5rem', textTransform: 'uppercase' }}>
              Quick-fill Demo Accounts (Password123!)
            </div>
            <div style={{ display: 'grid', gap: '0.4rem' }}>
              {DEMO_ACCOUNTS.map((acc) => (
                <button
                  key={acc.email}
                  type="button"
                  className="demo-pill"
                  onClick={() => {
                    setEmail(acc.email);
                    setPassword('Password123!');
                  }}
                >
                  <span>
                    <strong>{acc.label}</strong>{' '}
                    <span className="muted mono">{acc.email}</span>
                  </span>
                  <span className="badge badge-neutral">{acc.role}</span>
                </button>
              ))}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
