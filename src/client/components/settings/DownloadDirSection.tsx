import { Button } from '@ui-sdk/react/button';
import { Field, FieldDescription, FieldError, FieldLabel } from '@ui-sdk/react/field';
import { Input } from '@ui-sdk/react/input';
import { AlertCircle, FolderOpen } from 'lucide-react';
import { useAppStoreSnapshot } from '../../appStore/index.js';
import { useSettingsDraft, useSettingsDraftSnapshot } from '../../settingsDraft/index.js';
import { ButtonIcon } from '../ButtonIcon.js';

export function DownloadDirSection() {
  const draft = useSettingsDraft();
  const { defaultDownloadDir, pickError } = useSettingsDraftSnapshot();
  const { settings } = useAppStoreSnapshot();

  return (
    <div className="check-content">
      <p className="muted">每个视频会在这里建一个独立的文件夹。</p>

      <Field>
        <FieldLabel>默认下载路径</FieldLabel>
        <Input
          value={defaultDownloadDir}
          onValueChange={draft.setDefaultDownloadDir}
          placeholder="例如 D:\Videos\BiReel"
          required
        />
        <Button onClick={draft.pickFolder}>
          <ButtonIcon icon={FolderOpen} />
          选择文件夹
        </Button>
        {pickError && (
          <p role="alert">
            <AlertCircle />
            {pickError}
          </p>
        )}
        {settings?.dataDir && <FieldDescription>应用数据目录：{settings.dataDir}</FieldDescription>}
        <FieldError match="valueMissing">请填写默认下载路径</FieldError>
      </Field>
    </div>
  );
}
