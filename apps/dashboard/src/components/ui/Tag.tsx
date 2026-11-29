import type { ReactNode } from 'react';

export interface TagProps {
  children: ReactNode;
  tone?: 'neutral' | 'iris' | 'cyan' | 'mint' | 'amber' | 'coral';
  title?: string;
  className?: string;
}

export function Tag({ children, tone = 'neutral', title, className }: TagProps) {
  return (
    <span className={className ? `tag ${className}` : 'tag'} data-tone={tone} title={title}>
      {children}
    </span>
  );
}
