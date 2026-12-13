import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom';
import type { UserRole } from './api/types';
import { Layout } from './components/Layout';
import { ToastProvider } from './components/Toast';
import { AuthProvider, useAuth } from './hooks/useAuth';
import { ApiKeysPage } from './pages/ApiKeysPage';
import { ApplicantsPage } from './pages/ApplicantsPage';
import { ApplicationDetailPage } from './pages/ApplicationDetailPage';
import { ApplicationsListPage } from './pages/ApplicationsListPage';
import { AuditPage } from './pages/AuditPage';
import { LoginPage } from './pages/LoginPage';
import { MyReviewsPage } from './pages/MyReviewsPage';
import { ReportsPage } from './pages/ReportsPage';
import { RoundsPage } from './pages/RoundsPage';
import { RulesPage } from './pages/RulesPage';
import { SettingsPage } from './pages/SettingsPage';
import { UploadPage } from './pages/UploadPage';
import { WebhooksPage } from './pages/WebhooksPage';

function RequireAuth({
  roles,
  children,
}: {
  roles?: UserRole[];
  children: React.ReactNode;
}) {
  const { user, loading } = useAuth();
  if (loading) {
    return <div className="empty-state">Loading session...</div>;
  }
  if (!user) {
    return <Navigate to="/login" replace />;
  }
  if (roles && !roles.includes(user.role)) {
    return <Navigate to="/applications" replace />;
  }
  return <>{children}</>;
}

export function App() {
  return (
    <ToastProvider>
      <AuthProvider>
        <BrowserRouter>
        <Routes>
          <Route path="/login" element={<LoginPage />} />
          <Route
            path="/"
            element={
              <RequireAuth>
                <Layout />
              </RequireAuth>
            }
          >
            <Route index element={<Navigate to="/applications" replace />} />
            <Route path="applications" element={<ApplicationsListPage />} />
            <Route path="applications/:id" element={<ApplicationDetailPage />} />
            <Route
              path="upload"
              element={
                <RequireAuth roles={['Officer', 'Admin']}>
                  <UploadPage />
                </RequireAuth>
              }
            />
            <Route path="applicants" element={<ApplicantsPage />} />
            <Route
              path="my-reviews"
              element={
                <RequireAuth roles={['Reviewer', 'Admin']}>
                  <MyReviewsPage />
                </RequireAuth>
              }
            />
            <Route path="rounds" element={<RoundsPage />} />
            <Route
              path="rules"
              element={
                <RequireAuth roles={['Admin']}>
                  <RulesPage />
                </RequireAuth>
              }
            />
            <Route
              path="reports"
              element={
                <RequireAuth roles={['Admin']}>
                  <ReportsPage />
                </RequireAuth>
              }
            />
            <Route
              path="audit"
              element={
                <RequireAuth roles={['Admin']}>
                  <AuditPage />
                </RequireAuth>
              }
            />
            <Route
              path="api-keys"
              element={
                <RequireAuth roles={['Admin']}>
                  <ApiKeysPage />
                </RequireAuth>
              }
            />
            <Route
              path="webhooks"
              element={
                <RequireAuth roles={['Admin']}>
                  <WebhooksPage />
                </RequireAuth>
              }
            />
            <Route path="settings" element={<SettingsPage />} />
          </Route>
          <Route path="*" element={<Navigate to="/applications" replace />} />
        </Routes>
      </BrowserRouter>
    </AuthProvider>
  </ToastProvider>
  );
}
