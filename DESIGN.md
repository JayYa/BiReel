---
name: BiReel
description: 粘贴一个 YouTube 链接，得到一份可离线播放、带双语字幕的视频
colors:
  subtitle-amber: 'oklch(0.56 0.145 65)'
  subtitle-yellow: 'oklch(0.82 0.15 80)'
  amber-ink: 'oklch(0.2 0.03 60)'
  amber-wash: 'oklch(0.88 0.07 80)'
  amber-wash-night: 'oklch(0.38 0.07 70)'
  selection-wash: 'oklch(0.9 0.08 85)'
  selection-wash-night: 'oklch(0.45 0.1 70)'
  warm-paper: 'oklch(0.99 0.004 80)'
  warm-ink: 'oklch(0.17 0.01 70)'
  paper-shade: 'oklch(0.96 0.008 80)'
  paper-muted-text: 'oklch(0.5 0.015 70)'
  paper-border: 'oklch(0.91 0.01 80)'
  paper-input-border: 'oklch(0.62 0.015 70)'
  night: 'oklch(0.16 0.006 70)'
  night-text: 'oklch(0.96 0.008 85)'
  night-shade: 'oklch(0.22 0.008 70)'
  night-muted-text: 'oklch(0.72 0.015 80)'
  night-border: 'oklch(0.29 0.01 70)'
  night-input-border: 'oklch(0.52 0.012 70)'
  progress-ink: 'oklch(0.3 0.012 70)'
  progress-ink-night: 'oklch(0.86 0.01 85)'
  progress-track: 'oklch(0.88 0.01 80)'
  progress-track-night: 'oklch(0.34 0.01 70)'
  done-green: 'oklch(0.5 0.12 150)'
  done-green-night: 'oklch(0.78 0.14 150)'
  failure-red: 'oklch(0.552 0.224 25.5)'
  failure-red-night: 'oklch(0.712 0.181 22.8)'
typography:
  headline:
    fontFamily: 'ui-sans-serif, system-ui, -apple-system, Segoe UI, Roboto, PingFang SC, Hiragino Sans GB, Microsoft YaHei UI, Microsoft YaHei, Noto Sans CJK SC, Source Han Sans SC, sans-serif'
    fontSize: '1.375rem'
    fontWeight: 650
    lineHeight: 1.6
  title-lg:
    fontFamily: 'ui-sans-serif, system-ui, -apple-system, Segoe UI, Roboto, PingFang SC, Hiragino Sans GB, Microsoft YaHei UI, Microsoft YaHei, Noto Sans CJK SC, Source Han Sans SC, sans-serif'
    fontSize: '1.125rem'
    fontWeight: 650
    lineHeight: 1.4
  title:
    fontFamily: 'ui-sans-serif, system-ui, -apple-system, Segoe UI, Roboto, PingFang SC, Hiragino Sans GB, Microsoft YaHei UI, Microsoft YaHei, Noto Sans CJK SC, Source Han Sans SC, sans-serif'
    fontSize: '1.0625rem'
    fontWeight: 650
    lineHeight: 1.4
  title-sm:
    fontFamily: 'ui-sans-serif, system-ui, -apple-system, Segoe UI, Roboto, PingFang SC, Hiragino Sans GB, Microsoft YaHei UI, Microsoft YaHei, Noto Sans CJK SC, Source Han Sans SC, sans-serif'
    fontSize: '0.9375rem'
    fontWeight: 600
    lineHeight: 1.45
  wordmark:
    fontFamily: 'ui-sans-serif, system-ui, -apple-system, Segoe UI, Roboto, PingFang SC, Hiragino Sans GB, Microsoft YaHei UI, Microsoft YaHei, Noto Sans CJK SC, Source Han Sans SC, sans-serif'
    fontSize: '1rem'
    fontWeight: 700
    letterSpacing: '-0.01em'
  body:
    fontFamily: 'ui-sans-serif, system-ui, -apple-system, Segoe UI, Roboto, PingFang SC, Hiragino Sans GB, Microsoft YaHei UI, Microsoft YaHei, Noto Sans CJK SC, Source Han Sans SC, sans-serif'
    fontSize: '0.875rem'
    fontWeight: 400
    lineHeight: 1.6
    fontFeature: 'tnum'
  control:
    fontFamily: 'ui-sans-serif, system-ui, -apple-system, Segoe UI, Roboto, PingFang SC, Hiragino Sans GB, Microsoft YaHei UI, Microsoft YaHei, Noto Sans CJK SC, Source Han Sans SC, sans-serif'
    fontSize: '0.875rem'
    fontWeight: 500
  meta:
    fontFamily: 'ui-sans-serif, system-ui, -apple-system, Segoe UI, Roboto, PingFang SC, Hiragino Sans GB, Microsoft YaHei UI, Microsoft YaHei, Noto Sans CJK SC, Source Han Sans SC, sans-serif'
    fontSize: '0.8125rem'
    fontWeight: 400
    fontFeature: 'tnum'
  status:
    fontFamily: 'ui-sans-serif, system-ui, -apple-system, Segoe UI, Roboto, PingFang SC, Hiragino Sans GB, Microsoft YaHei UI, Microsoft YaHei, Noto Sans CJK SC, Source Han Sans SC, sans-serif'
    fontSize: '0.8125rem'
    fontWeight: 600
    fontFeature: 'tnum'
  code:
    fontFamily: 'ui-monospace, SF Mono, Cascadia Mono, Menlo, Consolas, PingFang SC, Microsoft YaHei UI, monospace'
    fontSize: '0.92em'
