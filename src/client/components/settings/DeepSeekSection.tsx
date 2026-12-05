import { Button } from '@ui-sdk/react/button';
import { Collapsible, CollapsiblePanel, CollapsibleTrigger } from '@ui-sdk/react/collapsible';
import { Field, FieldDescription, FieldLabel } from '@ui-sdk/react/field';
import { Input } from '@ui-sdk/react/input';
import { PasswordInput, PasswordInputControl, PasswordInputToggle } from '@ui-sdk/react/password-input';
import { AlertCircle, CheckCircle2, ChevronDown, Eye, EyeOff, KeyRound, Sparkles, Trash2 } from 'lucide-react';
import { useState } from 'react';
import {
  DEFAULT_DEEPSEEK_BASE_URL,
  DEFAULT_DEEPSEEK_MODEL,
  type DeepSeekTestResponse,
  type PublicSettings,
} from '../../../shared/types.js';
import type { BiReelApiClient } from '../../api.js';
import { CustomTermsEditor } from './CustomTermsEditor.js';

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
  const [testResult, setTestResult] = useState<DeepSeekTestResponse | null>(null);
  const hasSavedKey = Boolean(settings?.deepseek.hasApiKey) && !clearSavedApiKey;

  const handleTestDeepSeek = async () => {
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
    }
  };

  return (
    <section>
      <h2>
        <KeyRound />
        DeepSeek 翻译配置
      </h2>
      <p>用于将非中文字幕翻译为中英双语 .ass 字幕；默认使用 deepseek-flash 并关闭思考模式</p>
      {hasSavedKey ? (
        <p>
          <span>已配置</span> <span>{settings?.deepseek.apiKeyMasked}</span>
        </p>
      ) : (
        <p>未配置</p>
      )}

      <Field>
        <FieldLabel>DeepSeek API Key</FieldLabel>
        <PasswordInput
          value={apiKeyInput}
          autoComplete="off"
          onValueChange={(value) => {
            onApiKeyInputChange(value);
            if (value.trim()) {
              onClearSavedApiKeyChange(false);
            }
          }}
        >
          <PasswordInputControl
            placeholder={
              hasSavedKey ? '已保存密钥（留空保持不变，输入新密钥可覆盖）' : '请输入 sk- 开头的 DeepSeek API Key'
            }
          />
          <PasswordInputToggle aria-label="显示 API Key">
            {(state) => (state.visible ? <EyeOff aria-hidden="true" /> : <Eye aria-hidden="true" />)}
          </PasswordInputToggle>
        </PasswordInput>
        <Button onClick={handleTestDeepSeek}>
          <Sparkles />
          测试连通性
        </Button>
        {hasSavedKey && (
          <Button
            onClick={() => {
              onApiKeyInputChange('');
              onClearSavedApiKeyChange(true);
            }}
          >
            <Trash2 />
            清除
          </Button>
        )}
        {clearSavedApiKey && (
          <FieldDescription>点击下方「保存设置」后将清除已保存的 DeepSeek API Key。</FieldDescription>
        )}
      </Field>

      {testResult && (
        <p role="status">
          {testResult.ok ? <CheckCircle2 /> : <AlertCircle />}
          {testResult.message}
          {testResult.ok && `（耗时 ${testResult.latencyMs} ms）`}
        </p>
      )}

      <Collapsible>
        <CollapsibleTrigger>
          高级选项（Base URL 与模型名称）
          <ChevronDown aria-hidden="true" />
        </CollapsibleTrigger>
        <CollapsiblePanel>
          <Field>
            <FieldLabel>DeepSeek Base URL</FieldLabel>
            <Input
              value={baseUrl}
              onValueChange={(value) => onBaseUrlChange(value)}
              placeholder={DEFAULT_DEEPSEEK_BASE_URL}
            />
            <FieldDescription>默认 {DEFAULT_DEEPSEEK_BASE_URL}，兼容 /v1 中转地址</FieldDescription>
          </Field>
          <Field>
            <FieldLabel>模型名称</FieldLabel>
            <Input value={model} onValueChange={(value) => onModelChange(value)} placeholder={DEFAULT_DEEPSEEK_MODEL} />
            <FieldDescription>默认 {DEFAULT_DEEPSEEK_MODEL}（翻译请求自动关闭思考模式）</FieldDescription>
          </Field>
        </CollapsiblePanel>
      </Collapsible>

      <CustomTermsEditor api={api} />
    </section>
  );
}
