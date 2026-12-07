# Settings

On the settings page, the user can change the default download path, the YouTube cookie source mode, and the custom yt-dlp and ffmpeg paths. `保存设置` persists all of them in one step and confirms with a toast. Saved values survive a reload, and the Environment Check card shows the new download path. The DeepSeek section on the same page is manual-only.

## Sub-features

- `settings-open` opens the settings page from the main navigation or the Environment Check badge in any state.
- `settings-download-dir` edits `默认下载路径` and saves it.
- `settings-cookie-source` switches the radio among `不使用`, `扩展同步（推荐）`, and `从 Firefox 读取`. Firefox mode shows a `选择浏览器` select. Only the stored mode is in scope. The cookie check is not.
- `settings-save` saves the form, shows the `设置已保存` toast, and writes `settings.json`.
- `settings-persist` shows the same values after a reload, and the Environment Check card shows the new path under `默认下载路径`.
- `settings-required` blocks saving when `默认下载路径` is empty, through native form validation.

## How to get to it (user POV)

- Choose `设置` in the `主导航` navigation.
- Choose the Environment Check badge in the top bar (`环境就绪`, `翻译未配置`, `工具可更新` or `环境待配置`).

## Driving it with bireel-verify

Preconditions:

- Baseline run is launched and `doctor` passes.
- `NEW` is a path inside the run's scratch dir, such as `<scratch>\downloads-edited`. Get the scratch dir from `paths --run $RUN`.

- **Open.** Choose `设置`. Run `$B click --role button --name 设置`, then `$B wait --role button --name 保存设置`. `textbox "默认下载路径"` shows the seeded download dir as its value, and `不使用` is `[checked]`.
- **Before.** Run `$B snapshot --out settings/01-before.aria.txt` and `$B screenshot --out settings/01-before.png`.
- **Edit path.** Run `$B fill --role textbox --name 默认下载路径 --value "$NEW"`. The snapshot shows the textbox with `value="$NEW"`.
- **Switch cookie source.** Run `$B click --role radio --name 扩展同步（推荐）`. That radio becomes `[checked]`, and the text `尚未收到配套扩展同步的 Cookies` appears.
- **Save.** Run `$B click --role button --name 保存设置`, then `$B wait --name-contains 设置已保存`. A `listitem "设置已保存"` toast appears. Capture the result with `$B snapshot --out settings/03-saved.aria.txt` and `$B screenshot --out settings/03-saved.png`.
- **Side effect.** Read `<scratch>/data/settings.json`. It has `"defaultDownloadDir": "$NEW"` and `"cookieSource": {"mode": "extension"}`, and `deepseek.apiKey` is still `""`.
- **Persist.** Run `$B goto`, `$B click --role button --name 设置`, and `$B wait --role textbox --name 默认下载路径`. Then run `$B snapshot --out settings/04-after-reload.aria.txt`. The textbox value is `$NEW`, and `扩展同步（推荐）` is `[checked]`.
- **Card reflects it.** Run `$B goto`, `$B click --role button --name 设置`, `$B click --role button --name 工作台`, and `$B press --key Tab` twice to focus the badge. Then run `$B wait --name-contains downloads-edited`. `region "环境检查详情"` shows `$NEW` under `默认下载路径`.
- **Required field.** On settings, run `$B fill --role textbox --name 默认下载路径 --value ""`, then `$B click --role button --name 保存设置`. Wait 2 s. `$B count --name 设置已保存` prints `0`, and `settings.json` is unchanged.

## Gotchas

- Manual-only controls live on this page. Do not touch `DeepSeek API Key`, `测试连通性`, `高级选项（Base URL 与模型名称）`, `检测 Cookies`, or `打开扩展文件夹`.
- Do not choose `选择文件夹`. It opens a native OS folder dialog on the user's desktop, and headless verification cannot dismiss it.
- The `设置已保存` toast disappears after a few seconds. Wait for it right after `保存设置`, then capture the snapshot immediately.
- If you navigate to `工作台` before saving, your edits are discarded without a warning.
- `保存设置` reloads the Environment Check with a plain `GET /api/environment-check` (the cached latest yt-dlp release is reused); only `重新检测` sends `?refresh=1`. After saving, the badge returns to the run's baseline, which is `工具可更新` rather than `翻译未配置` when a local tool is outdated.
