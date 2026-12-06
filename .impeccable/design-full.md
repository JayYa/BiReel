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

## Overview

**Creative North Star: "字幕条（The Subtitle Bar）"**

BiReel 的界面像一段正在播放的影片：画面本身安静、中性、偏暖，唯一亮起来的是字幕。字幕琥珀就是那条字幕，它只出现在“现在该看这里、该按这里”的地方。BiReel 给视频添上的是双语字幕，所以它的颜色也取自字幕，而不是借 YouTube、DeepSeek、FFmpeg 这些所依赖工具的品牌色。

这是一个只有开发者本人在自己桌面上用的操作型工具：粘贴链接、解析、选清晰度和字幕轨、开始下载、看任务进度。界面密度中等，控件小而齐，直角，靠留白而不是卡片和阴影分区。浅色和深色模式跟随系统，两套都是一等公民：深色模式下主色换成更亮的字幕黄，正像深色画面上的字幕。

控件层是 ui-sdk 的默认组件与默认形状；BiReel 自己只决定颜色（ADR-0019）。版式仍是临时布局，将来重新设计时会整体替换，所以这里对版式只记录现状，不立规矩。

**Key Characteristics:**

- 一个强调色：浅色模式深琥珀、深色模式字幕黄，其余全部是偏暖的中性色。
- 每页最多一个实心主按钮。
- 直角、细边框、无阴影的平面界面。
- 红色只表示失败，绿色留给完成（目前界面里还没有绿色），强调色不碰任务状态。

## Colors

一套偏暖的中性色，加一个只在关键处亮起的字幕琥珀。颜色全部通过覆盖 ui-sdk 的 `--ui-*` 变量实现，用 `light-dark()` 在两种模式间切换，源头在 `src/client/theme.css`。

### Primary

