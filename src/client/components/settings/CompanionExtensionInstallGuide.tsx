import { Button } from '@ui-sdk/react/button';
import { AlertCircle, FolderOpen } from 'lucide-react';
import { useState } from 'react';
import type { BiReelApiClient } from '../../api.js';

export interface CompanionExtensionInstallGuideProps {
  api: BiReelApiClient;
}

export function CompanionExtensionInstallGuide({ api }: CompanionExtensionInstallGuideProps) {
  const [openError, setOpenError] = useState<string | null>(null);

  const handleOpenFolder = async () => {
    setOpenError(null);
    try {
      await api.openCompanionExtensionFolder();
    } catch (err) {
      setOpenError(err instanceof Error ? err.message : '打开扩展文件夹失败');
    }
  };

  return (
    <div className="stack-tight">
      <div className="row">
        <strong>安装配套扩展</strong>
        <Button onClick={handleOpenFolder}>
          <FolderOpen />
          打开扩展文件夹
        </Button>
      </div>
      <ol aria-label="安装配套扩展">
        <li>
          在 Edge、Chrome 或 Brave 中打开扩展管理页（地址栏输入 edge://extensions、chrome://extensions 或
          brave://extensions）。
        </li>
        <li>打开页面上的「开发者模式」开关。</li>
        <li>点击「加载已解压的扩展程序」，选择上方按钮打开的 BiReel 扩展文件夹。</li>
        <li>保持浏览器登录 YouTube，扩展会自动把登录态同步到 BiReel。</li>
      </ol>
      {openError && (
        <div role="status">
          <AlertCircle />
          <span>{openError}</span>
        </div>
      )}
    </div>
  );
}
