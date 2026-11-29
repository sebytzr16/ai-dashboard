import { useEffect, useId, useRef } from 'react';
import type { KeyboardEvent, ReactNode } from 'react';

const FOCUSABLE = 'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

export interface ConfirmDialogProps {
  open: boolean;
  title: string;
  children?: ReactNode;
  confirmLabel: string;
  cancelLabel?: string;
  closeLabel?: string;
  busy?: boolean;
  destructive?: boolean;
  error?: string | null;
  success?: string | null;
  onConfirm: () => void;
  onClose: () => void;
}

/**
 * Modal confirmation with Esc handling, a focus trap and verified result states.
 * Native <dialog> provides the backdrop and inert background.
 */
export function ConfirmDialog({
  open, title, children, confirmLabel, cancelLabel = 'Cancel', closeLabel = 'Close',
  busy, destructive, error, success, onConfirm, onClose,
}: ConfirmDialogProps) {
  const dialog = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const bodyId = useId();

  useEffect(() => {
    const element = dialog.current;
    if (!element) return;
    if (open && !element.open) {
      if (typeof element.showModal === 'function') element.showModal();
      else element.setAttribute('open', '');
      const target = element.querySelector<HTMLElement>('[data-autofocus]');
      target?.focus();
    } else if (!open && element.open) {
      element.close();
    }
  }, [open, success]);

  useEffect(() => {
    const element = dialog.current;
    if (!element) return;
    const handleCancel = (event: Event) => {
      event.preventDefault();
      if (!busy) onClose();
    };
    element.addEventListener('cancel', handleCancel);
    return () => element.removeEventListener('cancel', handleCancel);
  }, [busy, onClose]);

  function trapFocus(event: KeyboardEvent<HTMLDialogElement>): void {
    if (event.key !== 'Tab' || !dialog.current) return;
    const focusable = [...dialog.current.querySelectorAll<HTMLElement>(FOCUSABLE)];
    const first = focusable[0];
    const last = focusable[focusable.length - 1];
    if (!first || !last) return;
    if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault();
      first.focus();
    } else if (event.shiftKey && document.activeElement === first) {
      event.preventDefault();
      last.focus();
    }
  }

  return (
    <dialog
      ref={dialog}
      className="dialog"
      aria-labelledby={titleId}
      {...(children ? { 'aria-describedby': bodyId } : {})}
      onKeyDown={trapFocus}
    >
      <div className="dialog-body">
        <h2 id={titleId} className="dialog-title">{title}</h2>
        {children ? <div id={bodyId} className="dialog-text">{children}</div> : null}
        {error ? <p className="dialog-status" data-tone="danger" role="alert">{error}</p> : null}
        {success ? <p className="dialog-status" data-tone="success" role="status">{success}</p> : null}
        <div className="dialog-actions">
          {success ? (
            <button type="button" className="btn btn-primary" onClick={onClose} data-autofocus>
              {closeLabel}
            </button>
          ) : (
            <>
              <button type="button" className="btn" onClick={onClose} disabled={busy} data-autofocus>
                {cancelLabel}
              </button>
              <button
                type="button"
                className={destructive ? 'btn btn-danger' : 'btn btn-primary'}
                onClick={onConfirm}
                disabled={busy}
              >
                {busy ? 'Working…' : confirmLabel}
              </button>
            </>
          )}
        </div>
      </div>
    </dialog>
  );
}
