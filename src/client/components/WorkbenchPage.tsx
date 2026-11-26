import { AlertTriangle, ArrowRight, CheckCircle2, Film, FolderOpen, KeyRound, Subtitles } from 'lucide-react';
import type { HealthResponse, PublicSettings } from '../../shared/types.js';

interface WorkbenchPageProps {
  health: HealthResponse | null;
  settings: PublicSettings | null;
  onNavigateSettings: () => void;
}

export function WorkbenchPage({ health, settings, onNavigateSettings }: WorkbenchPageProps) {
  const missingTools: string[] = [];
  if (health && !health.ytDlp.available) missingTools.push('yt-dlp');
  if (health && !health.ffmpeg.available) missingTools.push('ffmpeg');

  return (
    <div className="page-stack">
      {missingTools.length > 0 && (
        <div className="alert-banner alert-banner-warning" role="alert">
          <div className="alert-banner-content">
            <AlertTriangle size={18} className="alert-icon" />
            <div>
              <div className="alert-title">
                本机缺少必要依赖：{missingTools.join('、')}
              </div>
              <div className="alert-desc">
                下载与无损封装依赖本机 yt-dlp 与 ffmpeg，请先查看安装指引或配置自定义路径。
              </div>
            </div>
          </div>
          <button type="button" className="btn btn-secondary" onClick={onNavigateSettings}>
            前往设置
            <ArrowRight size={15} />
          </button>
        </div>
      )}

      <section className="card hero-card">
        <div className="hero-header">
          <div>
            <span className="pill pill-accent">单视频工作台</span>
            <h1 className="hero-title">粘贴 YouTube 链接，一站生成双语字幕视频</h1>
            <p className="hero-subtitle">
              自动解析清晰度与字幕轨，串行下载无损封装，并由 DeepSeek 生成与视频同名的中英双语
              <code>.ass</code> 字幕。
            </p>
          </div>
        </div>

        <div className="workflow-steps">
          <div className="workflow-step">
            <div className="step-icon">
              <Film size={18} />
            </div>
            <div>
              <div className="step-title">1. 解析视频信息</div>
              <div className="step-desc">支持标准播放页、youtu.be 短链与 Shorts，默认推荐 1080p</div>
            </div>
          </div>
          <div className="workflow-step">
            <div className="step-icon">
              <Subtitles size={18} />
            </div>
            <div>
              <div className="step-title">2. 选择清晰度与字幕</div>
              <div className="step-desc">优先推荐人工字幕，外语自动翻译双语，中文字幕直下不翻译</div>
            </div>
          </div>
          <div className="workflow-step">
            <div className="step-icon">
              <FolderOpen size={18} />
            </div>
            <div>
              <div className="step-title">3. 归档至独立文件夹</div>
              <div className="step-desc">每个视频独立目录存放，本地播放器打开即自动加载双语字幕</div>
            </div>
          </div>
        </div>
      </section>

      <section className="card">
        <div className="card-header">
          <div>
            <h2 className="card-title">当前运行状态</h2>
            <p className="card-subtitle">快速确认本地保存目录、环境工具与翻译配置是否就绪</p>
          </div>
          <button type="button" className="btn btn-ghost" onClick={onNavigateSettings}>
            调整配置
          </button>
        </div>

        <div className="status-grid">
          <div className="status-tile">
            <div className="status-tile-label">
              <FolderOpen size={15} />
              默认下载路径
            </div>
            <div className="status-tile-value mono" title={settings?.defaultDownloadDir ?? ''}>
              {settings?.defaultDownloadDir ?? '加载中…'}
            </div>
          </div>

          <div className="status-tile">
            <div className="status-tile-label">
              <KeyRound size={15} />
              DeepSeek 翻译配置
            </div>
            <div className="status-tile-value">
              {settings?.deepseek.hasApiKey ? (
                <span className="inline-status inline-status-ok">
                  <CheckCircle2 size={15} />
                  已配置（{settings.deepseek.model}）
                </span>
              ) : (
                <span className="inline-status inline-status-muted">
                  未配置 API Key（仅影响非中文字幕翻译）
                </span>
              )}
            </div>
          </div>
        </div>
      </section>
    </div>
  );
}
