import {
  AlertCircle,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Copy,
  FolderOpen,
  KeyRound,
  RefreshCw,
  Save,
  Sparkles,
  Terminal,
  Trash2,
} from 'lucide-react';
import { useEffect, useState, type FormEvent } from 'react';
import {
  DEFAULT_DEEPSEEK_BASE_URL,
  DEFAULT_DEEPSEEK_MODEL,
  type BinaryHealth,
  type DeepSeekTestResponse,
  type HealthResponse,
  type PublicSettings,
} from '../../shared/types.js';
import type { BiReelApiClient } from '../api.js';

interface SettingsPageProps {
  api: BiReelApiClient;
  health: HealthResponse | null;
  settings: PublicSettings | null;
  healthLoading: boolean;
  onRefreshHealth: () => Promise<void>;
  onSettingsSaved: (updated: PublicSettings) => void;
}

interface BinaryRowProps {
  name: string;
  data: BinaryHealth | undefined;
  copiedCommand: string | null;
  onCopyCommand: (command: string) => void;
}

function BinaryStatusRow({ name, data, copiedCommand, onCopyCommand }: BinaryRowProps) {
  return (
    <div className="binary-row">
      <div className="binary-row-top">
        <div className="binary-name-group">
          <span className="binary-name">{name}</span>
          {data ? (
            data.available ? (
              <span className="pill pill-success">
                <CheckCircle2 size={13} />
                已就绪
              </span>
            ) : (
              <span className="pill pill-danger">
                <AlertCircle size={13} />
                未检测到
              </span>
            )
          ) : (
            <span className="pill pill-neutral">检测中…</span>
          )}
        </div>
        {data?.version && <span className="mono version-tag">{data.version}</span>}
      </div>

      {data?.available && (
        <div className="binary-meta mono">路径：{data.resolvedPath}</div>
      )}

      {data && !data.available && (
        <div className="install-guide">
          <p className="install-hint">{data.installHint}</p>
          <div className="command-box">
            <code className="mono">{data.installCommand}</code>
            <button
              type="button"
              className="btn btn-xs btn-ghost"
              onClick={() => onCopyCommand(data.installCommand)}
            >
              {copiedCommand === data.installCommand ? (
                <>
                  <Check size={13} />
                  已复制
                </>
              ) : (
                <>
                  <Copy size={13} />
                  复制命令
                </>
              )}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

export function SettingsPage({
  api,
  health,
  settings,
  healthLoading,
  onRefreshHealth,
  onSettingsSaved,
}: SettingsPageProps) {
  const [defaultDownloadDir, setDefaultDownloadDir] = useState('');
  const [apiKeyInput, setApiKeyInput] = useState('');
  const [clearSavedApiKey, setClearSavedApiKey] = useState(false);
  const [baseUrl, setBaseUrl] = useState(DEFAULT_DEEPSEEK_BASE_URL);
  const [model, setModel] = useState(DEFAULT_DEEPSEEK_MODEL);
  const [ytDlpPath, setYtDlpPath] = useState('');
  const [ffmpegPath, setFfmpegPath] = useState('');
  const [advancedOpen, setAdvancedOpen] = useState(false);

  const [pickingFolder, setPickingFolder] = useState(false);
  const [saving, setSaving] = useState(false);
  const [testingDeepSeek, setTestingDeepSeek] = useState(false);
  const [saveFeedback, setSaveFeedback] = useState<{ type: 'success' | 'error'; text: string } | null>(null);
  const [testResult, setTestResult] = useState<DeepSeekTestResponse | null>(null);
  const [copiedCommand, setCopiedCommand] = useState<string | null>(null);

  useEffect(() => {
    if (!settings) return;
    setDefaultDownloadDir(settings.defaultDownloadDir);
    setBaseUrl(settings.deepseek.baseUrl || DEFAULT_DEEPSEEK_BASE_URL);
    setModel(settings.deepseek.model || DEFAULT_DEEPSEEK_MODEL);
    setYtDlpPath(settings.binaries.ytDlpPath);
    setFfmpegPath(settings.binaries.ffmpegPath);
    setApiKeyInput('');
    setClearSavedApiKey(false);
  }, [settings]);

  const handleCopyCommand = async (command: string) => {
    try {
      await navigator.clipboard?.writeText(command);
      setCopiedCommand(command);
      window.setTimeout(() => setCopiedCommand(null), 2000);
    } catch {
      // Clipboard API may be unavailable in non-HTTPS contexts
    }
  };

  const handlePickFolder = async () => {
    setPickingFolder(true);
    setSaveFeedback(null);
    try {
      const result = await api.pickFolder(defaultDownloadDir || undefined);
      if (!result.cancelled && result.path) {
        setDefaultDownloadDir(result.path);
      }
    } catch (err) {
      setSaveFeedback({
        type: 'error',
        text: err instanceof Error ? err.message : '打开原生文件夹选择器失败',
      });
    } finally {
      setPickingFolder(false);
    }
  };

  const handleTestDeepSeek = async () => {
    setTestingDeepSeek(true);
    setTestResult(null);
    try {
      const result = await api.testDeepSeek({
        ...(apiKeyInput.trim() ? { apiKey: apiKeyInput.trim() } : {}),
        baseUrl: baseUrl.trim() || DEFAULT_DEEPSEEK_BASE_URL,
        model: model.trim() || DEFAULT_DEEPSEEK_MODEL,
      });
      setTestResult(result);
    } catch (err) {
      setTestResult({
        ok: false,
        message: err instanceof Error ? err.message : '连通性测试失败',
        model: model.trim() || DEFAULT_DEEPSEEK_MODEL,
        baseUrl: baseUrl.trim() || DEFAULT_DEEPSEEK_BASE_URL,
        latencyMs: 0,
      });
    } finally {
      setTestingDeepSeek(false);
    }
  };

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault();
    setSaving(true);
    setSaveFeedback(null);
    try {
      const deepseekPatch: { apiKey?: string; baseUrl?: string; model?: string } = {
        baseUrl: baseUrl.trim() || DEFAULT_DEEPSEEK_BASE_URL,
        model: model.trim() || DEFAULT_DEEPSEEK_MODEL,
      };
      if (clearSavedApiKey && !apiKeyInput.trim()) {
        deepseekPatch.apiKey = '';
      } else if (apiKeyInput.trim()) {
        deepseekPatch.apiKey = apiKeyInput.trim();
      }

      const updated = await api.updateSettings({
        defaultDownloadDir: defaultDownloadDir.trim(),
        deepseek: deepseekPatch,
        binaries: {
          ytDlpPath: ytDlpPath.trim(),
          ffmpegPath: ffmpegPath.trim(),
        },
      });
      onSettingsSaved(updated);
      setApiKeyInput('');
      setClearSavedApiKey(false);
      setSaveFeedback({ type: 'success', text: '设置已保存，服务重启后将自动恢复。' });
      await onRefreshHealth();
    } catch (err) {
      setSaveFeedback({
        type: 'error',
        text: err instanceof Error ? err.message : '保存设置失败',
      });
    } finally {
      setSaving(false);
    }
  };

  return (
    <form className="page-stack" onSubmit={handleSubmit}>
      <section className="card">
        <div className="card-header">
          <div>
            <h2 className="card-title">
              <Terminal size={17} />
              环境体检
            </h2>
            <p className="card-subtitle">
              检测本机 yt-dlp 与 ffmpeg 可用状态；如未加入 PATH，可在下方填写自定义可执行文件路径
            </p>
          </div>
          <button
            type="button"
            className="btn btn-secondary"
            onClick={() => void onRefreshHealth()}
            disabled={healthLoading}
          >
            <RefreshCw size={15} className={healthLoading ? 'spin' : ''} />
            重新检测
          </button>
        </div>

        <div className="binary-list">
          <BinaryStatusRow
            name="yt-dlp"
            data={health?.ytDlp}
            copiedCommand={copiedCommand}
            onCopyCommand={(cmd) => void handleCopyCommand(cmd)}
          />
          <BinaryStatusRow
            name="ffmpeg"
            data={health?.ffmpeg}
            copiedCommand={copiedCommand}
            onCopyCommand={(cmd) => void handleCopyCommand(cmd)}
          />
        </div>

        <div className="field-grid two-cols">
          <div className="field">
            <label htmlFor="yt-dlp-path">自定义 yt-dlp 路径（可选）</label>
            <input
              id="yt-dlp-path"
              type="text"
              className="input mono"
              value={ytDlpPath}
              onChange={(e) => setYtDlpPath(e.target.value)}
              placeholder="留空则自动从系统 PATH 检测，例如 C:\Tools\yt-dlp.exe"
            />
          </div>
          <div className="field">
            <label htmlFor="ffmpeg-path">自定义 ffmpeg 路径（可选）</label>
            <input
              id="ffmpeg-path"
              type="text"
              className="input mono"
              value={ffmpegPath}
              onChange={(e) => setFfmpegPath(e.target.value)}
              placeholder="留空则自动从系统 PATH 检测，例如 C:\Tools\ffmpeg.exe"
            />
          </div>
        </div>
      </section>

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
              onChange={(e) => setDefaultDownloadDir(e.target.value)}
              placeholder="例如 D:\Videos\BiReel"
              required
            />
            <button
              type="button"
              className="btn btn-secondary"
              onClick={() => void handlePickFolder()}
              disabled={pickingFolder}
            >
              <FolderOpen size={15} />
              {pickingFolder ? '等待选择…' : '选择文件夹'}
            </button>
          </div>
          {settings?.dataDir && (
            <div className="field-hint">
              应用数据目录：<span className="mono">{settings.dataDir}</span>
            </div>
          )}
        </div>
      </section>

      <section className="card">
        <div className="card-header">
          <div>
            <h2 className="card-title">
              <KeyRound size={17} />
              DeepSeek 翻译配置
            </h2>
            <p className="card-subtitle">
              用于将非中文字幕翻译为中英双语 .ass 字幕；默认使用 deepseek-flash 并关闭思考模式
            </p>
          </div>
          {settings?.deepseek.hasApiKey && !clearSavedApiKey ? (
            <div className="key-status-badge">
              <span className="pill pill-success">已配置</span>
              <span className="mono masked-key">{settings.deepseek.apiKeyMasked}</span>
            </div>
          ) : (
            <span className="pill pill-neutral">未配置</span>
          )}
        </div>

        <div className="field">
          <label htmlFor="deepseek-api-key">DeepSeek API Key</label>
          <div className="input-with-action">
            <input
              id="deepseek-api-key"
              type="password"
              autoComplete="off"
              className="input mono"
              value={apiKeyInput}
              onChange={(e) => {
                setApiKeyInput(e.target.value);
                if (e.target.value.trim()) {
                  setClearSavedApiKey(false);
                }
              }}
              placeholder={
                settings?.deepseek.hasApiKey && !clearSavedApiKey
                  ? '已保存密钥（留空保持不变，输入新密钥可覆盖）'
                  : '请输入 sk- 开头的 DeepSeek API Key'
              }
            />
            <button
              type="button"
              className="btn btn-secondary"
              onClick={() => void handleTestDeepSeek()}
              disabled={testingDeepSeek}
            >
              <Sparkles size={15} />
              {testingDeepSeek ? '测试中…' : '测试连通性'}
            </button>
            {settings?.deepseek.hasApiKey && !clearSavedApiKey && (
              <button
                type="button"
                className="btn btn-ghost btn-danger-text"
                onClick={() => {
                  setApiKeyInput('');
                  setClearSavedApiKey(true);
                }}
              >
                <Trash2 size={15} />
                清除
              </button>
            )}
          </div>
          {clearSavedApiKey && (
            <div className="field-hint field-hint-warn">
              点击下方「保存设置」后将清除已保存的 DeepSeek API Key。
            </div>
          )}
        </div>

        {testResult && (
          <div
            className={`inline-feedback ${testResult.ok ? 'inline-feedback-success' : 'inline-feedback-error'}`}
            role="status"
          >
            {testResult.ok ? <CheckCircle2 size={16} /> : <AlertCircle size={16} />}
            <span>
              {testResult.message}
              {testResult.ok && `（耗时 ${testResult.latencyMs} ms）`}
            </span>
          </div>
        )}

        <div className="advanced-section">
          <button
            type="button"
            className="advanced-toggle"
            aria-expanded={advancedOpen}
            onClick={() => setAdvancedOpen((prev) => !prev)}
          >
            {advancedOpen ? <ChevronDown size={16} /> : <ChevronRight size={16} />}
            <span>高级选项（Base URL 与模型名称）</span>
          </button>

          {advancedOpen && (
            <div className="advanced-body field-grid two-cols">
              <div className="field">
                <label htmlFor="deepseek-base-url">DeepSeek Base URL</label>
                <input
                  id="deepseek-base-url"
                  type="text"
                  className="input mono"
                  value={baseUrl}
                  onChange={(e) => setBaseUrl(e.target.value)}
                  placeholder={DEFAULT_DEEPSEEK_BASE_URL}
                />
                <div className="field-hint">默认 {DEFAULT_DEEPSEEK_BASE_URL}，兼容 /v1 中转地址</div>
              </div>
              <div className="field">
                <label htmlFor="deepseek-model">模型名称</label>
                <input
                  id="deepseek-model"
                  type="text"
                  className="input mono"
                  value={model}
                  onChange={(e) => setModel(e.target.value)}
                  placeholder={DEFAULT_DEEPSEEK_MODEL}
                />
                <div className="field-hint">默认 {DEFAULT_DEEPSEEK_MODEL}（翻译请求自动关闭思考模式）</div>
              </div>
            </div>
          )}
        </div>
      </section>

      <div className="save-bar">
        <div className="save-bar-status">
          {saveFeedback && (
            <div
              className={`inline-feedback ${
                saveFeedback.type === 'success' ? 'inline-feedback-success' : 'inline-feedback-error'
              }`}
              role="status"
            >
              {saveFeedback.type === 'success' ? (
                <CheckCircle2 size={16} />
              ) : (
                <AlertCircle size={16} />
              )}
              <span>{saveFeedback.text}</span>
            </div>
          )}
        </div>
        <button type="submit" className="btn btn-primary" disabled={saving}>
          <Save size={15} />
          {saving ? '保存中…' : '保存设置'}
        </button>
      </div>
    </form>
  );
}
