import { AlertCircle, AlertTriangle, CheckCircle2, type LucideIcon } from 'lucide-react';
import { Button } from '@ui-sdk/react/button';
import { HoverCard, HoverCardContent, HoverCardTrigger } from '@ui-sdk/react/hover-card';
import { type ReactNode, useId } from 'react';
import type {
  ToolCheck,
  FolderPickerAvailability,
  EnvironmentCheckResult,
  EnvironmentCheckStatus,
  PublicSettings,
} from '../../shared/types.js';
import { describeCookieSource } from './settings/cookieSource.js';
import { versionBaselineLabel } from '../../shared/toolVersionBaseline.js';

const BADGE_BY_STATUS: Record<EnvironmentCheckStatus, { label: string; Icon: LucideIcon }> = {
  ready: { label: '环境就绪', Icon: CheckCircle2 },
  translation_unconfigured: { label: '翻译未配置', Icon: AlertTriangle },
  tools_outdated: { label: '工具可更新', Icon: AlertCircle },
  tools_missing: { label: '环境待配置', Icon: AlertTriangle },
};

export interface EnvironmentCheckBadgeProps {
  environmentCheck: EnvironmentCheckResult;
  folderPicker: FolderPickerAvailability | null;
  settings: PublicSettings | null;
  onOpenSettings: () => void;
}

export function EnvironmentCheckBadge({
  environmentCheck,
  folderPicker,
  settings,
  onOpenSettings,
}: EnvironmentCheckBadgeProps) {
  const { label, Icon } = BADGE_BY_STATUS[environmentCheck.status];
  return (
    <HoverCard>
      <HoverCardTrigger render={<Button data-environment-check={environmentCheck.status} onClick={onOpenSettings} />}>
        <Icon aria-hidden="true" />
        {label}
      </HoverCardTrigger>
      <HoverCardContent side="bottom" align="end" sideOffset={8}>
        <section aria-label="环境检查详情" className="environment-check-card">
          <h3>检测项</h3>
          <ul>
            <BinaryItem name="yt-dlp" binary={environmentCheck.ytDlp} />
            <BinaryItem name="ffmpeg" binary={environmentCheck.ffmpeg} />
            <CheckItem name="DeepSeek" ok={environmentCheck.deepseek.configured}>
              {environmentCheck.deepseek.configured ? environmentCheck.deepseek.model : '仅影响非中文字幕翻译'}
            </CheckItem>
          </ul>
          <h3>其他检测</h3>
          <ul>
            {folderPicker ? (
              <CheckItem name="文件夹选择器" ok={folderPicker.available}>
                {folderPicker.available ? folderPicker.tool : '不可用'}
              </CheckItem>
            ) : (
              <ConfigItem name="文件夹选择器">检测中…</ConfigItem>
            )}
          </ul>
          <h3>当前配置</h3>
          <ul>
            <ConfigItem name="默认下载路径">{settings?.defaultDownloadDir ?? '加载中…'}</ConfigItem>
            <ConfigItem name="Cookie Source">
              {settings ? describeCookieSource(settings.cookieSource) : '加载中…'}
            </ConfigItem>
          </ul>
        </section>
      </HoverCardContent>
    </HoverCard>
  );
}

function BinaryItem({ name, binary }: { name: string; binary: ToolCheck }) {
  const baseline = binary.outdated ? versionBaselineLabel(binary.versionBaseline) : null;
  return (
    <CheckItem name={name} ok={binary.available} outdated={binary.outdated}>
      {binary.available ? (
        <>
          <span>{binary.version ?? '版本未知'}</span>
          {baseline && <span>（{baseline}）</span>}
          <code>{binary.resolvedPath}</code>
        </>
      ) : (
        '前往设置查看安装方法'
      )}
    </CheckItem>
  );
}

const CHECK_MARKS = {
  passed: { label: '通过', symbol: '✓' },
  outdated: { label: '可更新', symbol: '!' },
  failed: { label: '未通过', symbol: '✗' },
} as const;

function CheckItem({
  name,
  ok,
  outdated = false,
  children,
}: {
  name: string;
  ok: boolean;
  outdated?: boolean;
  children: ReactNode;
}) {
  const mark = CHECK_MARKS[!ok ? 'failed' : outdated ? 'outdated' : 'passed'];
  return (
    <ConfigItem
      name={name}
      mark={
        <span role="img" aria-label={mark.label}>
          {mark.symbol}
        </span>
      }
    >
      {children}
    </ConfigItem>
  );
}

function ConfigItem({ name, mark, children }: { name: string; mark?: ReactNode; children: ReactNode }) {
  const nameId = useId();
  return (
    <li aria-labelledby={nameId}>
      {mark}
      <strong id={nameId}>{name}</strong>
      {children}
    </li>
  );
}
