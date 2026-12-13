import { NavLink, Outlet } from 'react-router-dom';
import {
  Building2,
  CalendarClock,
  ClipboardCheck,
  FileSpreadsheet,
  FileText,
  KeyRound,
  LogOut,
  ScrollText,
  Settings,
  ShieldAlert,
  SlidersHorizontal,
  Upload,
  Webhook,
} from 'lucide-react';
import { useAuth } from '../hooks/useAuth';

export function Layout() {
  const { user, organisation, logout } = useAuth();
  if (!user) return null;

  const isOfficerOrAdmin = user.role === 'Officer' || user.role === 'Admin';
  const isReviewerOrAdmin = user.role === 'Reviewer' || user.role === 'Admin';
  const isAdmin = user.role === 'Admin';

  return (
    <div className="app-shell">
      <aside className="sidebar">
        <div className="brand">
          Heron Grants
          <small>{organisation?.name ?? 'Organisation'}</small>
        </div>

        <nav className="nav-links">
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

          <NavLink to="/settings" className={({ isActive }) => `nav-link ${isActive ? 'active' : ''}`}>
            <Settings size={16} /> Settings
          </NavLink>
        </nav>

        <div className="sidebar-footer">
          <div style={{ fontWeight: 600, color: '#fff' }}>{user.name}</div>
          <div style={{ color: '#9eb7c2', marginBottom: '0.5rem' }}>
            <ShieldAlert size={12} style={{ verticalAlign: 'middle' }} /> {user.role} · {user.timezone}
          </div>
          <button
            type="button"
            className="small"
            style={{ width: '100%', background: 'rgba(255,255,255,0.12)', color: '#fff', borderColor: 'rgba(255,255,255,0.2)' }}
            onClick={() => void logout()}
          >
            <LogOut size={14} /> Sign out
          </button>
        </div>
      </aside>

      <main className="main-content">
        <Outlet />
      </main>
    </div>
  );
}
