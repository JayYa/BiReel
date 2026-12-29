---
name: BiReel
description: 默认跟随系统明暗、支持手动切换亮暗的桌面下载管理器，下载和字幕翻译在同一行跟踪。
colors:
  background: '#f7f9fd'
  background-dark: '#111318'
  foreground: '#151e32'
  foreground-dark: '#f5f7fc'
  muted: '#e9eef8'
  muted-dark: '#222630'
  muted-foreground: '#525f77'
  muted-foreground-dark: '#a9b3c6'
  border: '#d9dfec'
  border-dark: '#303641'
  input: '#8694ac'
  input-dark: '#606b80'
  primary: '#215bd5'
  primary-dark: '#2865e5'
  primary-foreground: '#ffffff'
  ring: '#dbe7ff'
  ring-dark: '#233455'
  ring-border: '#235ad0'
  ring-border-dark: '#82b4ff'
  destructive: '#bf3242'
  destructive-dark: '#ff8b93'
  rail: '#eef2fa'
  rail-dark: '#181b22'
  field: '#fff'
  field-dark: '#1d212a'
  accent: '#174ebf'
  accent-dark: '#8eb9ff'
  success: '#00765a'
  success-dark: '#62dbb8'
  progress: '#235cd8'
  progress-dark: '#528dff'
  track: '#dbe3f1'
  track-dark: '#333b4b'
  selection: '#c8dcff'
  selection-dark: '#304c80'
typography:
  page:
    fontSize: clamp(1.5rem, 2.15vw, 1.875rem)
    fontWeight: 700
    letterSpacing: -0.025em
  brand:
    fontFamily: "'Bricolage Grotesque', 'Onest', ui-sans-serif, system-ui, sans-serif"
    fontSize: 1.75rem
    fontWeight: 800
    letterSpacing: -0.03em
    lineHeight: 1
    fontVariation: "'opsz' 48, 'wdth' 96"
  brand-compact:
    fontFamily: "'Bricolage Grotesque', 'Onest', ui-sans-serif, system-ui, sans-serif"
    fontSize: 1.375rem
    fontWeight: 800
    letterSpacing: -0.025em
    lineHeight: 1
    fontVariation: "'opsz' 48, 'wdth' 96"
  control:
    fontSize: 1rem
    fontWeight: 500
  preview:
    fontSize: 1.125rem
    fontWeight: 650
    lineHeight: 1.4
    letterSpacing: -0.015em
  section:
    fontSize: 1.25rem
    fontWeight: 650
    lineHeight: 1.35
    letterSpacing: -0.015em
  job:
    fontSize: 1.0625rem
    fontWeight: 600
    lineHeight: 1.45
    letterSpacing: -0.01em
  body:
    fontSize: 0.9375rem
    fontFamily: "'Onest', ui-sans-serif, system-ui, -apple-system, 'PingFang SC', 'Hiragino Sans GB', 'Microsoft YaHei UI', 'Microsoft YaHei', 'Noto Sans CJK SC', 'Source Han Sans SC', sans-serif"
    fontWeight: 400
    lineHeight: 1.6
  status:
    fontSize: 0.875rem
    fontWeight: 600
  code:
    fontSize: 0.88em
    fontFamily: "'JetBrains Mono', ui-monospace, 'SF Mono', 'Cascadia Mono', Menlo, Consolas, 'PingFang SC', 'Microsoft YaHei UI', monospace"
rounded:
  base: 0.5rem
  panel: 0.75rem
  track: 1rem
spacing:
  rail-top: 2.25rem
  link-offset: 4px
  list-gap: 0.75rem
  preview-body: 1rem
  stage: 0.375rem
  row: 1.25rem
  preview: 1.5rem
components:
  button-solid:
    rounded: '{rounded.base}'
    textColor: '{colors.primary-foreground}'
    backgroundColor: '{colors.primary}'
    height: 3rem
  button-default:
    rounded: '{rounded.base}'
    textColor: '{colors.foreground}'
    backgroundColor: '{colors.background}'
  button-ghost:
    rounded: '{rounded.base}'
    textColor: '{colors.muted-foreground}'
  button-destructive:
    rounded: '{rounded.base}'
    textColor: '{colors.destructive}'
  link-entry:
    backgroundColor: '{colors.field}'
    rounded: '{rounded.panel}'
    padding: 0.4375rem 0.4375rem 0.4375rem 1.125rem
  nav-current:
    backgroundColor: '{colors.ring}'
    textColor: '{colors.accent}'
    height: 3rem
  stage-track:
    height: 0.375rem
    rounded: '{rounded.track}'
    backgroundColor: '{colors.track}'
  check:
    padding: 0.5rem 0
---

# Design System: BiReel

## Overview

**Creative North Star: "石墨色下载管理器"**

