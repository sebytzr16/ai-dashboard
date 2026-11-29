import { useId, useState } from 'react';
import type { KeyboardEvent, ReactNode } from 'react';

export interface TooltipProps {
  content: ReactNode;
  children: ReactNode;
  className?: string;
  /** Accessible label for the trigger when the wrapped content has no text. */
  label?: string;
}

/** Hover on desktop, tap on touch, Escape/blur closes. */
export function Tooltip({ content, children, className, label }: TooltipProps) {
  const [open, setOpen] = useState(false);
  const id = useId();

  function onKeyDown(event: KeyboardEvent<HTMLSpanElement>): void {
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      setOpen((value) => !value);
    } else if (event.key === 'Escape') {
      setOpen(false);
    }
  }

  return (
    <span
      className={`tooltip${className ? ` ${className}` : ''}`}
      data-open={open}
      role="button"
      tabIndex={0}
      aria-label={label}
      aria-describedby={id}
      onClick={(event) => {
        event.stopPropagation();
        setOpen((value) => !value);
      }}
      onKeyDown={onKeyDown}
      onPointerLeave={() => setOpen(false)}
      onBlur={() => setOpen(false)}
    >
      {children}
      <span className="tooltip-bubble" role="tooltip" id={id}>{content}</span>
    </span>
  );
}
