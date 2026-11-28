import {
  AlertCircle,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Cookie,
  Copy,
  FileText,
  FolderOpen,
  KeyRound,
  RefreshCw,
  Save,
  ShieldCheck,
  Sparkles,
  Terminal,
  Trash2,
  Upload,
} from 'lucide-react';
import {
  useEffect,
  useRef,
  useState,
  type ChangeEvent,
  type DragEvent,
  type FormEvent,
} from 'react';
import {
  DEFAULT_DEEPSEEK_BASE_URL,
  DEFAULT_DEEPSEEK_MODEL,
  FOLDER_PICKER_UNAVAILABLE_MESSAGE,
  SUPPORTED_BROWSER_OPTIONS,
  type BinaryHealth,
  type CookiesTestResponse,
  type CookieSource,
  type DeepSeekTestResponse,
  type HealthResponse,
  type PublicSettings,
  type SupportedBrowser,
} from '../../shared/types.js';
import type { BiReelApiClient } from '../api.js';

async function readFileText(file: File): Promise<string> {
  if (typeof file.text === 'function') {
    return file.text();
  }
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(typeof reader.result === 'string' ? reader.result : '');
    reader.onerror = () => reject(new Error('读取本地文件失败'));
    reader.readAsText(file, 'utf-8');
  });
}

const BINARY_PATH_EXAMPLES: Record<HealthResponse['platform'], { ytDlp: string; ffmpeg: string }> = {
  win32: { ytDlp: 'C:\\Tools\\yt-dlp.exe', ffmpeg: 'C:\\Tools\\ffmpeg.exe' },
  darwin: { ytDlp: '/opt/homebrew/bin/yt-dlp', ffmpeg: '/opt/homebrew/bin/ffmpeg' },
  linux: { ytDlp: '/usr/local/bin/yt-dlp', ffmpeg: '/usr/bin/ffmpeg' },
};

function binaryPathPlaceholder(example: string | undefined): string {
  return example ? `留空则自动从系统 PATH 检测，例如 ${example}` : '留空则自动从系统 PATH 检测';
}

function getBrowserLabel(browser: SupportedBrowser): string {
  return SUPPORTED_BROWSER_OPTIONS.find((item) => item.value === browser)?.label ?? browser;
}

function formatUploadedAt(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) {
    return iso;
  }
  return date.toLocaleString('zh-CN', { hour12: false });
}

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
  copyStatuses: CopyStatuses;
  onCopyCommand: (command: string, commandElement: HTMLElement | null) => void;
}

type CopyStatus = 'copied' | 'failed';

type CopyStatuses = Partial<Record<string, CopyStatus>>;

interface InstallCommandBoxProps {
  command: string;
  status: CopyStatus | undefined;
  onCopy: (command: string, commandElement: HTMLElement | null) => void;
}

function selectElementText(element: HTMLElement | null) {
  const selection = window.getSelection();
  if (!element || !selection) return;
  const range = document.createRange();
  range.selectNodeContents(element);
  selection.removeAllRanges();
  selection.addRange(range);
}

const COPY_BUTTON_CONTENT = {
  idle: { Icon: Copy, label: '复制命令' },
  copied: { Icon: Check, label: '已复制' },
  failed: { Icon: AlertCircle, label: '复制失败' },
} as const;

function InstallCommandBox({ command, status, onCopy }: InstallCommandBoxProps) {
  const codeRef = useRef<HTMLElement | null>(null);
  const { Icon, label } = COPY_BUTTON_CONTENT[status ?? 'idle'];
  return (
    <div className="command-box">
      <code ref={codeRef} className="mono">{command}</code>
      <button
        type="button"
        className={`btn btn-xs btn-ghost${status === 'failed' ? ' copy-failed' : ''}`}
        onClick={() => onCopy(command, codeRef.current)}
      >
        <Icon size={13} />
        {label}
      </button>
    </div>
  );
}