rounded:
  none: '0'
spacing:
  hair: '0.125rem'
  unit: '0.25rem'
  tight: '0.5rem'
  group: '0.75rem'
  field: '1rem'
  row: '1.25rem'
  column: '1.5rem'
  block: '2rem'
  section: '2.5rem'
components:
  button-primary:
    backgroundColor: '{colors.subtitle-amber}'
    textColor: '{colors.warm-paper}'
    rounded: '{rounded.none}'
    height: '2rem'
    padding: '0 0.75rem'
    typography: '{typography.control}'
  button-primary-night:
    backgroundColor: '{colors.subtitle-yellow}'
    textColor: '{colors.amber-ink}'
    rounded: '{rounded.none}'
    height: '2rem'
    padding: '0 0.75rem'
    typography: '{typography.control}'
  button-outline:
    backgroundColor: '{colors.warm-paper}'
    textColor: '{colors.warm-ink}'
    rounded: '{rounded.none}'
    height: '2rem'
    padding: '0 0.75rem'
    typography: '{typography.control}'
  button-outline-hover:
    backgroundColor: '{colors.paper-shade}'
  button-ghost:
    textColor: '{colors.paper-muted-text}'
    rounded: '{rounded.none}'
    height: '2rem'
    padding: '0 0.75rem'
    typography: '{typography.control}'
  button-ghost-hover:
    backgroundColor: '{colors.paper-shade}'
    textColor: '{colors.warm-ink}'
  input:
    backgroundColor: '{colors.warm-paper}'
    textColor: '{colors.warm-ink}'
    rounded: '{rounded.none}'
    height: '2rem'
    typography: '{typography.control}'
  link-bar-input:
    backgroundColor: '{colors.warm-paper}'
    textColor: '{colors.warm-ink}'
    rounded: '{rounded.none}'
    height: '2.75rem'
  link-bar-button:
    rounded: '{rounded.none}'
    height: '2.75rem'
    padding: '0 1.25rem'
  nav-item:
    textColor: '{colors.paper-muted-text}'
    padding: '0 0.75rem'
    typography: '{typography.control}'
  nav-item-current:
    textColor: '{colors.warm-ink}'
  stage-track:
    backgroundColor: '{colors.progress-track}'
    height: '0.375rem'
  stage-indicator-active:
    backgroundColor: '{colors.progress-ink}'
    height: '0.375rem'
  stage-indicator-done:
    backgroundColor: '{colors.done-green}'
    height: '0.375rem'
  stage-indicator-failed:
    backgroundColor: '{colors.failure-red}'
    height: '0.375rem'
  job-thumb:
    backgroundColor: '{colors.paper-shade}'
    width: '8.5rem'
  job-thumb-compact:
    backgroundColor: '{colors.paper-shade}'
    width: '4.5rem'
  choice-thumb:
    backgroundColor: '{colors.paper-shade}'
    width: '16rem'
  check-row:
    height: '3.5rem'
    typography: '{typography.title-sm}'
---

# Design System: BiReel

<!-- impeccable:design-map -->

