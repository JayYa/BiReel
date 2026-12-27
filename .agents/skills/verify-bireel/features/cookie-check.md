# YouTube cookie check

In the `YouTube 登录来源（Cookie）` section of settings, `检测 Cookies` asks yt-dlp to fetch a fixed YouTube test video with the selected cookie source. It reports success or a classified failure in a status line together with the elapsed time. **Mock run only**: the fake yt-dlp always succeeds. Real Firefox cookie reading and the companion extension sync stay manual-only.

## Sub-features

- `cookie-test` shows `已成功从 Mozilla Firefox 读取 Cookies 并通过 YouTube 访问验证。（耗时 N ms）` for `从 Firefox 读取`, with the matching message for the other modes.

## How to get to it (user POV)

- `设置`, expand `YouTube 登录来源（Cookie）`, pick a mode, and choose `检测 Cookies`.

## Driving it with bireel-verify

Preconditions:

- Mock run, and `doctor` passes.

- **Check.** Choose `设置`, then run `$B click --role button --name-contains "YouTube 登录来源（Cookie）" --within "region:YouTube 登录来源（Cookie）"` and `$B click --role radio --name "从 Firefox 读取"`. Run `$B network --clear`, `$B click --role button --name "检测 Cookies"`, and `$B network --wait --url cookies/test`. The response is `200` with `ok: true`. The section's `status` shows the success message, and `fake-yt-dlp.log` gains `{"action":"cookieTest","cookies":"firefox"}`.

## Gotchas

- The check tests the selected radio, even if it is unsaved.
- The fake never fails the cookie check. Failure messages (browser not found, DPAPI or a locked database with `切换到扩展同步` recovery button, login required) are covered by unit tests, not by this map.
- In `扩展同步（推荐）` mode, install steps sit inside a collapsed `安装步骤` disclosure. Never click `打开扩展文件夹`; it opens Explorer on the user's desktop.
