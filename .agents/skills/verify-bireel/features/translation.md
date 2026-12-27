# DeepSeek configuration and bilingual translation

In the `DeepSeek 翻译` section of settings, the user enters an API key (with a `显示 API Key` toggle and a `清除` button once saved), and optionally a `DeepSeek Base URL` and `模型名称` under `高级选项`. `测试连通性` tests the draft values before saving. Once saved, a job with a non-Chinese subtitle track runs a `翻译` stage after the download. The stage first does a whole-text pre-analysis, then translates the cues and writes a bilingual `<title>.ass` next to the video. **Mock run only**: Base URL must point at the mock DeepSeek before any key is typed.

## Sub-features

- `deepseek-configure` saves the key, Base URL, and model (`settings.json` stores them under `deepseek`). Once saved, `清除` marks the key for removal (`保存后将清除已保存的 DeepSeek API Key。`) until `保存设置`.
- `deepseek-test` uses `测试连通性` to show `连接成功，模型 <model> 响应正常（耗时 N ms）`, or the classified error.
- `translate-run` runs the `翻译` stage to `已完成`, and the compact completed card displays `双语字幕`.
- `translate-failed` shows a `翻译失败：…` alert with `仅重试翻译`.
- `translate-retry` uses `仅重试翻译` to rerun only the translation, keeping the downloaded video.

## How to get to it (user POV)

- `设置`, then the `DeepSeek 翻译` section. It is open by default while no key is saved.
- `配置翻译` in the workbench preview or `前往设置` in a failed job.
- `仅重试翻译` on a job.

## Driving it with bireel-verify

Preconditions:

- Mock run, and `doctor` passes. Read the mock URL with `node -e "console.log(JSON.parse(require('fs').readFileSync(process.argv[1])).mockDeepSeekUrl)" <scratch>/state.json`.

- **Point at the mock first.** Choose `设置`, then run `$B click --role button --name 高级选项 --within "region:DeepSeek 翻译"` and `$B fill --role textbox --name "DeepSeek Base URL" --value "$MOCK_URL"`. Only then run `$B fill --role textbox --name "DeepSeek API Key" --value sk-mock-ok`.
- **Test.** Run `$B network --clear` and `$B click --role button --name 测试连通性`, then `$B wait --name-contains 连接成功`. The section shows `连接成功，模型 deepseek-flash 响应正常（耗时 N ms）`. `network --url api/settings/deepseek/test` shows status 200, and `mock-deepseek.log` gains a line with `"kind":"test"`.
- **Save.** Run `$B click --role button --name 保存设置` and `$B wait --name-contains 设置已保存`. `settings.json` has `deepseek: { apiKey: "sk-mock-ok", baseUrl: "<mock url>", model: "deepseek-flash" }`.
- **Translate.** Download `mockok00001` as in [video-jobs](./video-jobs.md). The job reaches `已完成` with `双语字幕`. The log shows a `preAnalysis` line, then `translation` with `"cues":6`. The `.ass` file's `Dialogue:` lines carry `（模拟译文 1）Welcome to this fake video.` above the English source.
- **Failure.** Re-expand `DeepSeek 翻译` (it is collapsed once a key is saved), set the key to `sk-mock-401`, and save. On the completed job, run `$B click --role button --name 仅重试翻译 --within "article:任务 BiReel 模拟视频 mockok00001"`. The job's `alert` reads `翻译失败：全文预分析失败：DeepSeek 认证失败（HTTP 401）：请前往「设置」页检查 DeepSeek API Key 是否正确（…）` with `仅重试翻译`.
- **In-progress state.** Save the key `sk-mock-slow` (each reply takes 2 s), then click `仅重试翻译` on the completed job and run `$B wait --name-contains 翻译中 --within "article:任务 BiReel 模拟视频 mockok00001"`. The job shows `翻译中`, the `下载` stage reads `完成`, and the `翻译` stage is `progressbar "翻译进度"` with `正在分析全文…`. The job then returns to `已完成` with `双语字幕`.

## Gotchas

- The default Base URL is the real `https://api.deepseek.com`. Typing a key and testing before changing the Base URL would send a real request. Always fill the Base URL first.
- When a key is saved, `DeepSeek API Key` leaves `value` empty and shows the masked key in `placeholder` (`<masked>（留空不变）`). Read the stored key from `settings.json`, not from the snapshot.
- `测试连通性` tests the unsaved draft. Leaving settings without `保存设置` discards it.
- The mock checks only the request shape and key; it does not check the model name. Real model or quota errors are manual-only.
