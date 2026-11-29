import type { ButtonHTMLAttributes, ReactNode } from 'react';

export interface IconButtonProps extends Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'children'> {
  /** Required for accessibility; icon-only controls always need a name. */
  label: string;
  children: ReactNode;
  size?: 'sm' | 'md';
  pressed?: boolean;
}

export function IconButton({ label, children, size = 'md', pressed, className, ...rest }: IconButtonProps) {
  return (
    <button
      type="button"
      className={`icon-btn${className ? ` ${className}` : ''}`}
      aria-label={label}
      title={label}
      data-size={size === 'sm' ? 'sm' : undefined}
      {...(pressed === undefined ? {} : { 'aria-pressed': pressed })}
      {...rest}
    >
      {children}
    </button>
  );
}
