import { AlertCircle, CheckCircle2, ChevronDown, ChevronRight, KeyRound, Sparkles, Trash2 } from 'lucide-react';
import { useState } from 'react';
import {
  DEFAULT_DEEPSEEK_BASE_URL,
  DEFAULT_DEEPSEEK_MODEL,
  type DeepSeekTestResponse,
  type PublicSettings,
} from '../../../shared/types.js';
import type { BiReelApiClient } from '../../api.js';

export interface DeepSeekSectionProps {
  api: BiReelApiClient;
  settings: PublicSettings | null;
  apiKeyInput: string;
  onApiKeyInputChange: (value: string) => void;
  clearSavedApiKey: boolean;
  onClearSavedApiKeyChange: (value: boolean) => void;
  baseUrl: string;
  onBaseUrlChange: (value: string) => void;
  model: string;
  onModelChange: (value: string) => void;
}

export function DeepSeekSection({
  api,
  settings,
  apiKeyInput,
  onApiKeyInputChange,
  clearSavedApiKey,
  onClearSavedApiKeyChange,
  baseUrl,
  onBaseUrlChange,
  model,
  onModelChange,
}: DeepSeekSectionProps) {
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const [testingDeepSeek, setTestingDeepSeek] = useState(false);
  const [testResult, setTestResult] = useState<DeepSeekTestResponse | null>(null);

  const handleTestDeepSeek = async () => {
    setTestingDeepSeek(true);
    setTestResult(null);
    try {
      const result = await api.testDeepSeek({
        ...(apiKeyInput.trim() ? { apiKey: apiKeyInput.trim() } : {}),
        baseUrl: baseUrl.trim() || DEFAULT_DEEPSEEK_BASE_URL,
        model: model.trim() || DEFAULT_DEEPSEEK_MODEL,
      });
      setTestResult(result);
    } catch (err) {
      setTestResult({
        ok: false,
        message: err instanceof Error ? err.message : '连通性测试失败',
        model: model.trim() || DEFAULT_DEEPSEEK_MODEL,
        baseUrl: baseUrl.trim() || DEFAULT_DEEPSEEK_BASE_URL,
        latencyMs: 0,
      });
    } finally {
      setTestingDeepSeek(false);
    }
  };

  return (
    <section className="card">
      <div className="card-header">
        <div>
          <h2 className="card-title">
            <KeyRound size={17} />
            DeepSeek 翻译配置
          </h2>
          <p className="card-subtitle">
            用于将非中文字幕翻译为中英双语 .ass 字幕；默认使用 deepseek-flash 并关闭思考模式
          </p>
        </div>
        {settings?.deepseek.hasApiKey && !clearSavedApiKey ? (
          <div className="key-status-badge">
            <span className="pill pill-success">已配置</span>
            <span className="mono masked-key">{settings.deepseek.apiKeyMasked}</span>
          </div>
        ) : (
          <span className="pill pill-neutral">未配置</span>
        )}
      </div>

      <div className="field">
        <label htmlFor="deepseek-api-key">DeepSeek API Key</label>
        <div className="input-with-action">
          <input
            id="deepseek-api-key"
            type="password"
            autoComplete="off"
            className="input mono"
            value={apiKeyInput}
            onChange={(e) => {
              onApiKeyInputChange(e.target.value);
              if (e.target.value.trim()) {
                onClearSavedApiKeyChange(false);
              }
            }}
            placeholder={
              settings?.deepseek.hasApiKey && !clearSavedApiKey
                ? '已保存密钥（留空保持不变，输入新密钥可覆盖）'
                : '请输入 sk- 开头的 DeepSeek API Key'
            }
          />
          <button
            type="button"
            className="btn btn-secondary"
            onClick={() => void handleTestDeepSeek()}
            disabled={testingDeepSeek}
          >
            <Sparkles size={15} />
            {testingDeepSeek ? '测试中…' : '测试连通性'}
          </button>
          {settings?.deepseek.hasApiKey && !clearSavedApiKey && (
            <button
              type="button"
              className="btn btn-ghost btn-danger-text"
              onClick={() => {
                onApiKeyInputChange('');
                onClearSavedApiKeyChange(true);
              }}
            >
              <Trash2 size={15} />
              清除
            </button>
          )}
        </div>
        {clearSavedApiKey && (
          <div className="field-hint field-hint-warn">
            点击下方「保存设置」后将清除已保存的 DeepSeek API Key。
          </div>
        )}
      </div>

      {testResult && (
        <div
          className={`inline-feedback ${testResult.ok ? 'inline-feedback-success' : 'inline-feedback-error'}`}
          role="status"
        >
          {testResult.ok ? <CheckCircle2 size={16} /> : <AlertCircle size={16} />}
          <span>
            {testResult.message}
            {testResult.ok && `（耗时 ${testResult.latencyMs} ms）`}
          </span>
        </div>
      )}

      <div className="advanced-section">
        <button
          type="button"
          className="advanced-toggle"
          aria-expanded={advancedOpen}
          onClick={() => setAdvancedOpen((prev) => !prev)}
        >
          {advancedOpen ? <ChevronDown size={16} /> : <ChevronRight size={16} />}
          <span>高级选项（Base URL 与模型名称）</span>
        </button>

        {advancedOpen && (
          <div className="advanced-body field-grid two-cols">
            <div className="field">
              <label htmlFor="deepseek-base-url">DeepSeek Base URL</label>
              <input
                id="deepseek-base-url"
                type="text"
                className="input mono"
                value={baseUrl}
                onChange={(e) => onBaseUrlChange(e.target.value)}
                placeholder={DEFAULT_DEEPSEEK_BASE_URL}
              />
              <div className="field-hint">默认 {DEFAULT_DEEPSEEK_BASE_URL}，兼容 /v1 中转地址</div>
            </div>
            <div className="field">
              <label htmlFor="deepseek-model">模型名称</label>
              <input
                id="deepseek-model"
                type="text"
                className="input mono"
                value={model}
                onChange={(e) => onModelChange(e.target.value)}
                placeholder={DEFAULT_DEEPSEEK_MODEL}
              />
              <div className="field-hint">默认 {DEFAULT_DEEPSEEK_MODEL}（翻译请求自动关闭思考模式）</div>
            </div>
          </div>
        )}
      </div>
    </section>
  );
}
