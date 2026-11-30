import { AlertCircle, CheckCircle2, RefreshCw } from 'lucide-react';
import type { CookiesTestResponse, YtDlpFailureKind } from '../../../shared/types.js';
import './CookieTestFeedback.css';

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
    <div
      className={`cookie-feedback-block ${
        cookieTestResult.ok ? 'inline-feedback-success' : 'inline-feedback-error'
      }`}
      role="status"
    >
      <div className="cookie-feedback-main">
        {cookieTestResult.ok ? (
          <CheckCircle2 size={16} className="cookie-feedback-icon" />
        ) : (
          <AlertCircle size={16} className="cookie-feedback-icon" />
        )}
        <div className="cookie-feedback-body">
          <div className="cookie-feedback-title">
            {cookieTestResult.ok
              ? `${cookieTestResult.message}（耗时 ${cookieTestResult.latencyMs} ms）`
              : cookieTestResult.failure.message}
          </div>
          {failure?.hint && <div className="cookie-feedback-hint">{failure.hint}</div>}
          {failure && SWITCH_TO_EXTENSION_KINDS.has(failure.kind) && (
            <div className="cookie-feedback-action">
              <button
                type="button"
                className="btn btn-secondary btn-xs"
                onClick={onSwitchToExtensionMode}
              >
                <RefreshCw size={13} />
                切换到扩展同步
              </button>
            </div>
          )}
          {failure?.detail && <div className="cookie-feedback-detail mono">{failure.detail}</div>}
        </div>
      </div>
    </div>
  );
}
