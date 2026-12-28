import { Button } from '@ui-sdk/react/button';
import { AlertTriangle, ArrowRight } from 'lucide-react';
import type { ErrorNotice } from '../../../shared/apiErrors.js';

export function CommandNotice({
  notice,
  onNavigateSettings,
  tone,
}: {
  notice: ErrorNotice;
  tone: 'neutral' | 'failed';
  onNavigateSettings: () => void;
}) {
  return (
    <div role="alert" className="job-alert" data-tone={tone === 'failed' ? tone : undefined}>
      <p>
        <AlertTriangle aria-hidden="true" />
        <span>{notice.message}</span>
        {notice.hint && <span>{notice.hint}</span>}
      </p>
      {notice.needsSettingsFix && (
        <Button onClick={onNavigateSettings}>
          前往设置
          <ArrowRight aria-hidden="true" />
        </Button>
      )}
    </div>
  );
}
