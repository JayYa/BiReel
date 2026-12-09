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
    fontFamily: 'ui-sans-serif, system-ui, -apple-system, Segoe UI, Roboto, sans-serif'
    fontSize: '1.375rem'
    fontWeight: 650
    lineHeight: 1.6
  title-lg:
    fontFamily: 'ui-sans-serif, system-ui, -apple-system, Segoe UI, Roboto, sans-serif'
    fontSize: '1.125rem'
    fontWeight: 650
    lineHeight: 1.4
  title:
    fontFamily: 'ui-sans-serif, system-ui, -apple-system, Segoe UI, Roboto, sans-serif'
    fontSize: '1.0625rem'
    fontWeight: 650
    lineHeight: 1.4
  title-sm:
    fontFamily: 'ui-sans-serif, system-ui, -apple-system, Segoe UI, Roboto, sans-serif'
    fontSize: '0.9375rem'
    fontWeight: 600
    lineHeight: 1.45
  wordmark:
    fontFamily: 'ui-sans-serif, system-ui, -apple-system, Segoe UI, Roboto, sans-serif'
    fontSize: '1rem'
    fontWeight: 700
    letterSpacing: '-0.01em'
  body:
    fontFamily: 'ui-sans-serif, system-ui, -apple-system, Segoe UI, Roboto, sans-serif'
    fontSize: '0.875rem'
    fontWeight: 400
    lineHeight: 1.6
    fontFeature: 'tnum'
  control:
    fontFamily: 'ui-sans-serif, system-ui, -apple-system, Segoe UI, Roboto, sans-serif'
    fontSize: '0.875rem'
    fontWeight: 500
  meta:
    fontFamily: 'ui-sans-serif, system-ui, -apple-system, Segoe UI, Roboto, sans-serif'
    fontSize: '0.8125rem'
    fontWeight: 400
    fontFeature: 'tnum'
  status:
    fontFamily: 'ui-sans-serif, system-ui, -apple-system, Segoe UI, Roboto, sans-serif'
    fontSize: '0.8125rem'
    fontWeight: 600
    fontFeature: 'tnum'
  code:
    fontFamily: 'ui-monospace, SF Mono, Menlo, Consolas, monospace'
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

## Overview

**Creative North Star: "字幕条（The Subtitle Bar）"**

BiReel 的界面像一段正在播放的影片：画面安静、中性、偏暖，唯一亮起来的是字幕。字幕琥珀就是那条字幕，只出现在"现在该按这里、现在在这里"的地方。BiReel 给视频添的是双语字幕，所以颜色取自字幕，不借 YouTube、DeepSeek、FFmpeg 的品牌色。

这是只有开发者本人在桌面浏览器里用的操作型工具（Operate）。页面本身就是流水线，自上而下：链接栏 → 解析结果 → 任务列表。单栏、没有 hero、没有说明段落、没有卡片网格。层次靠细线、字重和留白，不靠底色和阴影。密度中等：正文 0.875rem，控件 2rem 高，直角。浅色和深色跟随系统，两套都是一等公民，每个颜色都用 `light-dark()` 成对写在同一行。

控件层全部是 ui-sdk（ADR-0019）：`src/client/theme.css` 覆盖 `--ui-*` 颜色变量并管颜色、字号、字重和边线；`src/client/styles.css` 只管排列、间距、尺寸。样式挂在 ui-sdk 的 `data-slot`、`data-variant` 和状态属性上，不改组件。

**Key Characteristics:**

- 一个强调色：浅色深琥珀、深色字幕黄；其余全是偏暖中性色。
- 每屏最多一个实心琥珀主操作。
- 状态各有其色：进行中中性墨、完成绿、失败红、需留意用正文墨加细框；琥珀不表示状态。
- 平面、直角、细线分隔，没有卡片和阴影。
- 进度是两段式流水线（下载 | 翻译），失败原因和恢复按钮就放在失败的那一段下面。

## Colors

一套偏暖的中性色，一个只在关键处亮起的字幕琥珀，加三种只表达状态的颜色。全部定义在 `src/client/theme.css`，浅色与深色成对出现。

### Primary

- **字幕琥珀 Subtitle Amber**（`{colors.subtitle-amber}`）：浅色模式的 `--ui-primary`。用于每屏唯一的实心主操作、当前导航页下方 2px 横线、顶栏场记板图标、输入光标与 `accent-color`（单选、复选框选中态）、获焦输入框描边（`--ui-ring-border`）。主按钮配白字（`--ui-primary-foreground`，4.8:1）。
- **字幕黄 Subtitle Yellow**（`{colors.subtitle-yellow}`）：深色模式的 `--ui-primary`，用途同上；按钮字用 **琥珀墨 Amber Ink**（`{colors.amber-ink}`），约 10:1。
- **琥珀淡光 Amber Wash**（`{colors.amber-wash}` / `{colors.amber-wash-night}`）：`--ui-ring`，4px 焦点外圈。
- **选区黄 Selection Wash**（`{colors.selection-wash}` / `{colors.selection-wash-night}`）：`::selection` 底色，文字保持正文色。

