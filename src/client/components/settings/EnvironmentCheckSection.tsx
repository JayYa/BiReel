import { Collapsible, CollapsiblePanel, CollapsibleTrigger } from '@ui-sdk/react/collapsible';
import { Button } from '@ui-sdk/react/button';
import { Field, FieldLabel } from '@ui-sdk/react/field';
import { Input } from '@ui-sdk/react/input';
import { toast } from '@ui-sdk/react/toast';
import { AlertCircle, ChevronDown, Copy, RefreshCw } from 'lucide-react';
import { type MouseEvent, useRef } from 'react';
import type { ToolCheck } from '../../../shared/types.js';
import { outdatedVersionsText } from '../../../shared/toolVersionBaseline.js';
import { useAppStore, useAppStoreSnapshot } from '../../appStore/index.js';
import { ButtonIcon } from '../ButtonIcon.js';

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
      {data?.available ? (
        <Collapsible>
          <CollapsibleTrigger>
            {name} <span className="muted">{data.version}</span>
            {data.outdated && (
              <span>
                <AlertCircle />
                可更新
              </span>
            )}
            <ChevronDown aria-hidden="true" />
          </CollapsibleTrigger>
          <CollapsiblePanel className="muted">{data.resolvedPath}</CollapsiblePanel>
        </Collapsible>
      ) : (
        <p>
          {name}{' '}
          {data ? (
            <span>
              <AlertCircle />
              未检测到
            </span>
          ) : (
            '检测中…'
          )}
        </p>
      )}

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
  const handleRecheck = async ({ currentTarget }: MouseEvent<HTMLElement>) => {
    const outcome = await store.recheckEnvironmentCheckUncached();
    if (currentTarget.isConnected && outcome === 'applied') toast.success('已重新检测');
  };

  return (
    <div className="check-content">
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
        <FieldLabel>yt-dlp 路径</FieldLabel>
        <Input value={ytDlpPath} onValueChange={draft.setYtDlpPath} placeholder="留空自动检测" />
      </Field>
      <Field>
        <FieldLabel>ffmpeg 路径</FieldLabel>
        <Input value={ffmpegPath} onValueChange={draft.setFfmpegPath} placeholder="留空自动检测" />
      </Field>
    </div>
  );
}
