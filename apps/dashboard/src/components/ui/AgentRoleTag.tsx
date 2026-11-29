import type { AgentRoleLabel } from '../../store/selectors';
import { Tag } from './Tag';

const ROLE_TONE: Readonly<Record<AgentRoleLabel, 'iris' | 'cyan' | 'amber' | 'neutral'>> = {
  Orchestrator: 'iris',
  Worker: 'cyan',
  Reviewer: 'amber',
  Subagent: 'neutral',
};

export interface AgentRoleTagProps {
  role: AgentRoleLabel;
  title?: string;
}

/** Small role chip for agent cards and rows; colour is never the only signal. */
export function AgentRoleTag({ role, title }: AgentRoleTagProps) {
  return (
    <Tag
      tone={ROLE_TONE[role]}
      className="agent-role-chip"
      {...(title === undefined ? {} : { title })}
    >
      {role}
    </Tag>
  );
}