工作台是一张紧凑的任务清单。桌面上，石墨色侧栏与链接输入框保持固定。无论滚到哪一条任务，都能直接粘贴下一个链接。缩略图帮助辨认视频，标题、进度和操作沿同一行展开。浅色模式保留相同的布局。

交互取 Linear 和 Raycast 的紧凑感。按下按钮、展开检查项或完成翻译时，变化都发生在手边。任务结束后收起进度，给下一条任务留出位置。闲置时，画面保持静止。

**Key Characteristics:**

- 导航与内容靠底色和细线分区。
- 链接和解析按钮共用固定的输入区，只有下方的任务区滚动。
- 下载与翻译各自显示进度和恢复操作。
- 完成后收起进度，突出「打开文件夹」。

## Colors

灰蓝底色衬托白字或墨色字。主题默认跟随系统，支持在侧栏底部环境检查旁手动切换浅色/深色；以下各对颜色按浅色、深色排列，对应 `src/client/theme.css` 中的 `light-dark()`。

### Primary

- **操作蓝**（#215bd5 / #2865e5）承托白色按钮文字。当前导航、进行中的状态文字用更适合在底色上阅读的强调蓝（#174ebf / #8eb9ff）。
- **进度蓝**（#235cd8 / #528dff）填充正在推进的轨道。完成转为青绿（#00765a / #62dbb8），失败用红色（#bf3242 / #ff8b93）。

### Neutral

- **画布**（#f7f9fd / #111318）、**侧栏**（#eef2fa / #181b22）和**输入面**（#fff / #1d212a）构成三个平面。悬停底色也用于缺图占位。选中文本时使用蓝色背景（#c8dcff / #304c80），文字沿用正文色。
- **正文**（#151e32 / #f5f7fc）用于标题和可读内容。**次要文字**（#525f77 / #a9b3c6）用于规格、计数、等待和取消状态。

**The 状态双标记 Rule.** 单看文字也要分得清等待、跳过和失败。跳过用断续轨道，进度未知用斜纹，失败在对应阶段写明原因。

## Typography

所有拉丁与数字字体均自托管于 `public/fonts/`，离线可用，无外部字体请求。品牌字采用可变字体 **Bricolage Grotesque**（800，光学字号 `opsz 48`、字宽 `wdth 96`），与片尾猫图标形成鲜明辨识度；正文与界面控件采用 **Onest**（400–700），中文依平台回退到苹方、微软雅黑或思源黑体；代码与路径采用 **JetBrains Mono**（400–500，0.88em，关闭连字）。深色模式下启用抗锯齿以保持亮字边缘锐利。

### Hierarchy

- **品牌字**使用 Bricolage Grotesque（800，1.75rem，字距 -0.03em，行高 1）。导航移到顶部时缩为 1.375rem（字距 -0.025em）。
- **任务区标题**（650，1.25rem，行高 1.35，字距 -0.015em）与计数同行，空间不足时允许换行。工作台和设置页保留供读屏使用的一级标题，视觉上从链接框或检查项开始。
- **视频标题**在预览中用 1.125rem（行高 1.4），在任务行用 1.0625rem、字重 600。保留视频原文的书写方向。
- **正文**（0.9375rem，行高 1.6）用于表单和说明。导航、链接输入和解析按钮使用 1rem，导航默认字重 500、当前项 650，解析按钮字重 600。
- **状态与明细**（0.875rem）用字重区分结论和细节。状态用 600，任务计数用 500。

**The 数字对齐 Rule.** 全局启用 `tabular-nums`。进度数值靠阶段标题行末端对齐，更新时让阶段名保持原位。

## Layout

桌面采用两栏网格。侧栏宽度为 `clamp(13rem, 17vw, 15.375rem)`，吸附在视口顶部，可独立滚动。主区居中，最大宽度 78rem，左右留白从 2rem 到 5rem。控件内部常用 0.375–0.75rem 的间隔，任务行列间距为 1.25rem。

**The 固定输入区 Rule.** 工作台占满动态视口高度（100dvh）。桌面侧栏顶部留 2.25rem，37px 猫标的可见上沿比图像边界低 4px，输入框上沿相应下移 4px。滚动长列表时，猫耳和输入框外框保持对齐。设置页按整页滚动，切换回来后保留任务列表的滚动位置。

- **按视口**，小于 56rem 时侧栏转为顶部横排。小于 38rem 时导航独占下一行，页面左右各留 1rem，链接框内的控件降至 2.75rem 高。
- **按容器**，任务区小于 44rem 时，预览改为单列，预览图最宽 20rem。普通任务缩略图改为 6.5rem，操作移到文字下方。小于 33rem 时任务缩略图缩至 5.5rem，详情和操作跨整行，双阶段改为纵排。设置区小于 36rem 时，摘要移到检查项名称下方。

## Elevation & Depth

