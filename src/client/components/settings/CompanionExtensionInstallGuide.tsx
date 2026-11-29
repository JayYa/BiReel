import { AlertCircle, FolderOpen } from 'lucide-react';
import { useState } from 'react';
import type { BiReelApiClient } from '../../api.js';
import './CompanionExtensionInstallGuide.css';

export interface CompanionExtensionInstallGuideProps {
  api: BiReelApiClient;
}

export function CompanionExtensionInstallGuide({ api }: CompanionExtensionInstallGuideProps) {
  const [opening, setOpening] = useState(false);
  const [openError, setOpenError] = useState<string | null>(null);

  const handleOpenFolder = async () => {
    setOpening(true);
    setOpenError(null);
    try {
      await api.openCompanionExtensionFolder();
    } catch (err) {
      setOpenError(err instanceof Error ? err.message : '打开扩展文件夹失败');
    } finally {
      setOpening(false);
    }
  };

  return (
    <div className="extension-install-guide">
      <div className="extension-install-header">
        <span className="extension-install-title">安装配套扩展</span>
        <button
          type="button"
          className="btn btn-secondary"
          onClick={() => void handleOpenFolder()}
          disabled={opening}
        >
          <FolderOpen size={15} />
          打开扩展文件夹
        </button>
      </div>
      <ol className="extension-install-steps" aria-label="安装配套扩展">
        <li>在 Edge、Chrome 或 Brave 中打开扩展管理页（地址栏输入 edge://extensions、chrome://extensions 或 brave://extensions）。</li>
        <li>打开页面上的「开发者模式」开关。</li>
        <li>点击「加载已解压的扩展程序」，选择上方按钮打开的 BiReel 扩展文件夹。</li>
        <li>保持浏览器登录 YouTube，扩展会自动把登录态同步到 BiReel。</li>
      </ol>
      {openError && (
        <div className="inline-feedback inline-feedback-error" role="status">
          <AlertCircle size={16} />
          <span>{openError}</span>
        </div>
      )}
    </div>
  );
}
