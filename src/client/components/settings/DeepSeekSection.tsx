import { Button } from '@ui-sdk/react/button';
import { Collapsible, CollapsiblePanel, CollapsibleTrigger } from '@ui-sdk/react/collapsible';
import { Field, FieldDescription, FieldLabel } from '@ui-sdk/react/field';
import { Input } from '@ui-sdk/react/input';
import { PasswordInput, PasswordInputControl, PasswordInputToggle } from '@ui-sdk/react/password-input';
import { AlertCircle, CheckCircle2, ChevronDown, Eye, EyeOff, Sparkles, Trash2 } from 'lucide-react';
import { DEFAULT_DEEPSEEK_BASE_URL, DEFAULT_DEEPSEEK_MODEL } from '../../../shared/types.js';
import { useAppStore, useAppStoreSnapshot } from '../../appStore/index.js';
import { ButtonIcon } from '../ButtonIcon.js';

export function DeepSeekSection() {
  const draft = useAppStore().settingsDraft;
  const { settings, settingsDraft } = useAppStoreSnapshot();
  const { apiKeyInput, clearSavedApiKey, baseUrl, model, deepSeekTestResult: testResult } = settingsDraft;
  const hasSavedKey = Boolean(settings?.deepseek.hasApiKey) && !clearSavedApiKey;

  return (
    <div className="check-content">
      <Field>
        <FieldLabel>DeepSeek API Key</FieldLabel>
        <PasswordInput value={apiKeyInput} autoComplete="off" onValueChange={draft.setApiKeyInput}>
          <PasswordInputControl
            placeholder={hasSavedKey ? `${settings?.deepseek.apiKeyMasked ?? ''}（留空不变）` : 'sk-…'}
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
        {clearSavedApiKey && <FieldDescription>保存后将清除已保存的 DeepSeek API Key。</FieldDescription>}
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
          高级选项
          <ChevronDown aria-hidden="true" />
        </CollapsibleTrigger>
        <CollapsiblePanel>
          <Field>
            <FieldLabel>DeepSeek Base URL</FieldLabel>
            <Input
              aria-description="兼容 /v1 中转地址"
              value={baseUrl}
              onValueChange={draft.setBaseUrl}
              placeholder={DEFAULT_DEEPSEEK_BASE_URL}
            />
          </Field>
          <Field>
            <FieldLabel>模型名称</FieldLabel>
            <Input value={model} onValueChange={draft.setModel} placeholder={DEFAULT_DEEPSEEK_MODEL} />
          </Field>
        </CollapsiblePanel>
      </Collapsible>
    </div>
  );
}
