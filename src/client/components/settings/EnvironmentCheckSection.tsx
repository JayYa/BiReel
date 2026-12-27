import { Collapsible, CollapsiblePanel, CollapsibleTrigger } from '@ui-sdk/react/collapsible';
import { Button } from '@ui-sdk/react/button';
import { Field, FieldLabel } from '@ui-sdk/react/field';
import { Input } from '@ui-sdk/react/input';
import { toast } from '@ui-sdk/react/toast';
import { AlertCircle, ArrowUpCircle, CheckCircle2, ChevronDown, Copy, RefreshCw, Square } from 'lucide-react';
import { type MouseEvent, useRef } from 'react';
import type { ManagedBinaryName, ToolCheck, ToolUpdateSnapshot } from '../../../shared/types.js';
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

const UPDATE_STATUS_TEXT: Record<ToolUpdateSnapshot['status'], string> = {
  running: '正在更新…',
  succeeded: '更新已完成',
  failed: '更新失败',
  cancelled: '已取消更新',
};

function ToolUpdatePanel({
  update,
  onCancelUpdate,
}: {
  update: ToolUpdateSnapshot;
  onCancelUpdate: () => Promise<void>;
}) {
  return (
    <div className="stack-tight">
      <div className="row">
        <p>
          {update.status === 'succeeded' && <CheckCircle2 aria-hidden="true" />} {UPDATE_STATUS_TEXT[update.status]}
          {update.errorMessage ? `：${update.errorMessage}` : ''}
        </p>
        {update.status === 'running' && (
          <Button onClick={onCancelUpdate}>
            <ButtonIcon icon={Square} />
            取消更新
          </Button>
        )}
      </div>
      {update.output && (
        <Collapsible
          key={`${update.id}:${update.status === 'failed' ? 'failed' : 'other'}`}
          defaultOpen={update.status === 'failed'}
        >
          <CollapsibleTrigger>
            查看更新输出
            <ChevronDown aria-hidden="true" />
          </CollapsibleTrigger>
          <CollapsiblePanel>
            <pre className="tool-update-output">{update.output}</pre>
          </CollapsiblePanel>
        </Collapsible>
      )}
    </div>
  );
}

function BinaryStatusRow({
  name,
  data,
  toolUpdate,
  anyUpdateRunning,
  onStartUpdate,
  onCancelUpdate,
}: {
  name: ManagedBinaryName;
  data: ToolCheck | undefined;
  toolUpdate: ToolUpdateSnapshot | null;
  anyUpdateRunning: boolean;
  onStartUpdate: () => Promise<void>;
  onCancelUpdate: () => Promise<void>;
}) {
  const ownUpdate = toolUpdate?.tool === name ? toolUpdate : null;
  return (
    <section aria-label={name}>
      {data?.available ? (
        <Collapsible>
          <CollapsibleTrigger>
            {name} <span className="muted">{data.version}</span>
            {data.installSource && data.installSource.kind !== 'unknown' && (
              <span className="muted">· {data.installSource.label}</span>
            )}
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

      {data?.available && data.outdated && (
        <UpgradeGuidance
          name={name}
          data={data}
          ownUpdate={ownUpdate}
          anyUpdateRunning={anyUpdateRunning}
          onStartUpdate={onStartUpdate}
        />
      )}

      {ownUpdate && <ToolUpdatePanel update={ownUpdate} onCancelUpdate={onCancelUpdate} />}
    </section>
  );
}

function upgradeLeadText(data: ToolCheck): string {
  if (data.canAutoUpdate) return '可直接点击下方按钮更新，或在终端运行以下命令：';
  if (data.upgradeCommand) return data.installSource?.kind === 'unknown' ? '' : '在终端运行以下命令升级：';
  return data.upgradeInstruction ? `可${data.upgradeInstruction}。` : '';
}

function UpgradeGuidance({
  name,
  data,
  ownUpdate,
  anyUpdateRunning,
  onStartUpdate,
}: {
  name: ManagedBinaryName;
  data: ToolCheck;
  ownUpdate: ToolUpdateSnapshot | null;
  anyUpdateRunning: boolean;
  onStartUpdate: () => Promise<void>;
}) {
  const versions = outdatedVersionsText(data.version, data.versionBaseline);
  const isThisRunning = ownUpdate?.status === 'running';
  const sourceLabel =
    data.installSource && data.installSource.kind !== 'unknown' ? `（安装方式：${data.installSource.label}）` : '';

  return (
    <div className="stack-tight">
      <p>
        {versions}
        {sourceLabel}。{upgradeLeadText(data)}
      </p>
      {data.canAutoUpdate && !isThisRunning && (
        <div className="row">
          <Button onClick={onStartUpdate} disabled={anyUpdateRunning}>
            <ButtonIcon icon={ArrowUpCircle} />
            立即更新 {name}
          </Button>
        </div>
      )}
      {data.upgradeCommand && <InstallCommandBox command={data.upgradeCommand} />}
      {data.upgradeNote && <p>{data.upgradeNote}</p>}
    </div>
  );
}

export function EnvironmentCheckSection() {
  const store = useAppStore();
  const draft = store.settingsDraft;
  const { environmentCheck, environmentCheckError, settingsDraft, toolUpdate, toolUpdateError } = useAppStoreSnapshot();
  const { ytDlpPath, ffmpegPath } = settingsDraft;
  const anyUpdateRunning = toolUpdate?.status === 'running';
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

      {toolUpdateError && (
        <p role="alert" className="field-error">
          {toolUpdateError}
        </p>
      )}

      {(environmentCheck || environmentCheckError === null) && (
        <>
          <BinaryStatusRow
            name="yt-dlp"
            data={environmentCheck?.ytDlp}
            toolUpdate={toolUpdate}
            anyUpdateRunning={anyUpdateRunning}
            onStartUpdate={() => store.startToolUpdate('yt-dlp')}
            onCancelUpdate={() => store.cancelToolUpdate()}
          />
          <BinaryStatusRow
            name="ffmpeg"
            data={environmentCheck?.ffmpeg}
            toolUpdate={toolUpdate}
            anyUpdateRunning={anyUpdateRunning}
            onStartUpdate={() => store.startToolUpdate('ffmpeg')}
            onCancelUpdate={() => store.cancelToolUpdate()}
          />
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
