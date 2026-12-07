import { Button } from '@ui-sdk/react/button';
import { Field, FieldDescription, FieldError, FieldLabel } from '@ui-sdk/react/field';
import { Input } from '@ui-sdk/react/input';
import { AlertCircle, FolderOpen } from 'lucide-react';
import { useId, useState } from 'react';
import type { PublicSettings } from '../../../shared/types.js';
import type { BiReelApiClient } from '../../api.js';

export interface DownloadDirSectionProps {
  api: BiReelApiClient;
  settings: PublicSettings | null;
  defaultDownloadDir: string;
  onDefaultDownloadDirChange: (value: string) => void;
}

export function DownloadDirSection({
  api,
  settings,
  defaultDownloadDir,
  onDefaultDownloadDirChange,
}: DownloadDirSectionProps) {
  const headingId = useId();
  const [pickError, setPickError] = useState<string | null>(null);

  const handlePickFolder = async () => {
    setPickError(null);
    try {
      const result = await api.pickFolder(defaultDownloadDir || undefined);
      if (!result.cancelled && result.path) {
        onDefaultDownloadDirChange(result.path);
      }
    } catch (err) {
      setPickError(err instanceof Error ? err.message : '打开原生文件夹选择器失败');
    }
  };

  return (
    <section aria-labelledby={headingId}>
      <h2 id={headingId}>
        <FolderOpen />
        下载与数据目录
      </h2>
      <p>每个视频会在默认下载路径下创建独立的视频文件夹，配置文件保存在本机独立应用数据目录中</p>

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
    </section>
  );
}
