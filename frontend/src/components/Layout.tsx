import { useState } from 'react';
import { NavLink, Outlet } from 'react-router-dom';
import {
  Building2,
  CalendarClock,
  ClipboardCheck,
  Feather,
  FileSpreadsheet,
  FileText,
  KeyRound,
  LogOut,
  Menu,
  ScrollText,
  Settings,
  SlidersHorizontal,
  Upload,
  Webhook,
  X,
} from 'lucide-react';
import { useAuth } from '../hooks/useAuth';
import { useOrgEvents } from '../hooks/useSse';

function getInitials(name: string): string {
  return name
    .split(/\s+/)
    .slice(0, 2)
    .map((p) => p[0]?.toUpperCase() ?? '')
    .join('');
}

export function Layout() {
  const { user, organisation, logout } = useAuth();
  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  const [lastLiveEvent, setLastLiveEvent] = useState<string | null>(null);

  useOrgEvents(Boolean(user), (ev) => {
    setLastLiveEvent(ev.type);
  });

  if (!user) return null;

  const isOfficerOrAdmin = user.role === 'Officer' || user.role === 'Admin';
  const isReviewerOrAdmin = user.role === 'Reviewer' || user.role === 'Admin';
  const isAdmin = user.role === 'Admin';

  const closeMobile = () => setMobileNavOpen(false);

  return (
    <div className="app-shell">
      <aside className={`sidebar ${mobileNavOpen ? 'open' : ''}`}>
        <div className="brand">
          <div className="brand-mark">
            <Feather size={18} />
          </div>
          <div style={{ flex: 1, minWidth: 0 }}>
            <div className="brand-title">Heron Grants</div>
            <small>{organisation?.name ?? 'Organisation'}</small>
          </div>
          {mobileNavOpen && (
            <button
              type="button"
              className="ghost small"
              style={{ color: '#fff' }}
              onClick={closeMobile}
              aria-label="Close menu"
            >
              <X size={16} />
            </button>
          )}
        </div>

        <nav className="nav-links" onClick={closeMobile}>
          <div className="nav-section-label">Workspace</div>
          <NavLink to="/applications" className={({ isActive }) => `nav-link ${isActive ? 'active' : ''}`}>
            <FileText size={16} /> Applications
          </NavLink>

          {isOfficerOrAdmin && (
            <NavLink to="/upload" className={({ isActive }) => `nav-link ${isActive ? 'active' : ''}`}>
              <Upload size={16} /> Upload PDF
            </NavLink>
          )}

          {isReviewerOrAdmin && (
            <NavLink to="/my-reviews" className={({ isActive }) => `nav-link ${isActive ? 'active' : ''}`}>
              <ClipboardCheck size={16} /> My Reviews
            </NavLink>
          )}

          <NavLink to="/applicants" className={({ isActive }) => `nav-link ${isActive ? 'active' : ''}`}>
            <Building2 size={16} /> Applicants
          </NavLink>

          <NavLink to="/rounds" className={({ isActive }) => `nav-link ${isActive ? 'active' : ''}`}>
            <CalendarClock size={16} /> Rounds
          </NavLink>

          {isAdmin && (
            <>
              <div className="nav-section-label">Administration</div>
              <NavLink to="/rules" className={({ isActive }) => `nav-link ${isActive ? 'active' : ''}`}>
                <SlidersHorizontal size={16} /> Review Rules
              </NavLink>
              <NavLink to="/reports" className={({ isActive }) => `nav-link ${isActive ? 'active' : ''}`}>
                <FileSpreadsheet size={16} /> Reports
              </NavLink>
              <NavLink to="/audit" className={({ isActive }) => `nav-link ${isActive ? 'active' : ''}`}>
                <ScrollText size={16} /> Audit Log
              </NavLink>
              <NavLink to="/api-keys" className={({ isActive }) => `nav-link ${isActive ? 'active' : ''}`}>
                <KeyRound size={16} /> API Keys
              </NavLink>
              <NavLink to="/webhooks" className={({ isActive }) => `nav-link ${isActive ? 'active' : ''}`}>
                <Webhook size={16} /> Webhooks
              </NavLink>
            </>
          )}

          <div className="nav-section-label">Preferences</div>
          <NavLink to="/settings" className={({ isActive }) => `nav-link ${isActive ? 'active' : ''}`}>
            <Settings size={16} /> Settings
          </NavLink>
        </nav>

        <div className="sidebar-footer">
          <div className="user-chip">
            <span className="avatar">{getInitials(user.name)}</span>
            <div style={{ minWidth: 0 }}>
              <div style={{ fontWeight: 600, color: '#fff', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                {user.name}
              </div>
              <div style={{ color: '#9eb7c2', fontSize: '0.73rem' }}>
                {user.role} · {user.timezone}
              </div>
            </div>
          </div>
          <button
            type="button"
            className="small"
            style={{ width: '100%', background: 'rgba(255,255,255,0.1)', color: '#fff', borderColor: 'rgba(255,255,255,0.18)' }}
            onClick={() => void logout()}
          >
            <LogOut size={14} /> Sign out
          </button>
        </div>
      </aside>

      <div className="main-wrap">
        <header className="topbar">
          <div className="row">
            <button
              type="button"
              className="small mobile-menu-btn"
              onClick={() => setMobileNavOpen(true)}
              aria-label="Open navigation"
            >
              <Menu size={16} />
            </button>
            <span style={{ fontWeight: 600, color: 'var(--text-muted)' }}>
              {organisation?.name}
            </span>
            <span className="badge badge-neutral">{user.role}</span>
          </div>

          <div className="row">
            <span className="live-pill" title="Connected to real-time SSE updates">
              <span className="live-dot" />
              {lastLiveEvent ? `Live (${lastLiveEvent})` : 'Live updates'}
            </span>
          </div>
        </header>

        <main className="main-content">
          <Outlet />
        </main>
      </div>
    </div>
  );
}
