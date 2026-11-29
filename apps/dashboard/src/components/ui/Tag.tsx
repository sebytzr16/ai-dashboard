import type { ReactNode } from 'react';

export interface TagProps {
  children: ReactNode;
  tone?: 'neutral' | 'iris' | 'cyan' | 'mint' | 'amber' | 'coral';
  title?: string;
}

export function Tag({ children, tone = 'neutral', title }: TagProps) {
  return (
    <span className="tag" data-tone={tone} title={title}>
      {children}
    </span>
  );
}