**Shadow Vocabulary** 工作区靠底色和 1px 分隔线组织层次。链接输入聚焦时外框变蓝，外侧出现 `0 0 0 3px var(--ui-ring)`。下拉面板、悬浮提示、确认框与通知复用输入面底色。

**The 就地反馈 Rule.** 按下可用按钮时缩至 0.97，确定进度以 250ms 线性变化，完成时轨道用 240ms 转绿。系统偏好减少动态效果时，去掉按压缩放、进度补间与通知位移，保留文字和颜色变化。

## Shapes

按钮、缩略图与错误提示沿用基础圆角（0.5rem）。链接外框和浮层用较宽的圆角（0.75rem）。进度轨道高 0.375rem，以 1rem 圆角裁出圆端。视频图像按 16∶9 居中裁切。品牌图标「片尾猫」使用晴空蓝猫脸（#619aff）、深蓝墨镜（#102148）和冰白反光（#e7f3ff），背景透明。侧栏与浏览器共用 `public/favicon.svg`，`public/favicon.ico` 保持相同图形和配色。

## Components

### 导航与环境检查

导航给当前页面一个稳定的位置。桌面导航项高 3rem，两侧各留 1rem。悬停时加灰蓝底，当前页通过 `aria-current="page"` 保持蓝色浅底和加粗文字。底部环境检查就绪时只把图标染绿，缺少工具时文字与边框一起变红。悬停可看详情，点击进入设置。

### 链接输入与解析

输入框用「粘贴 YouTube 视频链接」提示操作，保留可访问名称「YouTube 视频链接」。任务标题、列表与底部操作共用一个滚动区域，与输入框相隔 0.75rem。整条输入区共用焦点边界。左侧留 1.125rem，其余三边留 0.4375rem。链接图标、可收缩的输入和实心解析按钮水平排列。聚焦时图标转蓝并轻转，校验失败时外框变红，框下显示错误。任务尚未载入时禁用解析。

提交失败的链接各自保留重试、编辑和关闭操作，避免覆盖下一条输入。重复提交正在解析或待选择的视频时，原地提示「已在任务中」，点击「查看」才定位并高亮对应行。定位高亮持续 1.2 秒，减少动态效果时立即滚到目标位置。

### 按钮

按钮的分量随操作后果变化。解析、提交下载和保存设置使用白字实心蓝底，解析按钮高 3rem，左右内边距 1.625rem，悬停时混入 12% 黑色。完成行把带文字和描边的「打开文件夹」放在操作区首位。烧录、导出和仅重试翻译使用透明底，悬停时显出底色。删除确认用红字，背景由 8% 的错误色与画布色混合。保留键盘焦点环，禁用时取消按压反馈。

### 视频预览与任务行

预览和任务都嵌在列表中。预览上下各留 1.5rem，左侧缩略图最宽 16rem，右侧放标题、画质、字幕与提交操作。正文各组相隔 1rem。没有选定画质时禁用下载。无字幕时在禁用的选择框内显示「无可用字幕（仅下载视频）」。选择外语字幕后，在轨道标签旁标明 DeepSeek 双语翻译，缺少密钥时改为提示原因并提供「配置翻译」。

任务标题旁按需显示「进行中」和「失败」的数量，点击定位到该类第一条任务。任务行上下各留 1.25rem，宽容器中缩略图宽度在 9–12rem 之间。完成行改用 7.75rem 缩略图和 1rem 上下留白。

### 阶段进度

下载和翻译共用一条任务记录。两列等宽，列间距 1.5rem，各自从名称和数值读到轨道、详情与恢复动作。失败提示用错误色与画布混合，边框占 35%，背景占 6%。任务完成后用简短状态取代阶段列表。

### 设置检查项

设置页直接从检查项开始。折叠时显示检查结论，展开后省去重复的目录和登录来源摘要。点击工具版本可查看完整路径。密钥掩码放在输入框内，清除密钥时提示保存后生效。选择扩展同步后显示 Cookie 用途，安装步骤按需展开。触发区最小高度 3.5rem，上下各留 0.5rem，依次排图标、名称、摘要和箭头。悬停或展开时名称变蓝，展开时箭头转半圈，面板用 200ms 显示。失败时图标和摘要同时变红。

## Do's and Don'ts

### Do:

- **Do** 把颜色和文字样式写在 `src/client/theme.css`，把尺寸与排列写在 `src/client/styles.css`。
- **Do** 通过 ui-sdk 的 `data-slot`、`data-variant` 和状态属性设置控件外观。
- **Do** 用 1px 分隔线组织任务行，在失败的阶段旁提供恢复操作。

### Don't:

- **Don't** 把深色稿的 #111318 固定为两种模式的画布色。
- **Don't** 把未知进度写成 0%，或把跳过翻译标成已完成。
- **Don't** 在小于 33rem 的任务容器中强留两列进度。
