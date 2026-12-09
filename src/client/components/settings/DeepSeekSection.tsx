import { Button } from '@ui-sdk/react/button';
import { Collapsible, CollapsiblePanel, CollapsibleTrigger } from '@ui-sdk/react/collapsible';
import { Field, FieldDescription, FieldLabel } from '@ui-sdk/react/field';
import { Input } from '@ui-sdk/react/input';
import { PasswordInput, PasswordInputControl, PasswordInputToggle } from '@ui-sdk/react/password-input';
import { AlertCircle, CheckCircle2, ChevronDown, Eye, EyeOff, Sparkles, Trash2 } from 'lucide-react';
import { DEFAULT_DEEPSEEK_BASE_URL, DEFAULT_DEEPSEEK_MODEL } from '../../../shared/types.js';
import { useAppStoreSnapshot } from '../../appStore/index.js';
import { useSettingsDraft, useSettingsDraftSnapshot } from '../../settingsDraft/index.js';
import { ButtonIcon } from '../ButtonIcon.js';

export function DeepSeekSection() {
  const draft = useSettingsDraft();
  const { apiKeyInput, clearSavedApiKey, baseUrl, model, deepSeekTestResult: testResult } = useSettingsDraftSnapshot();
  const { settings } = useAppStoreSnapshot();
  const hasSavedKey = Boolean(settings?.deepseek.hasApiKey) && !clearSavedApiKey;

  return (
    <div className="check-content">
      <p className="muted">把非中文字幕翻译成双语 .ass 字幕时使用；中文字幕不需要。</p>
      {hasSavedKey ? (
        <p>
          <span>已配置</span> <span>{settings?.deepseek.apiKeyMasked}</span>
        </p>
      ) : (
        <p>未配置</p>
      )}

      <Field>
        <FieldLabel>DeepSeek API Key</FieldLabel>
        <PasswordInput value={apiKeyInput} autoComplete="off" onValueChange={draft.setApiKeyInput}>
          <PasswordInputControl
            placeholder={
              hasSavedKey ? '已保存密钥（留空保持不变，输入新密钥可覆盖）' : '请输入 sk- 开头的 DeepSeek API Key'
            }
          />
          <PasswordInputToggle aria-label="显示 API Key">
            {(state) => (state.visible ? <EyeOff aria-hidden="true" /> : <Eye aria-hidden="true" />)}
          </PasswordInputToggle>
        </PasswordInput>
        <Button onClick={draft.testDeepSeek}>
          <ButtonIcon icon={Sparkles} />
          测试连通性
        </Button>
        {hasSavedKey && (
          <Button onClick={draft.markSavedApiKeyForRemoval}>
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
            <Input value={baseUrl} onValueChange={draft.setBaseUrl} placeholder={DEFAULT_DEEPSEEK_BASE_URL} />
            <FieldDescription>默认 {DEFAULT_DEEPSEEK_BASE_URL}，兼容 /v1 中转地址</FieldDescription>
          </Field>
          <Field>
            <FieldLabel>模型名称</FieldLabel>
            <Input value={model} onValueChange={draft.setModel} placeholder={DEFAULT_DEEPSEEK_MODEL} />
            <FieldDescription>默认 {DEFAULT_DEEPSEEK_MODEL}（翻译请求自动关闭思考模式）</FieldDescription>
          </Field>
        </CollapsiblePanel>
      </Collapsible>
    </div>
  );
}
