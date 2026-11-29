import { AlertCircle, CheckCircle2, RefreshCw } from 'lucide-react';
import type { CookiesTestResponse } from '../../../shared/types.js';
import './CookieTestFeedback.css';

export interface CookieTestFeedbackProps {
  cookieTestResult: CookiesTestResponse;
  onSwitchToExtensionMode: () => void;
}

export function CookieTestFeedback({ cookieTestResult, onSwitchToExtensionMode }: CookieTestFeedbackProps) {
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
            {cookieTestResult.message}
            {cookieTestResult.ok && `（耗时 ${cookieTestResult.latencyMs} ms）`}
          </div>
          {cookieTestResult.hint && (
            <div className="cookie-feedback-hint">{cookieTestResult.hint}</div>
          )}
          {!cookieTestResult.ok &&
            (cookieTestResult.errorKind === 'browser_locked_or_encrypted' ||
              cookieTestResult.errorKind === 'browser_not_found') && (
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
          {cookieTestResult.detail && (
            <div className="cookie-feedback-detail mono">{cookieTestResult.detail}</div>
          )}
        </div>
      </div>
    </div>
  );
}
