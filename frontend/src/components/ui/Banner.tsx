import { CopyButton } from './CopyButton';

/**
 * Renders a dismissible-free error banner when error text is present.
 */
export function ErrorBanner({ error }: { error: string | null | undefined }) {
  if (!error) return null;
  return <div className="banner banner-error">{error}</div>;
}

/**
 * Renders a one-time generated credential/secret alert with an inline copy action.
 */
export function SecretAlertBanner({
  heading,
  secret,
  copyLabel,
  copyToast,
}: {
  heading: string;
  secret: string | null | undefined;
  copyLabel: string;
  copyToast: string;
}) {
  if (!secret) return null;
  return (
    <div className="banner banner-success">
      <div style={{ flex: 1 }}>
        <strong>{heading}</strong>
        <div className="mono" style={{ marginTop: '0.25rem', userSelect: 'all' }}>
          {secret}
        </div>
      </div>
      <CopyButton
        value={secret}
        label={copyLabel}
        toastMessage={copyToast}
        toastType="success"
        className="primary small"
      />
    </div>
  );
}

/**
 * Renders a consistent loading or empty state placeholder.
 */
export function DataState({
  loading,
  empty,
  loadingText,
  emptyText,
  asCard = false,
}: {
  loading: boolean;
  empty: boolean;
  loadingText: string;
  emptyText: string;
  asCard?: boolean;
}) {
  if (!loading && !empty) return null;
  const cls = asCard ? 'card empty-state' : 'empty-state';
  return <div className={cls}>{loading ? loadingText : emptyText}</div>;
}
