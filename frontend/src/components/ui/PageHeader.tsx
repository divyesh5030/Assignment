import type { ReactNode } from 'react';
import { Link } from 'react-router-dom';

interface PageHeaderProps {
  title: string;
  subtitle?: string;
  backTo?: string;
  backLabel?: string;
  badges?: ReactNode;
  actions?: ReactNode;
}

/**
 * Standard page header layout with optional breadcrumb back-link, subtitle/badges, and right-aligned actions.
 */
export function PageHeader({
  title,
  subtitle,
  backTo,
  backLabel,
  badges,
  actions,
}: PageHeaderProps) {
  return (
    <div className="page-header">
      <div>
        {backTo && (
          <Link to={backTo} className="muted">
            &larr; {backLabel ?? 'Back'}
          </Link>
        )}
        <h1 style={backTo ? { marginTop: '0.25rem' } : undefined}>{title}</h1>
        {subtitle && <p className="page-subtitle">{subtitle}</p>}
        {badges && (
          <div className="row" style={{ marginTop: '0.4rem' }}>
            {badges}
          </div>
        )}
      </div>
      {actions && <div className="row">{actions}</div>}
    </div>
  );
}