Name: BiReel
Colors: primary: subtitle-amber oklch(0.56 0.145 65) / subtitle-yellow oklch(0.82 0.15 80) (dark); neutral: warm-paper oklch(0.99 0.004 80), warm-ink oklch(0.17 0.01 70); status: progress-ink oklch(0.3 0.012 70), done-green oklch(0.5 0.12 150), failure-red oklch(0.552 0.224 25.5) (+20 more in the frontmatter, every one paired light/dark via light-dark())
Fonts: ui-sans-serif (headline 1.375rem, title-lg 1.125rem, title 1.0625rem, title-sm 0.9375rem, wordmark 1rem, body/control 0.875rem lh 1.6 tabular-nums, meta/status 0.8125rem); ui-monospace (code 0.92em)
Spacing: hair 0.125rem, unit 0.25rem, tight 0.5rem, group 0.75rem, field 1rem, row 1.25rem, column 1.5rem, block 2rem, section 2.5rem
Radius: none 0
Layout: single column max 60rem, no hero; top bar = wordmark + text nav (current = 2px amber underline) + environment status at right; link bar -> choice panel (16rem thumb, stacks <44rem) -> job rows (8.5rem thumb; completed rows compact 4.5rem/1fr/auto)
North Star: "字幕条（The Subtitle Bar）"
Rules:

- The One Subtitle Rule. 一屏只有一处实心琥珀：当前这一步的主操作（未解析时的"解析"，解析后的"开始下载"，设置页的"保存"，确认对话框里的确认）。其它琥珀只能是当前导航的 2px 底线、焦点、选区、光标、品牌图标和控件自身的选中态。想再加一个实心琥珀按钮时，它应该是描边按钮。
- The Status Is Not Brand Rule. 琥珀是"这里可以操作 / 你在这里"，从不表示状态。进行中用中性墨，完成用绿，失败用红；"仍可用但有一项需要处理"用正文墨加描边墨细框，不用琥珀，也不用黄色警告色。
- The Borrowed Colors Rule. YouTube 红、DeepSeek 蓝、FFmpeg 绿属于那些工具，不属于 BiReel，不能成为界面色。
- The Small Ratio Rule. 产品界面用 1.125–1.25 的小比例阶梯，最大可见字不超过 1.375rem。强调先用字重（600/650），再用字号。
- The Flat Page Rule. 页面内容不加阴影、不加卡片背景。分组用细线和留白；失败提示是唯一带底色的块：红色 35% 细框加 6% 红底。
  Signature: two-stage pipeline 下载 | 翻译 (waiting/active/done/failed/skipped dashed/cancelled; failure block under the failed stage); job order failed -> active -> queued -> cancelled -> done; settings checklist (icon + title + one-line conclusion + chevron, warn/failed open); ghost variant for delete / 清除已完成 (AlertDialog confirm).
  Don't:
- Don't 在一屏里放两个实心琥珀按钮，也不要用实心表示当前导航。
- Don't 用琥珀表示任何状态，包括警告；也不要引入黄色或橙色警告色。
- Don't 把绿色用作强调色或装饰，它只表示完成或通过。
- Don't 把 YouTube 红、DeepSeek 蓝、FFmpeg 绿用作界面色或强调色。
- Don't 给页面内容加阴影、卡片底色或圆角。
- Don't 在 `src/client/styles.css` 里写颜色、字体、圆角或阴影。
- Don't 加 hero、说明段落或卡片网格；页面就是链接 → 解析 → 任务这条流水线。
  Do:
- Do 改颜色时只改 `src/client/theme.css` 里的变量（`--ui-*` 与 `--bireel-*`），两种模式一起改，用 `light-dark()` 写在同一行。
- Do 把排列、间距、尺寸写在 `src/client/styles.css`，颜色、字号、字重、边线写在 `src/client/theme.css`（ADR-0019）。
- Do 每屏最多一个 `data-variant="solid"`；次要操作用默认描边，可逆或有确认的次要操作用 `data-variant="ghost"`。
- Do 用 1px `--ui-border` 细线分隔列表行和区块，用留白分组。
- Do 进行中用 `--bireel-progress`，完成用 `--bireel-success`，失败用 `--ui-destructive`，需要留意用正文色加 `--ui-input` 细框。
- Do 把失败原因和恢复操作放在失败发生的那一段旁边。
- Do 新增浅色主色或文字色前核对对比度：正文 ≥4.5:1，主按钮文字 ≥4.5:1。
- Do 样式写在 ui-sdk 的 `data-slot`、`data-variant` 和状态属性上，不改组件。
  Map: src/client/theme.css
  Map: src/client/styles.css
  Full: .impeccable/design-full.md (read a section when you need its detail)
