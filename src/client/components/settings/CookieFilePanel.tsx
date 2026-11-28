import { FileText, Trash2, Upload } from 'lucide-react';
import { useRef, useState, type ChangeEvent, type DragEvent } from 'react';
import type { PublicSettings } from '../../../shared/types.js';
import { formatUploadedAt } from './cookieSource.js';

export interface CookieFilePanelProps {
  settings: PublicSettings | null;
  uploadingCookies: boolean;
  clearingCookies: boolean;
  onUploadFile: (file: File) => Promise<void>;
  onClear: () => void;
}

export function CookieFilePanel({
  settings,
  uploadingCookies,
  clearingCookies,
  onUploadFile,
  onClear,
}: CookieFilePanelProps) {
  const [isDraggingCookies, setIsDraggingCookies] = useState(false);
  const cookiesFileInputRef = useRef<HTMLInputElement | null>(null);

  const handleUploadCookieFile = async (file: File) => {
    try {
      await onUploadFile(file);
    } finally {
      if (cookiesFileInputRef.current) {
        cookiesFileInputRef.current.value = '';
      }
    }
  };

  const handleCookieInputChange = (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    if (file) {
      void handleUploadCookieFile(file);
    }
  };

  const handleCookieDragOver = (event: DragEvent<HTMLDivElement>) => {
    event.preventDefault();
    setIsDraggingCookies(true);
  };

  const handleCookieDragLeave = (event: DragEvent<HTMLDivElement>) => {
    event.preventDefault();
    setIsDraggingCookies(false);
  };

  const handleCookieDrop = (event: DragEvent<HTMLDivElement>) => {
    event.preventDefault();
    setIsDraggingCookies(false);
    const file = event.dataTransfer.files?.[0];
    if (file) {
      void handleUploadCookieFile(file);
    }
  };

  return (
    <div className="cookie-panel">
      <input
        ref={cookiesFileInputRef}
        id="cookies-file-input"
        type="file"
        accept=".txt,text/plain"
        aria-label="上传 cookies.txt 文件"
        className="sr-only"
        onChange={handleCookieInputChange}
      />

      {settings?.cookieSource.mode === 'file' && (
        <div className="cookie-file-summary">
          <div className="cookie-file-meta">
            <FileText size={18} className="cookie-file-icon" />
            <div>
              <div className="cookie-file-name-row">
                <span className="pill pill-success">已上传</span>
                <span className="mono cookie-file-name">{settings.cookieSource.fileName}</span>
              </div>
              <div className="field-hint">
                上传时间：{formatUploadedAt(settings.cookieSource.uploadedAt)}（已保存在应用数据目录，重新上传将直接覆盖）
              </div>
            </div>
          </div>
          <div className="cookie-file-actions">
            <button
              type="button"
              className="btn btn-secondary btn-xs"
              onClick={() => cookiesFileInputRef.current?.click()}
              disabled={uploadingCookies || clearingCookies}
            >
              <Upload size={13} />
              重新上传覆盖
            </button>
            <button
              type="button"
              className="btn btn-ghost btn-xs btn-danger-text"
              onClick={onClear}
              disabled={uploadingCookies || clearingCookies}
            >
              <Trash2 size={13} />
              清除 Cookies 文件
            </button>
          </div>
        </div>
      )}

      <div
        data-testid="cookies-dropzone"
        className={`cookie-dropzone ${isDraggingCookies ? 'cookie-dropzone-active' : ''}`}
        onDragOver={handleCookieDragOver}
        onDragLeave={handleCookieDragLeave}
        onDrop={handleCookieDrop}
        onClick={() => cookiesFileInputRef.current?.click()}
        role="button"
        tabIndex={0}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            cookiesFileInputRef.current?.click();
          }
        }}
      >
        <Upload size={22} className="cookie-dropzone-icon" />
        <div className="cookie-dropzone-title">
          {uploadingCookies
            ? '正在上传并校验 cookies.txt…'
            : settings?.cookieSource.mode === 'file'
              ? '拖拽新的 cookies.txt 到此处覆盖上传，或点击重新选择文件'
              : '拖拽 cookies.txt 到此处上传，或点击选择文件'}
        </div>
        <div className="cookie-dropzone-sub">
          支持标准 Netscape 格式 cookies.txt（无需手填本地路径，上传后立即持久化生效）
        </div>
      </div>
    </div>
  );
}
