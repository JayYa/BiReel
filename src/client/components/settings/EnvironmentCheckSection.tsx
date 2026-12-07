import { Button } from '@ui-sdk/react/button';
import { Field, FieldLabel } from '@ui-sdk/react/field';
import { Input } from '@ui-sdk/react/input';
import { toast } from '@ui-sdk/react/toast';
import { AlertCircle, CheckCircle2, Copy, RefreshCw, Terminal } from 'lucide-react';
import { useRef } from 'react';
import type { ToolCheck, EnvironmentCheckResult } from '../../../shared/types.js';
import { outdatedVersionsText } from '../../../shared/toolVersionBaseline.js';

const BINARY_PATH_EXAMPLES: Record<EnvironmentCheckResult['platform'], { ytDlp: string; ffmpeg: string }> = {
  win32: { ytDlp: 'C:\\Tools\\yt-dlp.exe', ffmpeg: 'C:\\Tools\\ffmpeg.exe' },
  darwin: { ytDlp: '/opt/homebrew/bin/yt-dlp', ffmpeg: '/opt/homebrew/bin/ffmpeg' },
  linux: { ytDlp: '/usr/local/bin/yt-dlp', ffmpeg: '/usr/bin/ffmpeg' },
};

function binaryPathPlaceholder(example: string | undefined): string {
  return example ? `留空则自动从系统 PATH 检测，例如 ${example}` : '留空则自动从系统 PATH 检测';
}

function selectElementText(element: HTMLElement | null) {
  const selection = window.getSelection();
  if (!element || !selection) return;
  const range = document.createRange();
  range.selectNodeContents(element);
  selection.removeAllRanges();
  selection.addRange(range);
}

async function writeToClipboard(command: string): Promise<boolean> {
  if (!navigator.clipboard) return false;
  try {
    await navigator.clipboard.writeText(command);
    return true;
  } catch {
    return false;
  }
}

function InstallCommandBox({ command }: { command: string }) {
  const codeRef = useRef<HTMLElement | null>(null);

  const handleCopy = async () => {
    if (await writeToClipboard(command)) {
      toast.success('已复制');
    } else {
      selectElementText(codeRef.current);
      toast.error('复制失败');
    }
  };

  return (
    <div className="row">
      <code ref={codeRef}>{command}</code>
      <Button onClick={handleCopy}>
        <Copy />
        复制命令
      </Button>
    </div>
  );
}

function BinaryStatusRow({ name, data }: { name: string; data: ToolCheck | undefined }) {
  return (
    <section aria-label={name}>
      <p>
        <span>{name}</span>{' '}
        {data ? (
          data.available ? (
            data.outdated ? (
              <span>
                <AlertCircle />
                可更新
              </span>
            ) : (
              <span>
                <CheckCircle2 />
                已就绪
              </span>
            )
          ) : (
            <span>
              <AlertCircle />
              未检测到
            </span>
          )
        ) : (
          <span>检测中…</span>
        )}{' '}
        {data?.version && <span>{data.version}</span>}
      </p>

      {data?.available && <p>路径：{data.resolvedPath}</p>}

      {data && !data.available && (
        <div className="stack-tight">
          <p>{data.installHint}</p>
          {data.installCommand && <InstallCommandBox command={data.installCommand} />}
        </div>
      )}

      {data?.available && data.outdated && <UpgradeGuidance data={data} />}
    </section>
  );
}

function UpgradeGuidance({ data }: { data: ToolCheck }) {
  const versions = outdatedVersionsText(data.version, data.versionBaseline);
  return (
    <div className="stack-tight">
      <p>
        {versions}。{data.upgradeCommand ? '在终端运行以下命令升级：' : `可${data.upgradeInstruction}。`}
      </p>
      {data.upgradeCommand && <InstallCommandBox command={data.upgradeCommand} />}
      <p>{data.upgradeNote}</p>
    </div>
  );
}

export interface EnvironmentCheckSectionProps {
  environmentCheck: EnvironmentCheckResult | null;
  onRecheckEnvironmentCheckUncached: () => Promise<void>;
  ytDlpPath: string;
  onYtDlpPathChange: (value: string) => void;
  ffmpegPath: string;
  onFfmpegPathChange: (value: string) => void;
}

export function EnvironmentCheckSection({
  environmentCheck,
  onRecheckEnvironmentCheckUncached,
  ytDlpPath,
  onYtDlpPathChange,
  ffmpegPath,
  onFfmpegPathChange,
}: EnvironmentCheckSectionProps) {
  const pathExamples = environmentCheck ? BINARY_PATH_EXAMPLES[environmentCheck.platform] : undefined;

  return (
    <section>
      <h2>
        <Terminal />
        环境体检
      </h2>
      <p>检测本机 yt-dlp 与 ffmpeg 可用状态；如未加入 PATH，可在下方填写自定义可执行文件路径</p>
      <Button onClick={onRecheckEnvironmentCheckUncached}>
        <RefreshCw />
        重新检测
      </Button>

      <BinaryStatusRow name="yt-dlp" data={environmentCheck?.ytDlp} />
      <BinaryStatusRow name="ffmpeg" data={environmentCheck?.ffmpeg} />

      <Field>
        <FieldLabel>自定义 yt-dlp 路径（可选）</FieldLabel>
        <Input
          value={ytDlpPath}
          onValueChange={(value) => onYtDlpPathChange(value)}
          placeholder={binaryPathPlaceholder(pathExamples?.ytDlp)}
        />
      </Field>
      <Field>
        <FieldLabel>自定义 ffmpeg 路径（可选）</FieldLabel>
        <Input
          value={ffmpegPath}
          onValueChange={(value) => onFfmpegPathChange(value)}
          placeholder={binaryPathPlaceholder(pathExamples?.ffmpeg)}
        />
      </Field>
    </section>
  );
}
