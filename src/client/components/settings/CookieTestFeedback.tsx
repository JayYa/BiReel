import { Button } from '@ui-sdk/react/button';
import { AlertCircle, CheckCircle2, RefreshCw } from 'lucide-react';
import type { CookiesTestResponse, YtDlpFailureKind } from '../../../shared/types.js';

export interface CookieTestFeedbackProps {
  cookieTestResult: CookiesTestResponse;
  onSwitchToExtensionMode: () => void;
}

const SWITCH_TO_EXTENSION_KINDS: ReadonlySet<YtDlpFailureKind> = new Set([
  'browser_locked_or_encrypted',
  'browser_not_found',
]);

export function CookieTestFeedback({ cookieTestResult, onSwitchToExtensionMode }: CookieTestFeedbackProps) {
  const failure = cookieTestResult.ok ? null : cookieTestResult.failure;
  return (
    <div role="status" className="media-row">
      {cookieTestResult.ok ? <CheckCircle2 /> : <AlertCircle />}
      <div>
        <p>
          {cookieTestResult.ok
            ? `${cookieTestResult.message}（耗时 ${cookieTestResult.latencyMs} ms）`
            : cookieTestResult.failure.message}
        </p>
        {failure?.hint && <p>{failure.hint}</p>}
        {failure && SWITCH_TO_EXTENSION_KINDS.has(failure.kind) && (
          <Button onClick={onSwitchToExtensionMode}>
            <RefreshCw />
            切换到扩展同步
          </Button>
        )}
        {failure?.detail && <pre>{failure.detail}</pre>}
      </div>
    </div>
  );
}
