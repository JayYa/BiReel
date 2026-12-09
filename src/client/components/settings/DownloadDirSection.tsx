import { Button } from '@ui-sdk/react/button';
import { Field, FieldDescription, FieldError, FieldLabel } from '@ui-sdk/react/field';
import { Input } from '@ui-sdk/react/input';
import { AlertCircle, FolderOpen } from 'lucide-react';
import { useState } from 'react';
import { useAppStore, useAppStoreSnapshot } from '../../appStore/index.js';

export interface DownloadDirSectionProps {
  defaultDownloadDir: string;
  onDefaultDownloadDirChange: (value: string) => void;
}

export function DownloadDirSection({ defaultDownloadDir, onDefaultDownloadDirChange }: DownloadDirSectionProps) {
  const store = useAppStore();
  const { settings } = useAppStoreSnapshot();
  const [pickError, setPickError] = useState<string | null>(null);

  const handlePickFolder = async () => {
    setPickError(null);
    try {
      const result = await store.pickFolder(defaultDownloadDir || undefined);
      if (!result.cancelled && result.path) {
        onDefaultDownloadDirChange(result.path);
      }
    } catch (err) {
      setPickError(err instanceof Error ? err.message : '打开原生文件夹选择器失败');
    }
  };

  return (
    <div className="check-content">
      <p className="muted">每个视频会在这里建一个独立的文件夹。</p>

      <Field>
        <FieldLabel>默认下载路径</FieldLabel>
        <Input
          value={defaultDownloadDir}
          onValueChange={(value) => {
            setPickError(null);
            onDefaultDownloadDirChange(value);
          }}
          placeholder="例如 D:\Videos\BiReel"
          required
        />
        <Button onClick={handlePickFolder}>
          <FolderOpen />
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
