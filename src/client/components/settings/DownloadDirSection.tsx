import { Button } from '@ui-sdk/react/button';
import { Field, FieldDescription, FieldError, FieldLabel } from '@ui-sdk/react/field';
import { Input } from '@ui-sdk/react/input';
import { FolderOpen } from 'lucide-react';
import {
  FOLDER_PICKER_UNAVAILABLE_MESSAGE,
  type FolderPickerAvailability,
  type PublicSettings,
} from '../../../shared/types.js';
import type { BiReelApiClient } from '../../api.js';

export interface DownloadDirSectionProps {
  api: BiReelApiClient;
  folderPicker: FolderPickerAvailability | null;
  settings: PublicSettings | null;
  defaultDownloadDir: string;
  onDefaultDownloadDirChange: (value: string) => void;
  onError: (message: string | null) => void;
}

export function DownloadDirSection({
  api,
  folderPicker,
  settings,
  defaultDownloadDir,
  onDefaultDownloadDirChange,
  onError,
}: DownloadDirSectionProps) {
  const folderPickerUnavailable = folderPicker?.available === false;

  const handlePickFolder = async () => {
    onError(null);
    try {
      const result = await api.pickFolder(defaultDownloadDir || undefined);
      if (!result.cancelled && result.path) {
        onDefaultDownloadDirChange(result.path);
      }
    } catch (err) {
      onError(err instanceof Error ? err.message : '打开原生文件夹选择器失败');
    }
  };

  return (
    <section>
      <h2>
        <FolderOpen />
        下载与数据目录
      </h2>
      <p>每个视频会在默认下载路径下创建独立的视频文件夹，配置文件保存在本机独立应用数据目录中</p>

      <Field>
        <FieldLabel>默认下载路径</FieldLabel>
        <Input
          value={defaultDownloadDir}
          onValueChange={(value) => onDefaultDownloadDirChange(value)}
          placeholder="例如 D:\Videos\BiReel"
          required
        />
        <Button onClick={handlePickFolder} disabled={folderPickerUnavailable}>
          <FolderOpen />
          选择文件夹
        </Button>
        {folderPickerUnavailable && <FieldDescription>{FOLDER_PICKER_UNAVAILABLE_MESSAGE}</FieldDescription>}
        {settings?.dataDir && <FieldDescription>应用数据目录：{settings.dataDir}</FieldDescription>}
        <FieldError match="valueMissing">请填写默认下载路径</FieldError>
      </Field>
    </section>
  );
}
