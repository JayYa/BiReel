---
version: 1
slug: 'src-client'
primary_target: 'src/client'
related_targets: ['src/client/App.tsx', 'src/client/components']
---

# BiReel 客户端（工作台、设置与导航）

Mode: Operate. 个人使用的本地工具，以桌面浏览器为主，明暗外观跟随系统。

用户粘贴 YouTube 链接，选择清晰度和字幕轨道，启动任务并查看下载与翻译进度，最后打开文件夹。通常同时查看一到三个任务，看完后删除。粘贴链接和持续查看进度同等重要。

工作台只展示真实任务数据。保留独立重试和删除确认。至少有两个已完成任务时显示「清除已完成」，确认后仅移除记录，保留文件。

## Direction contract

THESIS: 用户在同一工作台提交新链接、查看已有任务。任务从解析到完成始终保留在列表中，状态、原因和可执行操作就近呈现。

OWN-WORLD: 深色用石墨灰底与较亮的侧栏，浅色用冷白底与浅蓝灰侧栏。蓝色标记主操作、当前导航和进度。完成用青绿，失败用红色，同时提供文字。自托管字体（Bricolage Grotesque 品牌字、Onest 界面字、JetBrains Mono 等宽字）、圆角控件和细分隔线贯穿工作台与设置。

STORY: 输入聚焦时外框高亮，解析后在任务行内选择清晰度和字幕。下载与翻译分别显示进度和可用操作。任务变化时给出短促反馈，空闲时保持静止，尊重减少动态效果偏好。

FIRST VIEWPORT: 桌面侧栏放置 BiReel 标志、工作台和设置，底部显示环境状态。链接框上沿与晴空蓝猫标的可见上沿对齐。导航和输入区固定，任务标题、列表与底部操作独立滚动。重复链接原地提示，点击「查看」后定位。完成行突出「打开文件夹」。设置页从检查项开始，整页滚动。视口小于 56rem 时导航移至顶部，任务容器小于 33rem 时两个阶段上下排列。

FORM: Code-led, canon (third card), seed:79f55143751050ec. 用户选择「深色下载管理器」，以 Linear 和 Raycast 的紧凑排版与交互反馈为参照。

FINISH: unreviewed and undocumented is unfinished; this build ends with the finish review, the verdict, DESIGN.md, and every shipping raster carrying its provenance