function BinaryStatusRow({ name, data, copyStatuses, onCopyCommand }: BinaryRowProps) {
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
          {data.installCommand && (
            <InstallCommandBox
              command={data.installCommand}
              status={copyStatuses[data.installCommand]}
              onCopy={onCopyCommand}
            />
          )}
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
  const pathExamples = health ? BINARY_PATH_EXAMPLES[health.platform] : undefined;

  const [cookieMode, setCookieMode] = useState<CookieSource['mode']>('none');
  const [cookieBrowser, setCookieBrowser] = useState<SupportedBrowser>('edge');
  const [isDraggingCookies, setIsDraggingCookies] = useState(false);
  const [uploadingCookies, setUploadingCookies] = useState(false);
  const [clearingCookies, setClearingCookies] = useState(false);
  const [testingCookies, setTestingCookies] = useState(false);
  const [cookieUploadFeedback, setCookieUploadFeedback] = useState<{
    type: 'success' | 'error';
    text: string;
  } | null>(null);
  const [cookieTestResult, setCookieTestResult] = useState<CookiesTestResponse | null>(null);
  const cookiesFileInputRef = useRef<HTMLInputElement | null>(null);
  const [cookieModeTouched, setCookieModeTouched] = useState(false);
  const [prevSettings, setPrevSettings] = useState<PublicSettings | null>(null);

  const [pickingFolder, setPickingFolder] = useState(false);
  const [saving, setSaving] = useState(false);
  const [testingDeepSeek, setTestingDeepSeek] = useState(false);
  const [saveFeedback, setSaveFeedback] = useState<{ type: 'success' | 'error'; text: string } | null>(null);
  const [testResult, setTestResult] = useState<DeepSeekTestResponse | null>(null);
  const [copyStatuses, setCopyStatuses] = useState<CopyStatuses>({});
  const copyResetTimersRef = useRef(new Map<string, number>());
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    const timers = copyResetTimersRef.current;
    return () => {
      mountedRef.current = false;
      timers.forEach((timer) => window.clearTimeout(timer));
      timers.clear();
    };
  }, []);

  if (settings && settings !== prevSettings) {
    setPrevSettings(settings);
    setDefaultDownloadDir(settings.defaultDownloadDir);
    setBaseUrl(settings.deepseek.baseUrl || DEFAULT_DEEPSEEK_BASE_URL);
    setModel(settings.deepseek.model || DEFAULT_DEEPSEEK_MODEL);
    setYtDlpPath(settings.binaries.ytDlpPath);
    setFfmpegPath(settings.binaries.ffmpegPath);
    if (!cookieModeTouched) {
      setCookieMode(settings.cookieSource.mode);
      if (settings.cookieSource.mode === 'browser') {
        setCookieBrowser(settings.cookieSource.browser);
      }
    }
    setApiKeyInput('');
    setClearSavedApiKey(false);
  }

  const buildSelectedCookieSource = (): CookieSource => {
    if (cookieMode === 'browser') {
      return { mode: 'browser', browser: cookieBrowser };
    }
    if (cookieMode === 'file') {
      if (settings?.cookieSource.mode === 'file') {
        return settings.cookieSource;
      }
      return { mode: 'file', fileName: 'cookies.txt', uploadedAt: '' };
    }
    return { mode: 'none' };
  };

  const handleUploadCookieFile = async (file: File) => {
    setUploadingCookies(true);
    setCookieUploadFeedback(null);
    setCookieTestResult(null);
    try {
      const content = await readFileText(file);
      const updated = await api.uploadCookies({
        fileName: file.name || 'cookies.txt',
        content,
      });
      setCookieModeTouched(false);
      onSettingsSaved(updated);
      setCookieMode('file');
      const savedName =
        updated.cookieSource.mode === 'file' ? updated.cookieSource.fileName : file.name;
      setCookieUploadFeedback({
        type: 'success',
        text: `已托管保存 ${savedName} 并切换为文件模式，重启服务后将自动保留。`,
      });
    } catch (err) {
      setCookieUploadFeedback({
        type: 'error',
        text: err instanceof Error ? err.message : '上传 cookies.txt 失败',
      });
    } finally {
      setUploadingCookies(false);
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

  const handleClearCookies = async () => {
    setClearingCookies(true);
    setCookieUploadFeedback(null);
    setCookieTestResult(null);
    try {
      const updated = await api.clearCookies();
      setCookieModeTouched(false);
      onSettingsSaved(updated);
      setCookieMode(updated.cookieSource.mode);
      setCookieUploadFeedback({
        type: 'success',
        text: '已清除托管的 cookies.txt，并切回「不使用」模式。',
      });
    } catch (err) {
      setCookieUploadFeedback({
        type: 'error',
        text: err instanceof Error ? err.message : '清除 cookies.txt 失败',
      });
    } finally {
      setClearingCookies(false);
    }
  };

  const handleTestCookies = async () => {
    setTestingCookies(true);
    setCookieTestResult(null);
    try {
      const result = await api.testCookies({
        cookieSource: buildSelectedCookieSource(),
        ...(ytDlpPath.trim() ? { ytDlpPath: ytDlpPath.trim() } : {}),
      });
      setCookieTestResult(result);
    } catch (err) {
      setCookieTestResult({
        ok: false,
        mode: cookieMode,
        message: err instanceof Error ? err.message : 'Cookies 有效性检测失败',
        latencyMs: 0,
      });
    } finally {
      setTestingCookies(false);
    }
  };

  const writeToClipboard = async (command: string): Promise<CopyStatus> => {
    if (!navigator.clipboard) return 'failed';
    try {
      await navigator.clipboard.writeText(command);
      return 'copied';
    } catch {
      return 'failed';
    }
  };

  const handleCopyCommand = async (command: string, commandElement: HTMLElement | null) => {
    const status = await writeToClipboard(command);
    if (!mountedRef.current) return;
    if (status === 'failed') selectElementText(commandElement);
    setCopyStatuses((prev) => ({ ...prev, [command]: status }));
    const timers = copyResetTimersRef.current;
    window.clearTimeout(timers.get(command));
    timers.set(
      command,
      window.setTimeout(() => {
        timers.delete(command);
        setCopyStatuses((prev) => {
          const { [command]: _cleared, ...rest } = prev;
          return rest;
        });
      }, 2000),
    );
  };

  const copyCommand = (command: string, commandElement: HTMLElement | null) =>
    void handleCopyCommand(command, commandElement);

  const folderPickerUnavailable = health?.folderPicker?.available === false;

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
    setSaveFeedback(null);

    if (cookieMode === 'file' && settings?.cookieSource.mode !== 'file') {
      setSaveFeedback({
        type: 'error',
        text: '请先拖拽或选择上传 cookies.txt 文件，再保存设置。',
      });
      return;
    }

    setSaving(true);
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
        cookieSource: buildSelectedCookieSource(),
      });
      setCookieModeTouched(false);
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
            copyStatuses={copyStatuses}
            onCopyCommand={copyCommand}
          />
          <BinaryStatusRow
            name="ffmpeg"
            data={health?.ffmpeg}
            copyStatuses={copyStatuses}
            onCopyCommand={copyCommand}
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
              placeholder={binaryPathPlaceholder(pathExamples?.ytDlp)}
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
              placeholder={binaryPathPlaceholder(pathExamples?.ffmpeg)}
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

      <section className="card">
        <div className="card-header">
          <div>
            <h2 className="card-title">
              <Cookie size={17} />
              YouTube Cookie Source
            </h2>
            <p className="card-subtitle">
              用于应对 YouTube 登录校验或人机风控；配置后将自动应用于所有解析与下载任务，无需手填本地路径
            </p>
          </div>
          <div className="cookie-header-actions">
            {settings?.cookieSource.mode === 'browser' ? (
              <span className="pill pill-success">
                浏览器：{getBrowserLabel(settings.cookieSource.browser)}
              </span>
            ) : settings?.cookieSource.mode === 'file' ? (
              <span className="pill pill-success">已上传 cookies.txt</span>
            ) : (
              <span className="pill pill-neutral">未使用</span>
            )}
            <button
              type="button"
              className="btn btn-secondary"
              onClick={() => void handleTestCookies()}
              disabled={testingCookies || uploadingCookies || clearingCookies}
            >
              <ShieldCheck size={15} />
              {testingCookies ? '检测中…' : '检测 Cookies'}
            </button>
          </div>
        </div>

        <div className="cookie-mode-grid" role="radiogroup" aria-label="YouTube Cookie Source 模式">
          <label
            className={`cookie-mode-option ${cookieMode === 'none' ? 'cookie-mode-option-active' : ''}`}
          >
            <input
              type="radio"
              name="cookie-source-mode"
              value="none"
              checked={cookieMode === 'none'}
              onChange={() => {
                setCookieModeTouched(true);
                setCookieMode('none');
                setCookieTestResult(null);
              }}
            />
            <div>
              <div className="cookie-mode-title">不使用</div>
              <div className="cookie-mode-desc">默认匿名访问，不向 yt-dlp 传递额外 Cookies 参数</div>
            </div>
          </label>

          <label
            className={`cookie-mode-option ${cookieMode === 'browser' ? 'cookie-mode-option-active' : ''}`}
          >
            <input
              type="radio"
              name="cookie-source-mode"
              value="browser"
              checked={cookieMode === 'browser'}
              onChange={() => {
                setCookieModeTouched(true);
                setCookieMode('browser');
                setCookieTestResult(null);
              }}
            />
            <div>
              <div className="cookie-mode-title">从本机浏览器读取</div>
              <div className="cookie-mode-desc">下拉选择已登录 YouTube 的浏览器自动读取登录态</div>
            </div>
          </label>

          <label
            className={`cookie-mode-option ${cookieMode === 'file' ? 'cookie-mode-option-active' : ''}`}
          >
            <input
              type="radio"
              name="cookie-source-mode"
              value="file"
              checked={cookieMode === 'file'}
              onChange={() => {
                setCookieModeTouched(true);
                setCookieMode('file');
                setCookieTestResult(null);
              }}
            />
            <div>
              <div className="cookie-mode-title">上传 cookies.txt</div>
              <div className="cookie-mode-desc">拖拽或点击上传导出的 Netscape 格式文件，由本机安全托管</div>
            </div>
          </label>
        </div>

        {cookieMode === 'browser' && (
          <div className="cookie-panel">
            <div className="field">
              <label htmlFor="cookie-browser-select">选择浏览器</label>
              <select
                id="cookie-browser-select"
                className="input"
                value={cookieBrowser}
                onChange={(e) => {
                  setCookieModeTouched(true);
                  setCookieBrowser(e.target.value as SupportedBrowser);
                  setCookieTestResult(null);
                }}
              >
                {SUPPORTED_BROWSER_OPTIONS.map((option) => (
                  <option key={option.value} value={option.value}>
                    {option.label}
                  </option>
                ))}
              </select>
              <div className="field-hint">
                提示：Windows 下新版 Edge / Chrome 在运行中或启用 App-Bound Encryption 时可能拒绝读取，若检测失败可直接切换为「上传 cookies.txt」模式。
              </div>
            </div>
          </div>
        )}

        {cookieMode === 'file' && (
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
                    onClick={() => void handleClearCookies()}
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
        )}

        {cookieUploadFeedback && (
          <div
            className={`inline-feedback ${
              cookieUploadFeedback.type === 'success'
                ? 'inline-feedback-success'
                : 'inline-feedback-error'
            }`}
            role="status"
          >
            {cookieUploadFeedback.type === 'success' ? (
              <CheckCircle2 size={16} />
            ) : (
              <AlertCircle size={16} />
            )}
            <span>{cookieUploadFeedback.text}</span>
          </div>
        )}

        {cookieTestResult && (
          <div
            className={`cookie-feedback-block ${
              cookieTestResult.ok ? 'inline-feedback-success' : 'inline-feedback-error'
            }`}
            role="status"
          >
            <div className="cookie-feedback-main">
              {cookieTestResult.ok ? (
                <CheckCircle2 size={16} className="cookie-feedback-icon" />
              ) : (
                <AlertCircle size={16} className="cookie-feedback-icon" />
              )}
              <div className="cookie-feedback-body">
                <div className="cookie-feedback-title">
                  {cookieTestResult.message}
                  {cookieTestResult.ok && `（耗时 ${cookieTestResult.latencyMs} ms）`}
                </div>
                {cookieTestResult.hint && (
                  <div className="cookie-feedback-hint">{cookieTestResult.hint}</div>
                )}
                {!cookieTestResult.ok &&
                  (cookieTestResult.errorKind === 'browser_locked_or_encrypted' ||
                    cookieTestResult.errorKind === 'browser_not_found') && (
                    <div className="cookie-feedback-action">
                      <button
                        type="button"
                        className="btn btn-secondary btn-xs"
                        onClick={() => {
                          setCookieModeTouched(true);
                          setCookieMode('file');
                          setCookieTestResult(null);
                        }}
                      >
                        <Upload size={13} />
                        切换到上传 cookies.txt 模式
                      </button>
                    </div>
                  )}
                {cookieTestResult.detail && (
                  <div className="cookie-feedback-detail mono">{cookieTestResult.detail}</div>
                )}
              </div>
            </div>
          </div>
        )}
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
