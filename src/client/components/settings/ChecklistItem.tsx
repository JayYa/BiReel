import { Collapsible, CollapsiblePanel, CollapsibleTrigger } from '@ui-sdk/react/collapsible';
import { AlertCircle, AlertTriangle, CheckCircle2, ChevronDown, Circle, Loader, type LucideIcon } from 'lucide-react';
import { type ReactNode, useState } from 'react';

export type CheckState = 'ok' | 'warn' | 'failed' | 'optional' | 'pending';

const STATE_ICON: Record<CheckState, { Icon: LucideIcon; label: string }> = {
  ok: { Icon: CheckCircle2, label: '通过' },
  warn: { Icon: AlertCircle, label: '需要留意' },
  failed: { Icon: AlertTriangle, label: '待处理' },
  optional: { Icon: Circle, label: '可选' },
  pending: { Icon: Loader, label: '检测中' },
};

export interface ChecklistItemProps {
  title: string;
  state: CheckState;
  summary: ReactNode;
  summaryWhenClosed?: boolean;
  children: ReactNode;
}

export function ChecklistItem({ title, state, summary, summaryWhenClosed, children }: ChecklistItemProps) {
  const { Icon, label } = STATE_ICON[state];
  const [open, setOpen] = useState<boolean | null>(null);
  const [settled, setSettled] = useState<CheckState | null>(null);
  if (state !== 'pending' && state !== settled) {
    setSettled(state);
    const needsAttention = state === 'warn' || state === 'failed';
    if (open === null || needsAttention) setOpen(needsAttention);
  }
  return (
    <section aria-label={title} className="check" data-check-state={state}>
      <Collapsible open={open ?? true} onOpenChange={setOpen}>
        <h2>
          <CollapsibleTrigger className="check-trigger">
            <Icon className="check-icon" role="img" aria-label={label} />
            <span className="check-title">{title}</span>
            <span className="check-summary">{summaryWhenClosed && open ? null : summary}</span>
            <ChevronDown className="check-chevron" aria-hidden="true" />
          </CollapsibleTrigger>
        </h2>
        <CollapsiblePanel keepMounted className="check-panel">
          {children}
        </CollapsiblePanel>
      </Collapsible>
    </section>
  );
}
