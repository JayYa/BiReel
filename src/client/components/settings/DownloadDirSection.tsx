import { FolderOpen } from 'lucide-react';
import { useState } from 'react';
import {
  FOLDER_PICKER_UNAVAILABLE_MESSAGE,
  type HealthResponse,
  type PublicSettings,
} from '../../../shared/types.js';
import type { BiReelApiClient } from '../../api.js';
import type { SettingsFeedback } from './settingsFeedback.js';

export interface DownloadDirSectionProps {
  api: BiReelApiClient;
  health: HealthResponse | null;
  settings: PublicSettings | null;
  defaultDownloadDir: string;
  onDefaultDownloadDirChange: (value: string) => void;
  onFeedback: (feedback: SettingsFeedback | null) => void;
}

export function DownloadDirSection({
  api,
  health,
  settings,
  defaultDownloadDir,
  onDefaultDownloadDirChange,
  onFeedback,
}: DownloadDirSectionProps) {
  const [pickingFolder, setPickingFolder] = useState(false);
  const folderPickerUnavailable = health?.folderPicker?.available === false;

  const handlePickFolder = async () => {
    setPickingFolder(true);
    onFeedback(null);
    try {
      const result = await api.pickFolder(defaultDownloadDir || undefined);
      if (!result.cancelled && result.path) {
        onDefaultDownloadDirChange(result.path);
      }
    } catch (err) {
      onFeedback({
        type: 'error',
        text: err instanceof Error ? err.message : '打开原生文件夹选择器失败',
      });
    } finally {
      setPickingFolder(false);
    }
  };

  return (
    <section className="card">
      <div className="card-header">
        <div>
          <h2 className="card-title">
            <FolderOpen size={17} />
            下载与数据目录
          </h2>
          <p className="card-subtitle">
            每个视频会在默认下载路径下创建独立的视频文件夹，配置文件保存在本机独立应用数据目录中
          </p>
        </div>
      </div>

      <div className="field">
        <label htmlFor="default-download-dir">默认下载路径</label>
        <div className="input-with-action">
          <input
            id="default-download-dir"
            type="text"
            className="input mono"
            value={defaultDownloadDir}
            onChange={(e) => onDefaultDownloadDirChange(e.target.value)}
            placeholder="例如 D:\Videos\BiReel"
            required
          />
          <button
            type="button"
            className="btn btn-secondary"
            onClick={() => void handlePickFolder()}
            disabled={pickingFolder || folderPickerUnavailable}
          >
            <FolderOpen size={15} />
            {pickingFolder ? '等待选择…' : '选择文件夹'}
          </button>
        </div>
        {folderPickerUnavailable && (
          <div className="field-hint">{FOLDER_PICKER_UNAVAILABLE_MESSAGE}</div>
        )}
        {settings?.dataDir && (
          <div className="field-hint">
            应用数据目录：<span className="mono">{settings.dataDir}</span>
          </div>
        )}
      </div>
    </section>
  );
}