### Neutral

- **暖纸 Warm Paper / 夜幕 Night**（`{colors.warm-paper}` / `{colors.night}`）：页面与控件背景。
- **暖墨 Warm Ink / 夜字 Night Text**（`{colors.warm-ink}` / `{colors.night-text}`）：正文、标题，也是"需要留意"状态的颜色。
- **纸影 Paper Shade / 夜影 Night Shade**（`{colors.paper-shade}` / `{colors.night-shade}`）：`--ui-muted`，缩略图占位底、行内代码底、ghost 按钮悬停底。
- **淡墨 Muted Text**（`{colors.paper-muted-text}` / `{colors.night-muted-text}`）：说明、元信息、未选中导航、等待中的阶段名、ghost 按钮文字。
- **分隔线 Border**（`{colors.paper-border}` / `{colors.night-border}`）：`--ui-border`，任务之间、清单项之间、顶栏下方、解析结果上下的 1px 细线。
- **描边墨 Input Border**（`{colors.paper-input-border}` / `{colors.night-input-border}`）：`--ui-input`，按钮和输入框的 1px 框；环境状态"需要留意"时的细框也用它。

### Status

- **进度墨 Progress Ink**（`{colors.progress-ink}` / `{colors.progress-ink-night}`）：`--bireel-progress`，进行中的进度条填充；不确定进度时用它 40% 的 45° 斜纹。
- **空轨 Track**（`{colors.progress-track}` / `{colors.progress-track-night}`）：`--bireel-track`，进度轨底色，比分隔线深，没开始的一段也看得出是一根条。
- **完成绿 Done Green**（`{colors.done-green}` / `{colors.done-green-night}`）：`--bireel-success`，只表示"已完成 / 通过"：完成的任务状态、完成的阶段条和数值、通过的清单项图标、就绪的环境状态勾。浅色对白底 4.9:1。
- **失败红 Failure Red**（`{colors.failure-red}` / `{colors.failure-red-night}`）：`--ui-destructive`，失败的任务状态与阶段、失败提示块、缺失工具的环境状态、失败的清单项、删除确认按钮。

### Named Rules

**The One Subtitle Rule.** 一屏只有一处实心琥珀：当前这一步的主操作（未解析时的"解析"，解析后的"开始下载"，设置页的"保存"，确认对话框里的确认）。其它琥珀只能是当前导航的 2px 底线、焦点、选区、光标、品牌图标和控件自身的选中态。想再加一个实心琥珀按钮时，它应该是描边按钮。

**The Status Is Not Brand Rule.** 琥珀是"这里可以操作 / 你在这里"，从不表示状态。进行中用中性墨，完成用绿，失败用红；"仍可用但有一项需要处理"用正文墨加描边墨细框，不用琥珀，也不用黄色警告色。

**The Borrowed Colors Rule.** YouTube 红、DeepSeek 蓝、FFmpeg 绿属于那些工具，不属于 BiReel，不能成为界面色。

## Typography

**Body Font:** 系统无衬线（`ui-sans-serif, system-ui, -apple-system, "Segoe UI", Roboto, sans-serif`，即 ui-sdk 的 `--ui-font-sans`）
**Mono Font:** 系统等宽（`ui-monospace, "SF Mono", Menlo, Consolas, monospace`）

**Character:** 中性的系统字体，让中文界面在各平台都清楚、不抢戏。字体不承担品牌，品牌在颜色上。全局等宽数字，进度百分比、大小、速度跳动时不抖。

### Hierarchy

- **Headline**（650，1.375rem）：每页一个 h1。工作台和设置的 h1 目前都是视觉隐藏的，只给读屏用；页面靠顶栏的当前导航告诉用户在哪。
- **Title Large**（650，1.125rem，1.4）：解析结果里的视频标题，是页面上最大的可见字。
- **Title**（650，1.0625rem，1.4）：区块 h2，如"任务"。
- **Title Small**（600，0.9375rem，1.45）：任务标题 h3、设置清单项的标题行、链接栏输入框文字。
- **Wordmark**（700，1rem，-0.01em）：顶栏"BiReel"。
- **Body**（400，0.875rem，1.6，tabular-nums）：正文，也是 `--ui-font-size`，所以控件文字同号（**Control**，500）。
- **Meta**（400，0.8125rem）：任务元信息（画质 · 字幕 · 时长，用"·"分隔）、阶段明细、任务计数、清单项一行结论，多用淡墨。
- **Status**（600，0.8125rem）：任务状态标签、阶段百分比。
- **Code**（等宽，0.92em）：路径、命令、文件名，只用于真正的代码和数据。

