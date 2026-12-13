import { Copy } from 'lucide-react';
import { useToast } from '../Toast';

interface CopyButtonProps {
  value: string;
  label?: string;
  toastMessage?: string;
  title?: string;
  className?: string;
  toastType?: 'info' | 'success';
}

/**
 * Reusable clipboard copy button that writes text and triggers a toast confirmation.
 */
export function CopyButton({
  value,
  label,
  toastMessage = 'Copied to clipboard',
  title = 'Copy to clipboard',
  className = 'small',
  toastType = 'info',
}: CopyButtonProps) {
  const { pushToast } = useToast();

  return (
    <button
      type="button"
      className={className}
      title={title}
      onClick={() => {
        void navigator.clipboard?.writeText(value);
        pushToast(toastMessage, toastType);
      }}
    >
      <Copy size={12} /> {label}
    </button>
  );
}