- **字幕琥珀 Subtitle Amber** (`{colors.subtitle-amber}`，约 #AC5E00)：浅色模式的 `--ui-primary`。用于主操作按钮、当前导航页的描边、品牌场记板图标、进度条、选中的单选框和复选框、输入光标。按钮上配白字（4.8:1）。
- **字幕黄 Subtitle Yellow** (`{colors.subtitle-yellow}`，约 #F7B83D)：深色模式的 `--ui-primary`，用途同上。按钮上配 **琥珀墨 Amber Ink**（`{colors.amber-ink}`，约 #201308），对比 10:1。
- **琥珀淡光 Amber Wash** (`{colors.amber-wash}` / `{colors.amber-wash-night}`)：焦点外圈 `--ui-ring` 和选中文字的底色；当前导航页的底色是主色 12% 混入透明。

### Neutral

- **暖纸 Warm Paper** / **夜幕 Night** (`{colors.warm-paper}` / `{colors.night}`)：页面与控件背景。
- **暖墨 Warm Ink** / **夜字 Night Text** (`{colors.warm-ink}` / `{colors.night-text}`)：正文与标题，对比约 18:1。
- **纸影 Paper Shade** / **夜影 Night Shade** (`{colors.paper-shade}` / `{colors.night-shade}`)：`--ui-muted`，按钮悬停、行内代码底、轨道底色。
- **淡墨 Muted Text** (`{colors.paper-muted-text}` / `{colors.night-muted-text}`)：说明文字与占位符，在背景上 5.8:1 / 7.8:1。
- **分隔线 Border** (`{colors.paper-border}` / `{colors.night-border}`)：`--ui-border`。
- **输入框描边 Input Border** (`{colors.paper-input-border}` / `{colors.night-input-border}`)：`--ui-input`，按钮和输入框的 1px 边框。

### Status

- **失败红 Failure Red** (`{colors.failure-red}` / `{colors.failure-red-night}`)：`--ui-destructive`，沿用 ui-sdk 默认值并在 `theme.css` 中显式固定。用于删除确认、字段错误、任务失败。

### Named Rules

**The One Subtitle Rule.** 一屏只有一处实心琥珀：当前页的主操作。其它琥珀只能是细线、小图标或控件自身的选中态。如果你想再加一个实心琥珀按钮，那它应该是描边按钮。

**The Borrowed Colors Rule.** YouTube 红、DeepSeek 蓝、FFmpeg 绿属于那些工具，不属于 BiReel。它们最多以官方图标出现在对应的配置项旁边，不能成为界面色。

**The Status Is Not Brand Rule.** 红色是失败，琥珀是“这里可以操作”，进行中用中性色。将来要给“完成”上色时用绿色，不用琥珀。

## Typography

**Body Font:** 系统无衬线（`ui-sans-serif, system-ui, -apple-system, "Segoe UI", Roboto, sans-serif`），即 ui-sdk 的 `--ui-font-sans`
**Mono Font:** 系统等宽（`ui-monospace, "SF Mono", Menlo, Consolas, monospace`）

**Character:** 中性的系统字体，让中文界面在各平台上都清楚、不抢戏。字体不承担品牌，品牌在颜色上。

### Hierarchy

- **Headline** (700, 2rem)：每页一个 h1，说明这一页要做的事。
- **Title** (700, 1.5rem)：区块标题 h2，左侧可带一个 lucide 图标。
- **Body** (400, 1rem)：说明文字与任务信息。
- **Control** (500, 0.8125rem, 1.5)：按钮、输入框、下拉等 ui-sdk 控件内的文字。
- **Label** (500, 0.75rem)：字段标签。
- **Code** (等宽, 0.8125rem)：路径、链接片段、命令输出，只用于真正的代码和数据。

## Layout

单栏居中，最大宽度 64rem，左右内边距 1.5rem。区块之间 3rem，区块内部 0.75rem，行内元素 0.5–0.75rem；两栏信息用自适应网格（最小 16rem，列间距 2rem）。视频解析预览左侧缩略图（最宽 20rem）、右侧信息，窄于 40rem 时上下排列。这些全部是临时布局（`src/client/styles.css`），只管排列，不含颜色、字体、圆角、阴影。

## Elevation & Depth

平面系统。页面本身没有阴影，层次靠留白、标题字号和 1px 细边框表达。唯一的阴影是 ui-sdk 给浮层（弹窗、下拉、提示）的 `--ui-shadow`，未覆盖。

**The Flat Page Rule.** 页面内容不加阴影、不加卡片背景。需要分组时用留白和标题，需要强调时用琥珀。

## Shapes

全部直角（`--ui-radius: 0`，ui-sdk 默认）。按钮和输入框是 1px 描边的矩形，高度统一 2rem。焦点是 4px 的琥珀淡光外圈，输入框获焦时描边变为主色。

## Components

### Buttons

干脆、小、直角，靠颜色区分层级而不是尺寸。

- **Shape:** 直角，高 2rem，左右 0.75rem，1px 边框。
- **Primary**（`data-variant="solid"`）：主色底、主色描边；浅色模式白字，深色模式琥珀墨字。悬停时主色混入 15% 背景色。目前用在“解析”、“开始下载”、设置页“保存”。
- **Outline**（默认）：背景色底、输入框描边、正文色字；悬停变纸影底。其余所有按钮都是它。
- **Destructive**（`data-variant="destructive"`）：失败红文字、淡红底和描边，只用于删除确认。
- **Focus:** 4px 琥珀淡光外圈。

### Inputs / Fields

- **Style:** 直角，高 2rem，1px 输入框描边，背景色底，占位符用淡墨。
- **Focus:** 描边变为主色。
- **Error:** 描边变失败红，错误文字在字段下方。

### Navigation

顶栏两个描边按钮（工作台、设置）。当前页加主色描边和 12% 主色淡底，不用实心，实心只留给主操作。

### Progress

ui-sdk 进度条：纸影轨道、主色填充，上方标签与百分比。下载和翻译各一条。

### Brand Mark

顶栏左侧的 lucide 场记板图标染成主色，后接粗体“BiReel”和一行说明。这是除主操作外唯一常驻的琥珀。

## Do's and Don'ts

### Do:

- **Do** 改颜色时只改 `src/client/theme.css` 里的 `--ui-*` 变量，两种模式一起改，并用 `light-dark()` 写在同一行。
- **Do** 主操作用 `data-variant="solid"`，每页最多一个。
- **Do** 新增浅色主色或文字色前核对对比度：正文 ≥4.5:1，主按钮文字 ≥4.5:1。
- **Do** 样式写在 ui-sdk 的 `data-slot`、`data-variant` 和状态属性上，不改组件。

### Don't:

- **Don't** 把 YouTube 红、DeepSeek 蓝、FFmpeg 绿用作界面色或强调色。
- **Don't** 用琥珀表示任务状态；失败用红，进行中用中性色，将来的完成色用绿。
- **Don't** 在一屏里放两个实心琥珀按钮。
- **Don't** 给页面内容加阴影或卡片背景；不加圆角。
- **Don't** 在 `src/client/styles.css` 里写颜色、字体、圆角或阴影，它只管排列。