### Named Rules

**The Small Ratio Rule.** 产品界面用 1.125–1.25 的小比例阶梯，最大可见字不超过 1.375rem。强调先用字重（600/650），再用字号。

## Layout

单栏居中，最大宽度 60rem，左右内边距 1.5rem，底部留 5rem。顶栏最低 3.5rem：字标和导航在左，环境状态推到最右，下方 1px 分隔线，距内容 2rem。页面各区块之间 2.5rem。

- **链接栏**：标签和说明在上，输入框与按钮同行（输入框 flex 基准 18rem，按钮不伸缩），二者都是 2.75rem 高；窄屏按钮换行。
- **解析结果**：两列网格，缩略图列最宽 16rem、正文列自适应，间距 1.5rem 2rem，上下各 1.5rem；两个下拉框自适应网格（最小 14rem）。窄于 44rem 时上下排，缩略图最宽 20rem。
- **任务行**：缩略图列 8.5rem + 正文，上下 1.25rem；完成的任务压成一行：4.5rem 缩略图 / 标题与元信息 / 操作，上下 0.75rem，标题单行省略。窄于 36rem 时都用 4.5rem 缩略图，紧凑行的操作换到下一行。
- **两段流水线**：下载 | 翻译等宽两列，间距 0.75rem 1.5rem；窄于 36rem 上下排。阶段条高 0.375rem。
- **设置清单**：每项一行触发器（图标 1.25rem 列 / 标题 / 一行结论 / 展开箭头），最低 3.5rem；展开内容左缩进 2rem，下留 1.75rem。

间距节奏是 0.25rem 的倍数：0.125 / 0.25 / 0.5 / 0.75 / 1 / 1.25 / 1.5 / 2 / 2.5rem。所有排列写在 `src/client/styles.css`，不含颜色。

## Elevation & Depth

平面系统。页面内容没有阴影、没有卡片底色，层次靠 1px 细线（`border-block`、行与行之间的 `border-top`）、字重和留白。唯一的阴影是 ui-sdk 给浮层（悬浮卡、对话框、下拉、提示）的默认 `--ui-shadow`，未覆盖，也不该被页面内容借用。

**The Flat Page Rule.** 页面内容不加阴影、不加卡片背景。分组用细线和留白；失败提示是唯一带底色的块：红色 35% 细框加 6% 红底。

## Shapes

全部直角（ui-sdk 默认 `--ui-radius: 0`，不覆盖）。按钮和输入框是 1px 描边矩形；缩略图 16:9 直角裁切；进度条是直角细条。跳过的阶段用虚线轨（0.375rem 段、0.25rem 空）表示"这一段不会发生"。焦点是 4px 琥珀淡光外圈，无偏移。

## Components

### Buttons

干脆、小、直角，靠颜色和边框区分层级，不靠尺寸。

- **Shape:** 直角，高 2rem，左右 0.75rem，1px 边框，500 字重。
- **Primary**（`data-variant="solid"`）：主色底、主色框；浅色白字，深色琥珀墨字；悬停主色混入 15% 背景。每屏一个（见 One Subtitle Rule）。链接栏的"解析"只在还没解析时是实心，解析后让位给"开始下载"。
- **Outline**（默认）：背景色底、描边墨框、正文色字，悬停变纸影底。重试、打开所在文件夹、前往设置、取消都是它。
- **Ghost**（`data-variant="ghost"`）：无框、透明底、淡墨字，悬停纸影底加正文色。用于次要且可逆或有确认的操作：删除任务、清除已完成。
- **Destructive**（`data-variant="destructive"`）：失败红字、8% 红底、30% 红框，只用在删除确认对话框的确认按钮。
- **Focus:** 4px 琥珀淡光外圈。

### Inputs / Fields

- **Style:** 直角，高 2rem，1px 描边墨框，背景色底，占位符淡墨。链接栏的输入框加高到 2.75rem，字号 0.9375rem。
- **Focus:** 描边变主色，外加 4px 淡光圈。
- **Error:** 描边与错误文字用失败红。
- 单选组：圆点在左，标签和说明在右（两列网格），项间 0.75rem。

### Navigation

顶栏两个文字导航（工作台、设置），去掉按钮框和底色，淡墨字。当前页（`aria-current="page"`）字变正文色，下方 2px 琥珀线；悬停只变字色，不加底。

### Environment Status

顶栏右侧，是一个按钮加悬浮卡（检测项、当前配置两组，每项"标记 名称 值"一行）。

