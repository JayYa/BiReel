import { AlertTriangle, CheckCircle2, type LucideIcon } from 'lucide-react';
import { Button } from '@ui-sdk/react/button';
import { HoverCard, HoverCardContent, HoverCardTrigger } from '@ui-sdk/react/hover-card';
import { type ReactNode, useId } from 'react';
import type { BinaryHealth, HealthResponse, HealthStatus, PublicSettings } from '../../shared/types.js';
import { describeCookieSource } from './settings/cookieSource.js';

const BADGE_BY_STATUS: Record<HealthStatus, { label: string; Icon: LucideIcon }> = {
  ready: { label: '环境就绪', Icon: CheckCircle2 },
  translation_unconfigured: { label: '翻译未配置', Icon: AlertTriangle },
  missing_dependencies: { label: '环境待配置', Icon: AlertTriangle },
};

export interface EnvironmentCheckBadgeProps {
  health: HealthResponse;
  settings: PublicSettings | null;
  onOpenSettings: () => void;
}

export function EnvironmentCheckBadge({ health, settings, onOpenSettings }: EnvironmentCheckBadgeProps) {
  const { label, Icon } = BADGE_BY_STATUS[health.status];
  return (
    <HoverCard>
      <HoverCardTrigger render={<Button data-environment-check={health.status} onClick={onOpenSettings} />}>
        <Icon aria-hidden="true" />
        {label}
      </HoverCardTrigger>
      <HoverCardContent side="bottom" align="end" sideOffset={8}>
        <section aria-label="Environment Check 详情" className="environment-check-card">
          <h3>检测项</h3>
          <ul>
            <BinaryItem name="yt-dlp" binary={health.ytDlp} />
            <BinaryItem name="ffmpeg" binary={health.ffmpeg} />
            <CheckItem name="DeepSeek" ok={health.deepseek.configured}>
              {health.deepseek.configured ? health.deepseek.model : '仅影响非中文字幕翻译'}
            </CheckItem>
          </ul>
          <h3>其他检测</h3>
          <ul>
            <CheckItem name="文件夹选择器" ok={health.folderPicker.available}>
              {health.folderPicker.available ? health.folderPicker.tool : '不可用'}
            </CheckItem>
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

function BinaryItem({ name, binary }: { name: string; binary: BinaryHealth }) {
  return (
    <CheckItem name={name} ok={binary.available}>
      {binary.available ? (
        <>
          <span>{binary.version ?? '版本未知'}</span>
          <code>{binary.resolvedPath}</code>
        </>
      ) : (
        '前往设置查看安装方法'
      )}
    </CheckItem>
  );
}

function CheckItem({ name, ok, children }: { name: string; ok: boolean; children: ReactNode }) {
  return (
    <ConfigItem
      name={name}
      mark={
        <span role="img" aria-label={ok ? '通过' : '未通过'}>
          {ok ? '✓' : '✗'}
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
