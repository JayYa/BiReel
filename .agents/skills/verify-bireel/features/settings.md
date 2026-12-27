# Settings

The settings page has four collapsible sections: `环境体检`, `下载与数据目录`, `DeepSeek 翻译`, and `YouTube 登录来源（Cookie）`. Each toggle names the section's state and a one-line summary (for `下载与数据目录` and `YouTube 登录来源（Cookie）`, the summary is shown only while collapsed). On it, the user can change the default download path, the YouTube cookie source mode, and the custom yt-dlp and ffmpeg paths. `保存设置` persists all of them in one step and confirms with a toast. Saved values survive a reload, and the Environment Check card shows the new download path. The DeepSeek section is covered by [translation](./translation.md), and the cookie check by [cookie-check](./cookie-check.md). Both need a mock run.

## Sub-features

- `settings-open` opens the settings page from the main navigation or the Environment Check badge in any state. Sections in state `需要留意` (including `环境体检` when a tool is outdated or `ffmpeg` lacks `libass`) or `待处理` start expanded (when Environment Check fails with no prior result, both `环境体检` and `DeepSeek 翻译` open as `待处理 <title> 体检失败`), and the rest start collapsed.
- `settings-summary` shows each section's saved value in its toggle when collapsed, for example `通过 下载与数据目录 <path>` or `通过 YouTube 登录来源（Cookie） 扩展同步`. (`下载与数据目录` and `YouTube 登录来源（Cookie）` hide their summary while expanded.)
- `settings-download-dir` edits `默认下载路径` and saves it; the section also displays `应用数据目录：<dataDir>`.
- `settings-cookie-source` switches `radiogroup "YouTube 登录来源（Cookie）模式"` among `不使用`, `扩展同步（推荐）`, and `从 Firefox 读取`. Non-`不使用` modes show `所有解析和下载都会使用此 YouTube 登录来源（Cookie）。`; `扩展同步（推荐）` shows sync status (`未同步` / `已同步` / `未登录`) and a collapsed `安装步骤` disclosure; Firefox mode shows a `选择浏览器` select with hint `Edge 和 Chrome 请用「扩展同步」。`. Only the stored mode is in scope. The cookie check is not.
- `settings-save` sends edited (dirty) fields to `PUT /api/settings`, shows the `设置已保存` toast, and writes `settings.json`.
- `settings-persist` shows the same values after a reload, and the Environment Check card shows the new path under `默认下载路径`.
- `settings-required` blocks saving when `默认下载路径` is empty and shows `请填写默认下载路径`.

## How to get to it (user POV)

- Choose `设置` in the `主导航` navigation.
- Choose the Environment Check badge in the top bar (`环境就绪`, `翻译未配置`, `工具可更新` or `环境待配置`).

## Driving it with bireel-verify

Preconditions:

- Baseline run is launched and `doctor` passes.
- `NEW` is a path inside the run's scratch dir, such as `<scratch>\downloads-edited`. Get the scratch dir from `paths --run $RUN`.

- **Open.** Choose `设置`. Run `$B click --role button --name 设置`, then `$B wait --role button --name 保存设置`. On the baseline only `DeepSeek 翻译` is expanded. Expand the two sections you need with `$B click --role button --name-contains 下载与数据目录 --within "region:下载与数据目录"` and `$B click --role button --name-contains "YouTube 登录来源（Cookie）" --within "region:YouTube 登录来源（Cookie）"`. Now `textbox "默认下载路径"` shows the seeded download dir as its value, and `不使用` is `[checked]`.
- **Before.** Run `$B snapshot --out settings/01-before.aria.txt` and `$B screenshot --out settings/01-before.png`.
- **Edit path.** Run `$B fill --role textbox --name 默认下载路径 --value "$NEW"`. The snapshot shows the textbox with `value="$NEW"`.
- **Switch cookie source.** Run `$B click --role radio --name 扩展同步（推荐）`. That radio becomes `[checked]`, and the status `未同步` with `扩展自动将 YouTube 登录 Cookies 同步到本机，供 yt-dlp 使用。` appears.
- **Save.** Run `$B click --role button --name 保存设置`, then `$B wait --name-contains 设置已保存`. A `listitem "设置已保存"` toast appears. Capture the result with `$B snapshot --out settings/03-saved.aria.txt` and `$B screenshot --out settings/03-saved.png`.
- **Side effect.** Read `<scratch>/data/settings.json`. It has `"defaultDownloadDir": "$NEW"` and `"cookieSource": {"mode": "extension"}`, and `deepseek.apiKey` is still `""`.
- **Persist.** Run `$B goto`, `$B click --role button --name 设置`, and `$B wait --role region --name 下载与数据目录`. Then run `$B snapshot --out settings/04-after-reload.aria.txt`. Both sections are collapsed again, and their toggles read `通过 下载与数据目录 $NEW` and `通过 YouTube 登录来源（Cookie） 扩展同步`. Expanding them shows the textbox value `$NEW` and `扩展同步（推荐）` `[checked]`.
- **Card reflects it.** Run `$B goto`, `$B click --role button --name 设置`, `$B click --role button --name 工作台`, and `$B press --key Tab` twice to focus the badge. Then run `$B wait --name-contains downloads-edited`. `region "环境检查详情"` shows `$NEW` under `默认下载路径`.
- **Required field.** On settings, expand `下载与数据目录`, run `$B fill --role textbox --name 默认下载路径 --value ""`, then `$B click --role button --name 保存设置`. Wait 2 s. `$B count --name 设置已保存` prints `0`, the text `请填写默认下载路径` appears, and `settings.json` is unchanged.

## Gotchas

- In a plain run, do not touch `DeepSeek API Key`, `测试连通性`, or `检测 Cookies`; they need a mock run. Never click `打开扩展文件夹`.
- A handle inside a collapsed section is "not found", not an error in the app. Expand the section first.
- Do not choose `选择文件夹`. It opens a native OS folder dialog on the user's desktop, and headless verification cannot dismiss it.
- The `设置已保存` toast disappears after a few seconds. Wait for it right after `保存设置`, then capture the snapshot immediately.
- If you navigate to `工作台` before saving, your edits are discarded without a warning. Editing again or navigating away mid-save suppresses the `设置已保存` toast; if a save fails after leaving settings, an error toast appears.
- Opening `设置` fires a background `POST /api/settings/pick-folder/warmup` request (visible in `browser network`) to prewarm the native folder picker.
- `保存设置` reloads the Environment Check with a plain `GET /api/environment-check` (the cached latest yt-dlp release is reused); only `重新检测` sends `?refresh=1`. After saving, the badge returns to the run's baseline, which is `工具可更新` rather than `翻译未配置` when a local tool is outdated.
