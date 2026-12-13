import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { Building, Save, UserCog, UserPlus, Users } from 'lucide-react';
import { apiFetch, ApiError } from '../api/client';
import type { OrgUserRow, UserRole } from '../api/types';
import { useAuth } from '../hooks/useAuth';

export function SettingsPage() {
  const { user, orgSettings, refreshMe } = useAuth();
  const isAdmin = user?.role === 'Admin';

  const [myName, setMyName] = useState(user?.name ?? '');
  const [myTimezone, setMyTimezone] = useState(user?.timezone ?? 'Europe/London');

  const [orgTz, setOrgTz] = useState(orgSettings?.timezone ?? 'Europe/London');
  const [orgCurrency, setOrgCurrency] = useState(orgSettings?.currency ?? 'GBP');
  const [orgClosingTime, setOrgClosingTime] = useState(
    orgSettings?.default_closing_time ?? '17:00'
  );

  const [users, setUsers] = useState<OrgUserRow[]>([]);
  const [newEmail, setNewEmail] = useState('');
  const [newName, setNewName] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [newRole, setNewRole] = useState<UserRole>('Officer');
  const [newUserTz, setNewUserTz] = useState('Europe/London');

  const [error, setError] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);

  const loadUsers = useCallback(async () => {
    if (!isAdmin) return;
    try {
      const res = await apiFetch<{ users: OrgUserRow[] }>('/api/users');
      setUsers(res.users);
    } catch {
      // ignore
    }
  }, [isAdmin]);

  useEffect(() => {
    void loadUsers();
  }, [loadUsers]);

  const handleSaveProfile = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    setMsg(null);
    try {
      await apiFetch('/api/auth/me', {
        method: 'PATCH',
        json: { name: myName, timezone: myTimezone },
      });
      await refreshMe();
      setMsg('Profile updated.');
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Profile update failed');
    }
  };

  const handleSaveOrg = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    setMsg(null);
    try {
      await apiFetch('/api/settings', {
        method: 'PATCH',
        json: {
          timezone: orgTz,
          currency: orgCurrency,
          default_closing_time: orgClosingTime,
        },
      });
      await refreshMe();
      setMsg('Organisation settings updated (and round closing moments recalculated).');
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Organisation settings update failed');
    }
  };

  const handleCreateUser = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    setMsg(null);
    try {
      await apiFetch('/api/users', {
        method: 'POST',
        json: {
          email: newEmail,
          name: newName,
          password: newPassword,
          role: newRole,
          timezone: newUserTz,
        },
      });
      setNewEmail('');
      setNewName('');
      setNewPassword('');
      setMsg('User created.');
      await loadUsers();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to create user');
    }
  };

  return (
    <div>
      <div className="page-header">
        <h1>Settings</h1>
      </div>

      {error && <div className="banner banner-error">{error}</div>}
      {msg && <div className="banner banner-success">{msg}</div>}

      <div className="grid-2">
        <div className="card">
          <h2 className="section-title"><UserCog size={17} /> My Profile</h2>
          <form onSubmit={(e) => void handleSaveProfile(e)} style={{ display: 'grid', gap: '0.75rem' }}>
            <label className="field">
              Name
              <input value={myName} onChange={(e) => setMyName(e.target.value)} required />
            </label>
            <label className="field">
              Timezone (IANA, e.g. Europe/London, America/New_York)
              <input value={myTimezone} onChange={(e) => setMyTimezone(e.target.value)} required />
            </label>
            <button type="submit" className="primary">
              <Save size={14} /> Save Profile
            </button>
          </form>
        </div>

        {isAdmin && (
          <div className="card">
            <h2 className="section-title"><Building size={17} /> Organisation Settings</h2>
            <form onSubmit={(e) => void handleSaveOrg(e)} style={{ display: 'grid', gap: '0.75rem' }}>
              <label className="field">
                Organisation Timezone
                <input value={orgTz} onChange={(e) => setOrgTz(e.target.value)} required />
              </label>
              <label className="field">
                Default Currency (3-letter ISO)
                <input
                  maxLength={3}
                  value={orgCurrency}
                  onChange={(e) => setOrgCurrency(e.target.value.toUpperCase())}
                  required
                />
              </label>
              <label className="field">
                Default Closing Time (HH:MM)
                <input
                  value={orgClosingTime}
                  onChange={(e) => setOrgClosingTime(e.target.value)}
                  required
                />
              </label>
              <button type="submit" className="primary">
                <Save size={14} /> Save Organisation Settings
              </button>
            </form>
          </div>
        )}
      </div>

      {isAdmin && (
        <div className="card">
          <h2 className="section-title"><Users size={17} /> Organisation Users</h2>
          <form onSubmit={(e) => void handleCreateUser(e)} className="form-grid" style={{ marginBottom: '1rem' }}>
            <label className="field">
              Name
              <input value={newName} onChange={(e) => setNewName(e.target.value)} required />
            </label>
            <label className="field">
              Email
              <input type="email" value={newEmail} onChange={(e) => setNewEmail(e.target.value)} required />
            </label>
            <label className="field">
              Password (min 8 chars)
              <input
                type="password"
                minLength={8}
                value={newPassword}
                onChange={(e) => setNewPassword(e.target.value)}
                required
              />
            </label>
            <label className="field">
              Role
              <select value={newRole} onChange={(e) => setNewRole(e.target.value as UserRole)}>
                <option value="Officer">Officer</option>
                <option value="Reviewer">Reviewer</option>
                <option value="Admin">Admin</option>
              </select>
            </label>
            <label className="field">
              Timezone
              <input value={newUserTz} onChange={(e) => setNewUserTz(e.target.value)} required />
            </label>
            <button type="submit" className="primary">
              <UserPlus size={14} /> Add User
            </button>
          </form>

          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Name</th>
                  <th>Email</th>
                  <th>Role</th>
                  <th>Timezone</th>
                  <th>Status</th>
                </tr>
              </thead>
              <tbody>
                {users.map((u) => (
                  <tr key={u.id}>
                    <td style={{ fontWeight: 600 }}>{u.name}</td>
                    <td>{u.email}</td>
                    <td>{u.role}</td>
                    <td>{u.timezone}</td>
                    <td>
                      <span className={`badge ${u.active ? 'badge-success' : 'badge-danger'}`}>
                        {u.active ? 'Active' : 'Inactive'}
                      </span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
}
