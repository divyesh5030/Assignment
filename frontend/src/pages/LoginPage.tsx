import { useState, type FormEvent } from 'react';
import { Navigate, useNavigate } from 'react-router-dom';
import {
  Briefcase,
  Building2,
  ClipboardCheck,
  Eye,
  EyeOff,
  Feather,
  FileSearch,
  Lock,
  LogIn,
  Mail,
  Shield,
  ShieldCheck,
} from 'lucide-react';
import { getErrorMessage } from '../api/client';
import { ErrorBanner } from '../components/ui/Banner';
import { useAuth } from '../hooks/useAuth';

const DEMO_ACCOUNTS = [
  {
    label: 'Hannah Admin',
    org: 'Heron Foundation',
    email: 'admin@heron.org',
    role: 'Admin',
    icon: <Shield size={15} />,
  },
  {
    label: 'Oliver Officer',
    org: 'Heron Foundation',
    email: 'officer@heron.org',
    role: 'Officer',
    icon: <Briefcase size={15} />,
  },
  {
    label: 'Rachel Reviewer',
    org: 'Heron Foundation',
    email: 'reviewer1@heron.org',
    role: 'Reviewer',
    icon: <ClipboardCheck size={15} />,
  },
  {
    label: 'Ravi Reviewer',
    org: 'Heron Foundation',
    email: 'reviewer2@heron.org',
    role: 'Reviewer',
    icon: <ClipboardCheck size={15} />,
  },
  {
    label: 'Alice Admin',
    org: 'Atlantic Civic Trust',
    email: 'admin@atlantic.org',
    role: 'Admin',
    icon: <Building2 size={15} />,
  },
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
      setError(getErrorMessage(err, 'Login failed'));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="login-page">
      <div className="login-shell">
        <div className="login-hero">
          <div>
            <div className="row" style={{ gap: '0.75rem', marginBottom: '1.5rem' }}>
              <div className="brand-mark" style={{ width: 42, height: 42 }}>
                <Feather size={20} />
              </div>
              <div>
                <div style={{ fontSize: '1.25rem', fontWeight: 700, lineHeight: 1.15 }}>
                  Heron Grants
                </div>
                <div style={{ fontSize: '0.78rem', color: '#94a3b8' }}>
                  Multi-Tenant Grant Management
                </div>
              </div>
            </div>

            <h2 style={{ fontSize: '1.55rem', lineHeight: 1.25, margin: '0 0 0.65rem' }}>
              From PDF intake to fair, auditable funding awards.
            </h2>
            <p style={{ opacity: 0.88, fontSize: '0.9rem', margin: 0 }}>
              Built for grant officers, independent peer reviewers, and fund administrators.
            </p>

            <div className="login-features">
              <div className="login-feature">
                <span className="login-feature-icon">
                  <FileSearch size={16} />
                </span>
                <div>
                  <div style={{ fontWeight: 600, fontSize: '0.86rem' }}>
                    Local PDF Field Extraction
                  </div>
                  <div style={{ fontSize: '0.78rem', opacity: 0.82 }}>
                    Extracts amounts, dates, charity numbers, and programmes with confidence scores.
                  </div>
                </div>
              </div>

              <div className="login-feature">
                <span className="login-feature-icon">
                  <ClipboardCheck size={16} />
                </span>
                <div>
                  <div style={{ fontWeight: 600, fontSize: '0.86rem' }}>
                    Rules Engine &amp; Blind Peer Review
                  </div>
                  <div style={{ fontSize: '0.78rem', opacity: 0.82 }}>
                    Automated routing, conflict voiding, weighted scoring, and budget lock checks.
                  </div>
                </div>
              </div>

              <div className="login-feature">
                <span className="login-feature-icon">
                  <ShieldCheck size={16} />
                </span>
                <div>
                  <div style={{ fontWeight: 600, fontSize: '0.86rem' }}>
                    Multi-Tenant Security &amp; Live Sync
                  </div>
                  <div style={{ fontSize: '0.78rem', opacity: 0.82 }}>
                    AES-256-GCM bank encryption, optimistic locking, and real-time SSE updates.
                  </div>
                </div>
              </div>
            </div>
          </div>

          <div style={{ fontSize: '0.76rem', color: '#cbd5e1', display: 'flex', alignItems: 'center', gap: '0.45rem' }}>
            <Lock size={14} /> Every mutation is verified and recorded in the organisation audit log.
          </div>
        </div>

        <div className="login-form-pane">
          <h1 style={{ marginTop: 0, marginBottom: '0.25rem', fontSize: '1.45rem' }}>
            Sign in to your workspace
          </h1>
          <p className="muted" style={{ marginTop: 0, marginBottom: '1.15rem' }}>
            Enter your credentials or click a demo account below to pre-fill.
          </p>

          <ErrorBanner error={error} />

          <form onSubmit={(e) => void handleSubmit(e)} style={{ display: 'grid', gap: '0.85rem' }}>
            <label className="field">
              Email address
              <div className="input-with-icon">
                <span className="input-icon">
                  <Mail size={15} />
                </span>
                <input
                  type="email"
                  required
                  autoComplete="email"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder="officer@heron.org"
                />
              </div>
            </label>

            <label className="field">
              Password
              <div className="input-with-icon has-right">
                <span className="input-icon">
                  <Lock size={15} />
                </span>
                <input
                  type={showPassword ? 'text' : 'password'}
                  required
                  autoComplete="current-password"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="Enter password"
                />
                <button
                  type="button"
                  className="input-action"
                  onClick={() => setShowPassword((s) => !s)}
                  aria-label={showPassword ? 'Hide password' : 'Show password'}
                >
                  {showPassword ? <EyeOff size={15} /> : <Eye size={15} />}
                </button>
              </div>
            </label>

            <button type="submit" className="primary" disabled={submitting} style={{ marginTop: '0.15rem' }}>
              <LogIn size={15} /> {submitting ? 'Signing in...' : 'Sign in'}
            </button>
          </form>

          <div style={{ marginTop: '1.35rem', borderTop: '1px solid var(--border)', paddingTop: '1rem' }}>
            <div style={{ fontSize: '0.73rem', fontWeight: 700, color: 'var(--text-muted)', marginBottom: '0.55rem', textTransform: 'uppercase', letterSpacing: '0.04em' }}>
              Demo Accounts · Password: <span className="mono">Password123!</span>
            </div>
            <div className="demo-grid">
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
                  <span className="demo-pill-left">
                    <span className="kpi-icon" style={{ width: 28, height: 28 }}>
                      {acc.icon}
                    </span>
                    <span className="demo-pill-meta">
                      <strong>{acc.label}</strong>
                      <span className="muted mono" style={{ fontSize: '0.75rem' }}>
                        {acc.email} · {acc.org}
                      </span>
                    </span>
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
