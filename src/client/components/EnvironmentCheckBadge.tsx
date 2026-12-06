import { AlertTriangle, CheckCircle2, type LucideIcon } from 'lucide-react';
import { Button } from '@ui-sdk/react/button';
import type { ComponentProps } from 'react';
import type { HealthStatus } from '../../shared/types.js';

const BADGE_BY_STATUS: Record<HealthStatus, { label: string; Icon: LucideIcon }> = {
  ready: { label: '环境就绪', Icon: CheckCircle2 },
  translation_unconfigured: { label: '翻译未配置', Icon: AlertTriangle },
  missing_dependencies: { label: '环境待配置', Icon: AlertTriangle },
};

export interface EnvironmentCheckBadgeProps extends Omit<ComponentProps<typeof Button>, 'children'> {
  status: HealthStatus;
}

export function EnvironmentCheckBadge({ status, ...buttonProps }: EnvironmentCheckBadgeProps) {
  const { label, Icon } = BADGE_BY_STATUS[status];
  return (
    <Button {...buttonProps} data-environment-check={status}>
      <Icon aria-hidden="true" />
      {label}
    </Button>
  );
}
