import type { KeyboardEvent, ReactNode } from 'react';

export interface PanelProps {
  title?: ReactNode;
  subtitle?: ReactNode;
  badge?: ReactNode;
  actions?: ReactNode;
  children: ReactNode;
  footer?: ReactNode;
  className?: string;
  id?: string;
  /** Panel-level activation (tap/click). Provide a keyboard path elsewhere in the panel. */
  onActivate?: () => void;
  ariaLabel?: string;
}

export function Panel({
  title, subtitle, badge, actions, children, footer, className, id, onActivate, ariaLabel,
}: PanelProps) {
  function onKeyDown(event: KeyboardEvent<HTMLElement>): void {
    if (!onActivate || event.target !== event.currentTarget) return;
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      onActivate();
    }
  }

  return (
    <section
      id={id}
      className={`panel${className ? ` ${className}` : ''}`}
      aria-label={ariaLabel}
      data-interactive={onActivate ? 'true' : undefined}
      onClick={onActivate}
      onKeyDown={onActivate ? onKeyDown : undefined}
    >
          {title || actions ? (
            <header className="panel-head">
              <div className="panel-heading">
                {title ? <h2 className="panel-title truncate">{title}</h2> : null}
                {subtitle ? <span className="panel-subtitle">{subtitle}</span> : null}
              </div>
              {badge || actions ? (
                <div className="panel-actions">
                  {badge}
                  {actions}
                </div>
              ) : null}
            </header>
          ) : null}
      <div className="panel-body">{children}</div>
      {footer ? <footer className="panel-footer">{footer}</footer> : null}
    </section>
  );
}
