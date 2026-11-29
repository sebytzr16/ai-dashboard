import { X } from 'lucide-react';
import type { ReactNode } from 'react';

export interface ToastProps {
  children: ReactNode;
  tone?: 'neutral' | 'success' | 'danger' | 'warning';
  onDismiss?: () => void;
}

export function Toast({ children, tone = 'neutral', onDismiss }: ToastProps) {
  return (
    <div className="toast" data-tone={tone} role="status" aria-live="polite">
      <span className="grow">{children}</span>
      {onDismiss ? (
        <button type="button" className="icon-btn" data-size="sm" aria-label="Dismiss message" onClick={onDismiss}>
          <X size={14} aria-hidden="true" />
        </button>
      ) : null}
    </div>
  );
}

export interface ToastRegionProps {
  children: ReactNode;
}

export function ToastRegion({ children }: ToastRegionProps) {
  return <div className="toast-region">{children}</div>;
}
