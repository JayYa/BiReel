import { AlertCircle, Check, CheckCircle2, Copy, RefreshCw, Terminal } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import type { BinaryHealth, HealthResponse } from '../../../shared/types.js';

const BINARY_PATH_EXAMPLES: Record<HealthResponse['platform'], { ytDlp: string; ffmpeg: string }> = {
  win32: { ytDlp: 'C:\\Tools\\yt-dlp.exe', ffmpeg: 'C:\\Tools\\ffmpeg.exe' },
  darwin: { ytDlp: '/opt/homebrew/bin/yt-dlp', ffmpeg: '/opt/homebrew/bin/ffmpeg' },
  linux: { ytDlp: '/usr/local/bin/yt-dlp', ffmpeg: '/usr/bin/ffmpeg' },
};

function binaryPathPlaceholder(example: string | undefined): string {
  return example ? `留空则自动从系统 PATH 检测，例如 ${example}` : '留空则自动从系统 PATH 检测';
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

export interface EnvironmentCheckSectionProps {
  health: HealthResponse | null;
  healthLoading: boolean;
  onRefreshHealth: () => Promise<void>;
  ytDlpPath: string;
  onYtDlpPathChange: (value: string) => void;
  ffmpegPath: string;
  onFfmpegPathChange: (value: string) => void;
}

export function EnvironmentCheckSection({
  health,
  healthLoading,
  onRefreshHealth,
  ytDlpPath,
  onYtDlpPathChange,
  ffmpegPath,
  onFfmpegPathChange,
}: EnvironmentCheckSectionProps) {
  const pathExamples = health ? BINARY_PATH_EXAMPLES[health.platform] : undefined;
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

  return (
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
            onChange={(e) => onYtDlpPathChange(e.target.value)}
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
            onChange={(e) => onFfmpegPathChange(e.target.value)}
            placeholder={binaryPathPlaceholder(pathExamples?.ffmpeg)}
          />
        </div>
      </div>
    </section>
  );
}
