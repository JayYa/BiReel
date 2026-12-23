import { Button } from '@ui-sdk/react/button';
import { Field, FieldLabel } from '@ui-sdk/react/field';
import { Input } from '@ui-sdk/react/input';
import { toast } from '@ui-sdk/react/toast';
import { AlertCircle, CheckCircle2, Copy, RefreshCw } from 'lucide-react';
import { type MouseEvent, useRef } from 'react';
import type { ToolCheck, EnvironmentCheckResult } from '../../../shared/types.js';
import { outdatedVersionsText } from '../../../shared/toolVersionBaseline.js';
import { useAppStore, useAppStoreSnapshot } from '../../appStore/index.js';
import { ButtonIcon } from '../ButtonIcon.js';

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
        <ButtonIcon icon={Copy} />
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

export function EnvironmentCheckSection() {
  const store = useAppStore();
  const draft = store.settingsDraft;
  const { environmentCheck, environmentCheckError, settingsDraft } = useAppStoreSnapshot();
  const { ytDlpPath, ffmpegPath } = settingsDraft;
  const pathExamples = environmentCheck ? BINARY_PATH_EXAMPLES[environmentCheck.platform] : undefined;
  const handleRecheck = async ({ currentTarget }: MouseEvent<HTMLElement>) => {
    const outcome = await store.recheckEnvironmentCheckUncached();
    if (currentTarget.isConnected && outcome === 'applied') toast.success('已重新检测');
  };

  return (
    <div className="check-content">
      <p className="muted">如果 yt-dlp 或 ffmpeg 没有加入 PATH，可以在下面填写可执行文件的路径。</p>
      <Button onClick={handleRecheck} pendingAnnouncement="检测中">
        <ButtonIcon icon={RefreshCw} />
        重新检测
      </Button>

      {(environmentCheck || environmentCheckError === null) && (
        <>
          <BinaryStatusRow name="yt-dlp" data={environmentCheck?.ytDlp} />
          <BinaryStatusRow name="ffmpeg" data={environmentCheck?.ffmpeg} />
          {environmentCheck?.ffmpeg.available && !environmentCheck.ffmpeg.assFilter && (
            <p>如需烧录字幕，请安装支持 ass 滤镜（libass）的 ffmpeg。下载、翻译和无字幕导出不受影响。</p>
          )}
        </>
      )}

      <Field>
        <FieldLabel>自定义 yt-dlp 路径（可选）</FieldLabel>
        <Input
          value={ytDlpPath}
          onValueChange={draft.setYtDlpPath}
          placeholder={binaryPathPlaceholder(pathExamples?.ytDlp)}
        />
      </Field>
      <Field>
        <FieldLabel>自定义 ffmpeg 路径（可选）</FieldLabel>
        <Input
          value={ffmpegPath}
          onValueChange={draft.setFfmpegPath}
          placeholder={binaryPathPlaceholder(pathExamples?.ffmpeg)}
        />
      </Field>
    </div>
  );
}
