---
name: BiReel
description: 粘贴一个 YouTube 链接，得到一份可离线播放、带双语字幕的视频
colors:
  subtitle-amber: 'oklch(0.56 0.145 65)'
  subtitle-yellow: 'oklch(0.82 0.15 80)'
  amber-ink: 'oklch(0.2 0.03 60)'
  amber-wash: 'oklch(0.88 0.07 80)'
  amber-wash-night: 'oklch(0.38 0.07 70)'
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
  failure-red: 'oklch(0.552 0.224 25.5)'
  failure-red-night: 'oklch(0.712 0.181 22.8)'
typography:
  headline:
    fontFamily: 'ui-sans-serif, system-ui, -apple-system, Segoe UI, Roboto, sans-serif'
    fontSize: '2rem'
    fontWeight: 700
  title:
    fontFamily: 'ui-sans-serif, system-ui, -apple-system, Segoe UI, Roboto, sans-serif'
    fontSize: '1.5rem'
    fontWeight: 700
  body:
    fontFamily: 'ui-sans-serif, system-ui, -apple-system, Segoe UI, Roboto, sans-serif'
    fontSize: '1rem'
    fontWeight: 400
  control:
    fontFamily: 'ui-sans-serif, system-ui, -apple-system, Segoe UI, Roboto, sans-serif'
    fontSize: '0.8125rem'
    fontWeight: 500
    lineHeight: 1.5
  label:
    fontFamily: 'ui-sans-serif, system-ui, -apple-system, Segoe UI, Roboto, sans-serif'
    fontSize: '0.75rem'
    fontWeight: 500
  code:
    fontFamily: 'ui-monospace, SF Mono, Menlo, Consolas, monospace'
    fontSize: '0.8125rem'
rounded:
  none: '0'
spacing:
  unit: '0.25rem'
  tight: '0.5rem'
  group: '0.75rem'
  column: '2rem'
  section: '3rem'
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
  button-outline:
    backgroundColor: '{colors.warm-paper}'
    textColor: '{colors.warm-ink}'
    rounded: '{rounded.none}'
    height: '2rem'
    padding: '0 0.75rem'
    typography: '{typography.control}'
  button-outline-hover:
    backgroundColor: '{colors.paper-shade}'
  input:
    backgroundColor: '{colors.warm-paper}'
    textColor: '{colors.warm-ink}'
    rounded: '{rounded.none}'
    height: '2rem'
    padding: '0 0.625rem'
    typography: '{typography.control}'
---

# Design System: BiReel

<!-- impeccable:design-map -->

Name: BiReel
Colors: primary: subtitle-amber oklch(0.56 0.145 65); neutral: warm-paper oklch(0.99 0.004 80); status: failure-red oklch(0.552 0.224 25.5); primary: subtitle-yellow oklch(0.82 0.15 80) (+15 more in the sidecar)
Fonts: ui-sans-serif (headline, title, body, control, label); ui-monospace (code)
Spacing: unit 0.25rem, tight 0.5rem, group 0.75rem, column 2rem, section 3rem
Radius: none 0
North Star: "字幕条（The Subtitle Bar）"
Rules:

- The One Subtitle Rule. 一屏只有一处实心琥珀：当前页的主操作。其它琥珀只能是细线、小图标或控件自身的选中态。如果你想再加一个实心琥珀按钮，那它应该是描边按钮。
- The Borrowed Colors Rule. YouTube 红、DeepSeek 蓝、FFmpeg 绿属于那些工具，不属于 BiReel。它们最多以官方图标出现在对应的配置项旁边，不能成为界面色。
- The Status Is Not Brand Rule. 红色是失败，琥珀是“这里可以操作”，进行中用中性色。将来要给“完成”上色时用绿色，不用琥珀。
- The Flat Page Rule. 页面内容不加阴影、不加卡片背景。需要分组时用留白和标题，需要强调时用琥珀。
  Don't:
- Don't 把 YouTube 红、DeepSeek 蓝、FFmpeg 绿用作界面色或强调色。
- Don't 用琥珀表示任务状态；失败用红，进行中用中性色，将来的完成色用绿。
- Don't 在一屏里放两个实心琥珀按钮。
- Don't 给页面内容加阴影或卡片背景；不加圆角。
- Don't 在 `src/client/styles.css` 里写颜色、字体、圆角或阴影，它只管排列。
  Do:
- Do 改颜色时只改 `src/client/theme.css` 里的 `--ui-*` 变量，两种模式一起改，并用 `light-dark()` 写在同一行。
- Do 主操作用 `data-variant="solid"`，每页最多一个。
- Do 新增浅色主色或文字色前核对对比度：正文 ≥4.5:1，主按钮文字 ≥4.5:1。
- Do 样式写在 ui-sdk 的 `data-slot`、`data-variant` 和状态属性上，不改组件。
  Map: src/client/theme.css
  Map: src/client/styles.css
  Full: .impeccable/design-full.md (read a section when you need its detail)