- **就绪：** 无框、透明，淡墨字加绿勾，安静到几乎看不见。
- **需要留意**（翻译未配置、工具可更新）：正文墨字加描边墨细框。
- **缺失：** 红框红字。

### Choice Panel（解析结果）

缩略图在左（16:9，纸影占位），右边依次是视频标题（Title Large）与元信息、两个下拉框（画质、字幕轨）、一行"会得到什么"的结果说明、实心"开始下载"。上下各一条细线，不用卡片。需要留意的提示用正文墨，不用琥珀。

### Job Row

- **进行中 / 失败 / 排队：** 8.5rem 缩略图 + 正文：标题与右侧状态标签、元信息、两段流水线、操作行。
- **完成：** 一行紧凑行（4.5rem / 1fr / auto），绿色"已完成"带勾，操作是"打开所在文件夹"和 ghost "删除"。
- **排序：** 失败 → 进行中 → 排队 → 已取消 → 已完成，同组内保持原顺序。最需要处理的在最上面。
- 行与行之间 1px 细线。完成任务 ≥2 个时列表底部右侧出现 ghost "清除已完成（n）"，点开先弹确认对话框（AlertDialog，标题与说明一组，按钮靠右，确认是实心），说明本地文件会保留。

### Two-Stage Pipeline（签名组件）

每个任务一行有序列表：下载 | 翻译。每段是"阶段名 — 数值"一行、一根 0.375rem 细条、一行 Meta 明细（大小 · 速度 · 剩余时间，或翻译阶段与字幕条数）。

- **waiting / cancelled：** 阶段名降为淡墨 500，空轨。
- **active：** 进度墨填充；还不知道百分比时用斜纹不确定态。
- **done：** 绿色满条，数值绿色。
- **failed：** 红色满条，阶段名和数值红色；失败块（红细框、6% 红底，原因、说明、重试按钮上下排）就放在这一段下面，不在任务底部。
- **skipped：** 虚线轨，阶段名淡墨（如中文字幕不需要翻译）。

### Settings Checklist（签名组件）

设置页是一份清单，每项一个可折叠行：状态图标 + 标题 + 一行结论 + 展开箭头（180ms 旋转，减少动效时取消）。

- **图标颜色：** 通过绿、需要留意正文墨、失败红、可选与检测中淡墨。
- **默认展开：** 需要留意或失败的项展开，通过和可选的项收起；状态变成需要处理时会自动重新展开。
- 项之间和最后一项下方是 1px 细线；页面底部一个实心"保存"。

### Alerts

- **失败：** `data-tone="failed"`，红色 35% 细框、6% 红底，首行图标与文字用红，`strong` 600。用于加载失败横幅、任务失败块、解析失败。
- **提示**（无 tone）：分隔线色细框，正文色，用于"去设置里处理"这类命令提示。

## Do's and Don'ts

### Do:

- **Do** 改颜色时只改 `src/client/theme.css` 里的变量（`--ui-*` 与 `--bireel-*`），两种模式一起改，用 `light-dark()` 写在同一行。
- **Do** 把排列、间距、尺寸写在 `src/client/styles.css`，颜色、字号、字重、边线写在 `src/client/theme.css`（ADR-0019）。
- **Do** 每屏最多一个 `data-variant="solid"`；次要操作用默认描边，可逆或有确认的次要操作用 `data-variant="ghost"`。
- **Do** 用 1px `--ui-border` 细线分隔列表行和区块，用留白分组。
- **Do** 进行中用 `--bireel-progress`，完成用 `--bireel-success`，失败用 `--ui-destructive`，需要留意用正文色加 `--ui-input` 细框。
- **Do** 把失败原因和恢复操作放在失败发生的那一段旁边。
- **Do** 新增浅色主色或文字色前核对对比度：正文 ≥4.5:1，主按钮文字 ≥4.5:1。
- **Do** 样式写在 ui-sdk 的 `data-slot`、`data-variant` 和状态属性上，不改组件。

### Don't:

- **Don't** 在一屏里放两个实心琥珀按钮，也不要用实心表示当前导航。
- **Don't** 用琥珀表示任何状态，包括警告；也不要引入黄色或橙色警告色。
- **Don't** 把绿色用作强调色或装饰，它只表示完成或通过。
- **Don't** 把 YouTube 红、DeepSeek 蓝、FFmpeg 绿用作界面色或强调色。
- **Don't** 给页面内容加阴影、卡片底色或圆角。
- **Don't** 在 `src/client/styles.css` 里写颜色、字体、圆角或阴影。
- **Don't** 加 hero、说明段落或卡片网格；页面就是链接 → 解析 → 任务这条流水线。
